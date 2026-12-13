import { beforeEach, expect, it, vi } from "vitest";
import { getWorkspaceClosureVendorPayableBlockers } from "./workspace-closure-vendor-payables";

const { context, rpc } = vi.hoisted(() => ({ context: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const [organizationId, otherOrganization, requestId, workOrderId, costTransactionId, after] = Array.from({ length: 6 },
  (_, i) => `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
const active = { organizationId, displayName: "Selected workspace", roleCode: "org_owner" };
const item = { requestId, workOrderId, costTransactionId, workOrderReference: "WO-SYNTHETIC", costDate: "2026-12-11" };
const page = { organizationId, total: 28, items: [item], nextId: null };

beforeEach(() => {
  vi.resetAllMocks();
  context.mockResolvedValue({ state: "active", active });
});

it("binds the exact current payable cursor with an independently counted page", async () => {
  rpc.mockResolvedValueOnce({ data: page, error: null });
  await expect(getWorkspaceClosureVendorPayableBlockers(after, false)).resolves.toEqual({ mode: "ready", workspaceName: active.displayName, ...page });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_workspace_closure_vendor_payable_blockers", {
    p_organization_id: organizationId, p_after_cost_transaction_id: after, p_limit: 25,
  });
});

it("keeps MFA ahead of malformed cursor recovery without reading the first page", async () => {
  rpc.mockResolvedValueOnce({ error: { code: "42501", message: "MFA_REQUIRED" } })
    .mockResolvedValueOnce({ error: { code: "22023", message: "INVALID_CLOSURE_VENDOR_PAYABLE_PAGE" } });
  await expect(getWorkspaceClosureVendorPayableBlockers(null, true)).resolves.toEqual({ mode: "mfa" });
  await expect(getWorkspaceClosureVendorPayableBlockers(null, true)).resolves.toEqual({ mode: "cursor_unavailable" });
  expect(rpc.mock.calls.map(([, args]) => args.p_limit)).toEqual([0, 0]);
});

it("does not retry a stale or foreign cost cursor as a first page", async () => {
  rpc.mockResolvedValueOnce({ error: { code: "22023", message: "CLOSURE_VENDOR_PAYABLE_CURSOR_UNAVAILABLE" } });
  await expect(getWorkspaceClosureVendorPayableBlockers(after, false)).resolves.toEqual({ mode: "cursor_unavailable" });
  expect(rpc).toHaveBeenCalledOnce();
});

it("keeps an organization administrator aggregate-only", async () => {
  context.mockResolvedValueOnce({ state: "active", active: { ...active, roleCode: "org_admin" } });
  await expect(getWorkspaceClosureVendorPayableBlockers(null, false)).resolves.toEqual({ mode: "forbidden" });
  expect(rpc).not.toHaveBeenCalled();
});

it.each([
  { organizationId: otherOrganization },
  { items: [{ ...item, vendorBankReference: "fixture" }] },
  { nextId: after },
])("rejects a mismatched scope, unprojected data or invalid continuation", async (different) => {
  rpc.mockResolvedValueOnce({ data: { ...page, ...different }, error: null });
  await expect(getWorkspaceClosureVendorPayableBlockers(null, false)).resolves.toEqual({ mode: "unavailable" });
});
