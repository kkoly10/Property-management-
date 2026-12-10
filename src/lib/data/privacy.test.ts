import { beforeEach, expect, it, vi } from "vitest";
import { getPrivacyRequestWorkspace } from "./privacy";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const cursor = "10000000-0000-4000-8000-000000000002";
const projection = { authenticatorLevel: "aal2", organizations: [], items: [], canRecordOutcomes: true };

beforeEach(() => rpc.mockReset());

it("uses the selected workspace, exact filter and cursor for workspace cases", async () => {
  const summary = { all: 160, open: 36, holds: 35 };
  rpc.mockResolvedValueOnce({ data: { ...projection, summary, nextCursor: cursor }, error: null });

  const result = await getPrivacyRequestWorkspace(organizationId, cursor, "holds");
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_workspace_privacy_case_page", {
    p_organization_id: organizationId, p_queue: "holds", p_before_request_id: cursor,
  });
  expect(result).toMatchObject({ mode: "ready", nextCursor: cursor, workspaceSummary: summary });
});

it("uses the legacy projection only during migration rollout and flags the unavailable filter", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202" } });
  rpc.mockResolvedValueOnce({ data: projection, error: null });

  const result = await getPrivacyRequestWorkspace(organizationId, undefined, "open");
  expect(result).toMatchObject({ mode: "ready", workspaceFilterUnavailable: true, workspaceSummary: undefined });
  expect(rpc).toHaveBeenLastCalledWith("get_privacy_request_workspace", { p_organization_id: organizationId });
});

it("preserves the personal request cursor and its separate projection", async () => {
  rpc.mockResolvedValueOnce({ data: { ...projection, nextCursor: cursor }, error: null });

  const result = await getPrivacyRequestWorkspace(null, cursor, "holds");
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_relationship_privacy_request_workspace", { p_before_request_id: cursor });
  expect(result).toMatchObject({ mode: "ready", nextCursor: cursor, canRecordOutcomes: false });
});

it("keeps an authority denial on the scoped route", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { code: "42501" } });

  const result = await getPrivacyRequestWorkspace(organizationId);
  expect(result).toMatchObject({ mode: "error", items: [] });
  expect(rpc).toHaveBeenCalledTimes(1);
});
