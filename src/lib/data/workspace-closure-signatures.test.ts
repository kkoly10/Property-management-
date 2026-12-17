import { beforeEach, expect, it, vi } from "vitest";
import { getWorkspaceClosurePendingSignatureBlockers } from "./workspace-closure-signatures";

const { context, rpc } = vi.hoisted(() => ({ context: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const [organizationId, otherOrganization, documentId, deliveryId, after] = Array.from({ length: 5 },
  (_, index) => `10000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`);
const active = { organizationId, displayName: "Selected workspace", roleCode: "org_owner" };
const item = {
  documentId, deliveryId, documentTitle: "Fixture document", versionNumber: 2, status: "sent",
  requestedAt: "2026-12-10T12:00:00.123456Z", expiresAt: "2026-12-21T12:00:00.000Z",
};
const page = { organizationId, total: 28, unavailableCount: 1, items: [item], nextId: null };

beforeEach(() => {
  vi.resetAllMocks();
  context.mockResolvedValue({ state: "active", active });
});

it("binds the exact delivery cursor and preserves the unavailable blocker count", async () => {
  rpc.mockResolvedValueOnce({ data: page, error: null });
  await expect(getWorkspaceClosurePendingSignatureBlockers(after, false)).resolves.toEqual({ mode: "ready", workspaceName: active.displayName, ...page });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_workspace_closure_pending_signature_blockers", {
    p_organization_id: organizationId, p_after_delivery_id: after, p_limit: 25,
  });
});

it("keeps MFA ahead of malformed cursor recovery without reading the first page", async () => {
  rpc.mockResolvedValueOnce({ error: { code: "42501", message: "MFA_REQUIRED" } })
    .mockResolvedValueOnce({ error: { code: "22023", message: "INVALID_CLOSURE_SIGNATURE_PAGE" } });
  await expect(getWorkspaceClosurePendingSignatureBlockers(null, true)).resolves.toEqual({ mode: "mfa" });
  await expect(getWorkspaceClosurePendingSignatureBlockers(null, true)).resolves.toEqual({ mode: "cursor_unavailable" });
  expect(rpc.mock.calls.map(([, args]) => args.p_limit)).toEqual([0, 0]);
});

it("refuses to substitute the first page for a stale delivery cursor", async () => {
  rpc.mockResolvedValueOnce({ error: { code: "22023", message: "CLOSURE_SIGNATURE_CURSOR_UNAVAILABLE" } });
  await expect(getWorkspaceClosurePendingSignatureBlockers(after, false)).resolves.toEqual({ mode: "cursor_unavailable" });
  expect(rpc).toHaveBeenCalledOnce();
});

it("keeps organization administrators at the aggregate readiness count", async () => {
  context.mockResolvedValueOnce({ state: "active", active: { ...active, roleCode: "org_admin" } });
  await expect(getWorkspaceClosurePendingSignatureBlockers(null, false)).resolves.toEqual({ mode: "forbidden" });
  expect(rpc).not.toHaveBeenCalled();
});

it("keeps an exact continuation tied to the last delivery in a full page", async () => {
  const items = Array.from({ length: 25 }, (_, index) => ({ ...item, deliveryId: `20000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}` }));
  const result = { ...page, total: 26, items, nextId: items[24].deliveryId };
  rpc.mockResolvedValueOnce({ data: result, error: null });
  await expect(getWorkspaceClosurePendingSignatureBlockers(null, false)).resolves.toMatchObject({ mode: "ready", ...result });
});

it.each([
  { organizationId: otherOrganization },
  { items: [{ ...item, recipientEmail: "fixture@example.invalid" }] },
  { items: [{ ...item, status: "revoked" }] },
  { nextId: after },
  { unavailableCount: -1 },
])("rejects mismatched scope, extra fields, nonpending status and invalid counts or cursors", async (different) => {
  rpc.mockResolvedValueOnce({ data: { ...page, ...different }, error: null });
  await expect(getWorkspaceClosurePendingSignatureBlockers(null, false)).resolves.toEqual({ mode: "unavailable" });
});
