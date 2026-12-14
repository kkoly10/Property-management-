import { beforeEach, expect, it, vi } from "vitest";
import { getOwnerApprovalWorkspace } from "./owner-approvals";

const { config, rpc } = vi.hoisted(() => ({ config: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: config }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const anchor = "d0000000-0000-4000-8000-000000000001";

beforeEach(() => {
  vi.resetAllMocks();
  config.mockReturnValue(true);
});

it("requires the native error code and exact cursor rejection on a continuation", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { code: "22023", message: "INVALID_APPROVAL_CURSOR" } });

  expect(await getOwnerApprovalWorkspace("history", anchor)).toMatchObject({
    mode: "error", invalidCursor: true, items: [], nextId: null,
  });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_owner_approval_page", {
    p_view: "history", p_after_id: anchor, p_limit: 25,
  });
});

it.each([
  { afterId: anchor, code: "22023", message: "INVALID_APPROVAL_PAGE" },
  { afterId: anchor, code: "42501", message: "INVALID_APPROVAL_CURSOR" },
  { afterId: null, code: "22023", message: "INVALID_APPROVAL_CURSOR" },
])("preserves generic read failure handling outside a proven stale continuation", async ({ afterId, code, message }) => {
  rpc.mockResolvedValueOnce({ data: null, error: { code, message } });

  expect(await getOwnerApprovalWorkspace("pending", afterId)).toEqual({
    mode: "error", items: [], nextId: null, summary: { pending: 0, history: 0 }, requestId: expect.any(String),
  });
});
