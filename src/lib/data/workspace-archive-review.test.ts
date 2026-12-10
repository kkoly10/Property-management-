import { beforeEach, expect, it, vi } from "vitest";
import { getWorkspaceArchiveReviewHistory } from "./workspace-archive-review";

const { activeContext, rpc } = vi.hoisted(() => ({ activeContext: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: activeContext }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const active = { organizationId, displayName: "Selected workspace", roleCode: "org_owner" };
beforeEach(() => {
  vi.resetAllMocks();
  activeContext.mockResolvedValue({ state: "active", active });
});

it("rejects a malformed cursor through the same scoped RPC before requesting any rows", async () => {
  rpc.mockResolvedValueOnce({ error: { code: "22023", message: "INVALID_ARCHIVE_REVIEW_HISTORY_PAGE" } });
  await expect(getWorkspaceArchiveReviewHistory(null, true)).resolves.toEqual({ mode: "cursor_unavailable" });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_workspace_archive_review_history", {
    p_organization_id: organizationId, p_before_review_id: null, p_limit: 0,
  });
});

it.each([
  { message: "MFA_REQUIRED", mode: "mfa" },
  { message: "ORGANIZATION_SCOPE_DENIED", mode: "forbidden" },
  { message: "WORKSPACE_OWNER_REQUIRED", mode: "forbidden" },
])("preserves the database $message denial for a malformed cursor", async ({ message, mode }) => {
  rpc.mockResolvedValueOnce({ error: { code: "42501", message } });
  await expect(getWorkspaceArchiveReviewHistory(null, true)).resolves.toEqual({ mode });
});

it("keeps administrator access aggregate-only on a malformed history link", async () => {
  activeContext.mockResolvedValueOnce({ state: "active", active: { ...active, roleCode: "org_admin" } });
  await expect(getWorkspaceArchiveReviewHistory(null, true)).resolves.toEqual({ mode: "forbidden" });
  expect(rpc).not.toHaveBeenCalled();
});

it("discards any unexpected successful payload for a malformed history link", async () => {
  rpc.mockResolvedValueOnce({ data: { organizationId, context: null, items: [], nextId: null } });
  await expect(getWorkspaceArchiveReviewHistory(null, true)).resolves.toEqual({ mode: "unavailable" });
});
