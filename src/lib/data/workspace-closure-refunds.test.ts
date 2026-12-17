import { beforeEach, expect, it, vi } from "vitest";
import { getWorkspaceClosureRefundBlockers } from "./workspace-closure-refunds";

const { context, rpc } = vi.hoisted(() => ({ context: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const [organizationId, otherOrganization, refundId, paymentId, after] = Array.from({ length: 5 },
  (_, i) => `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
const active = { organizationId, displayName: "Selected workspace", roleCode: "org_owner" };
const item = { refundId, paymentId, paymentReference: "PAY-SYNTHETIC", status: "pending", requestedAt: "2026-12-09T12:00:00.123456+00:00" };
const page = { organizationId, total: 28, items: [item], nextId: null };

beforeEach(() => {
  vi.resetAllMocks();
  context.mockResolvedValue({ state: "active", active });
});

it("reads the exact refund cursor and independent pending total", async () => {
  rpc.mockResolvedValueOnce({ data: page, error: null });
  await expect(getWorkspaceClosureRefundBlockers(after, false)).resolves.toEqual({ mode: "ready", workspaceName: active.displayName, ...page });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_workspace_closure_pending_refund_blockers", {
    p_organization_id: organizationId, p_after_refund_id: after, p_limit: 25,
  });
});

it("keeps a stale or foreign refund cursor invalid without loading the first page", async () => {
  rpc.mockResolvedValueOnce({ error: { code: "22023", message: "CLOSURE_REFUND_CURSOR_UNAVAILABLE" } });
  await expect(getWorkspaceClosureRefundBlockers(after, false)).resolves.toEqual({ mode: "cursor_unavailable" });
  expect(rpc).toHaveBeenCalledOnce();
});

it("checks owner MFA on a malformed cursor without reading a row", async () => {
  rpc.mockResolvedValueOnce({ error: { code: "42501", message: "MFA_REQUIRED" } })
    .mockResolvedValueOnce({ error: { code: "22023", message: "INVALID_CLOSURE_REFUND_PAGE" } });
  await expect(getWorkspaceClosureRefundBlockers(null, true)).resolves.toEqual({ mode: "mfa" });
  await expect(getWorkspaceClosureRefundBlockers(null, true)).resolves.toEqual({ mode: "cursor_unavailable" });
  expect(rpc.mock.calls.map(([, args]) => args.p_limit)).toEqual([0, 0]);
});

it.each([
  { organizationId: otherOrganization },
  { items: [{ ...item, providerRefundId: "re_fixture" }] },
  { items: [{ ...item, status: "failed" }] },
])("rejects a mismatched workspace, provider fields or terminal receipt", async (different) => {
  rpc.mockResolvedValueOnce({ data: { ...page, ...different }, error: null });
  await expect(getWorkspaceClosureRefundBlockers(null, false)).resolves.toEqual({ mode: "unavailable" });
});
