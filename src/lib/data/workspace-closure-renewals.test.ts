import { beforeEach, expect, it, vi } from "vitest";
import { getWorkspaceClosureScheduledRenewalBlockers } from "./workspace-closure-renewals";

const { context, rpc } = vi.hoisted(() => ({ context: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const [organizationId, otherOrganization, tenancyId, renewalId, after] = Array.from({ length: 5 },
  (_, i) => `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
const active = { organizationId, displayName: "Selected workspace", roleCode: "org_owner" };
const item = { tenancyId, renewalId, propertyName: "Fixture property", unitCode: "A", startOn: "2026-12-11", endOn: "2027-02-09" };
const page = { organizationId, total: 28, items: [item], nextId: null };

beforeEach(() => {
  vi.resetAllMocks();
  context.mockResolvedValue({ state: "active", active });
});

it("binds the exact current renewal cursor with an independently counted page", async () => {
  rpc.mockResolvedValueOnce({ data: page, error: null });
  await expect(getWorkspaceClosureScheduledRenewalBlockers(after, false)).resolves.toEqual({ mode: "ready", workspaceName: active.displayName, ...page });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_workspace_closure_scheduled_renewal_blockers", {
    p_organization_id: organizationId, p_after_renewal_id: after, p_limit: 25,
  });
});

it("keeps MFA ahead of malformed cursor recovery without reading the first page", async () => {
  rpc.mockResolvedValueOnce({ error: { code: "42501", message: "MFA_REQUIRED" } })
    .mockResolvedValueOnce({ error: { code: "22023", message: "INVALID_CLOSURE_RENEWAL_PAGE" } });
  await expect(getWorkspaceClosureScheduledRenewalBlockers(null, true)).resolves.toEqual({ mode: "mfa" });
  await expect(getWorkspaceClosureScheduledRenewalBlockers(null, true)).resolves.toEqual({ mode: "cursor_unavailable" });
  expect(rpc.mock.calls.map(([, args]) => args.p_limit)).toEqual([0, 0]);
});

it("does not retry a stale or foreign renewal cursor as a first page", async () => {
  rpc.mockResolvedValueOnce({ error: { code: "22023", message: "CLOSURE_RENEWAL_CURSOR_UNAVAILABLE" } });
  await expect(getWorkspaceClosureScheduledRenewalBlockers(after, false)).resolves.toEqual({ mode: "cursor_unavailable" });
  expect(rpc).toHaveBeenCalledOnce();
});

it("keeps an organization administrator aggregate-only", async () => {
  context.mockResolvedValueOnce({ state: "active", active: { ...active, roleCode: "org_admin" } });
  await expect(getWorkspaceClosureScheduledRenewalBlockers(null, false)).resolves.toEqual({ mode: "forbidden" });
  expect(rpc).not.toHaveBeenCalled();
});

it("keeps a bounded continuation tied to the last visible renewal", async () => {
  const items = Array.from({ length: 25 }, (_, index) => ({ ...item, renewalId: `20000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}` }));
  const result = { organizationId, items, total: 26, nextId: items[24].renewalId };
  rpc.mockResolvedValueOnce({ data: result, error: null });
  await expect(getWorkspaceClosureScheduledRenewalBlockers(null, false)).resolves.toMatchObject({ mode: "ready", ...result });
});

it.each([
  { organizationId: otherOrganization },
  { items: [{ ...item, verifiedEmail: "resident@example.invalid" }] },
  { nextId: after },
])("rejects a mismatched scope, unprojected data or invalid continuation", async (different) => {
  rpc.mockResolvedValueOnce({ data: { ...page, ...different }, error: null });
  await expect(getWorkspaceClosureScheduledRenewalBlockers(null, false)).resolves.toEqual({ mode: "unavailable" });
});
