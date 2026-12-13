import { beforeEach, expect, it, vi } from "vitest";
import { getWorkspaceClosurePendingPaymentBlockers } from "./workspace-closure-pending-payments";

const { context, rpc } = vi.hoisted(() => ({ context: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const paymentId = "10000000-0000-4000-8000-000000000002";
const after = "10000000-0000-4000-8000-000000000003";
const active = { organizationId, displayName: "Selected workspace", roleCode: "org_owner" };
const item = { paymentId, paymentReference: "PAY-SYNTHETIC", status: "created", createdAt: "2026-12-10T12:00:00.123456+00:00" };
const page = { organizationId, total: 26, items: [item], nextId: null };

beforeEach(() => {
  vi.resetAllMocks();
  context.mockResolvedValue({ state: "active", active });
});

it("loads one bounded page from only the selected workspace and keeps the exact stale cursor unavailable", async () => {
  rpc.mockResolvedValueOnce({ data: page, error: null })
    .mockResolvedValueOnce({ error: { code: "22023", message: "CLOSURE_PAYMENT_CURSOR_UNAVAILABLE" } });
  await expect(getWorkspaceClosurePendingPaymentBlockers(after, false)).resolves.toEqual({ mode: "ready", workspaceName: active.displayName, ...page });
  await expect(getWorkspaceClosurePendingPaymentBlockers(after, false)).resolves.toEqual({ mode: "cursor_unavailable" });
  expect(rpc.mock.calls).toEqual(Array(2).fill(["get_workspace_closure_pending_payment_blockers", {
    p_organization_id: organizationId, p_after_payment_id: after, p_limit: 25,
  }]));
});

it("checks the owner gate before a cursor can yield a page", async () => {
  context.mockResolvedValueOnce({ state: "active", active: { ...active, roleCode: "org_admin" } });
  await expect(getWorkspaceClosurePendingPaymentBlockers(after, false)).resolves.toEqual({ mode: "forbidden" });
  expect(rpc).not.toHaveBeenCalled();
  rpc.mockResolvedValueOnce({ error: { code: "42501", message: "MFA_REQUIRED" } });
  await expect(getWorkspaceClosurePendingPaymentBlockers(null, true)).resolves.toEqual({ mode: "mfa" });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_workspace_closure_pending_payment_blockers", {
    p_organization_id: organizationId, p_after_payment_id: null, p_limit: 0,
  });
});

it.each([
  { organizationId: after },
  { items: [{ ...item, providerPaymentIntentId: "pi_fixture" }] },
  { items: [{ ...item, status: "failed" }] },
])("rejects a wrong workspace, provider fields or a terminal payment", async (different) => {
  rpc.mockResolvedValueOnce({ data: { ...page, ...different }, error: null });
  await expect(getWorkspaceClosurePendingPaymentBlockers(null, false)).resolves.toEqual({ mode: "unavailable" });
});
