import { beforeEach, expect, it, vi } from "vitest";
import { getWorkspaceClosureDisputeBlockers } from "./workspace-closure-disputes";

const { context, rpc } = vi.hoisted(() => ({ context: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const [organizationId, otherOrganization, disputeId, paymentId, after] = Array.from({ length: 5 },
  (_, i) => `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
const active = { organizationId, displayName: "Selected workspace", roleCode: "org_owner" };
const item = { disputeId, paymentId, paymentReference: "PAY-SYNTHETIC", status: "needs_response", openedAt: "2026-12-09T12:00:00.123456+00:00" };
const page = { organizationId, total: 29, items: [item], nextId: null };

beforeEach(() => {
  vi.resetAllMocks();
  context.mockResolvedValue({ state: "active", active });
});

it("reads the exact owner-scoped cursor and independent open total", async () => {
  rpc.mockResolvedValueOnce({ data: page, error: null });
  await expect(getWorkspaceClosureDisputeBlockers(after, false)).resolves.toEqual({ mode: "ready", workspaceName: active.displayName, ...page });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_workspace_closure_dispute_blockers", {
    p_organization_id: organizationId, p_after_dispute_id: after, p_limit: 25,
  });
});

it("allows the authority gate to run before rejecting a malformed cursor without reading the first page", async () => {
  rpc.mockResolvedValueOnce({ error: { code: "42501", message: "MFA_REQUIRED" } })
    .mockResolvedValueOnce({ error: { code: "22023", message: "INVALID_CLOSURE_DISPUTE_PAGE" } });
  await expect(getWorkspaceClosureDisputeBlockers(null, true)).resolves.toEqual({ mode: "mfa" });
  await expect(getWorkspaceClosureDisputeBlockers(null, true)).resolves.toEqual({ mode: "cursor_unavailable" });
  expect(rpc.mock.calls.map(([, args]) => args.p_limit)).toEqual([0, 0]);
});

it("keeps an unavailable anchor invalid and does not issue a first-page fallback", async () => {
  rpc.mockResolvedValueOnce({ error: { code: "22023", message: "CLOSURE_DISPUTE_CURSOR_UNAVAILABLE" } });
  await expect(getWorkspaceClosureDisputeBlockers(after, false)).resolves.toEqual({ mode: "cursor_unavailable" });
  expect(rpc).toHaveBeenCalledOnce();
});

it("keeps the administrator aggregate-only", async () => {
  context.mockResolvedValueOnce({ state: "active", active: { ...active, roleCode: "org_admin" } });
  await expect(getWorkspaceClosureDisputeBlockers(null, false)).resolves.toEqual({ mode: "forbidden" });
  expect(rpc).not.toHaveBeenCalled();
});

it.each([
  { organizationId: otherOrganization },
  { items: [{ ...item, providerId: "du_fixture" }] },
  { total: 0 },
  { items: [{ ...item, status: "won" }] },
  { nextId: after },
])("rejects a scope or DTO mismatch without rendering sensitive or invalid dispute rows", async (different) => {
  rpc.mockResolvedValueOnce({ data: { ...page, ...different }, error: null });
  await expect(getWorkspaceClosureDisputeBlockers(null, false)).resolves.toEqual({ mode: "unavailable" });
});
