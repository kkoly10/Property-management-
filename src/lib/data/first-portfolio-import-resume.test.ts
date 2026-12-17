import { beforeEach, expect, it, vi } from "vitest";
import { getFirstPortfolioImportResume } from "./imports";

const { getUser, from, query } = vi.hoisted(() => ({
  getUser: vi.fn(), from: vi.fn(), query: { select: vi.fn(), eq: vi.fn(), not: vi.fn(), is: vi.fn(), limit: vi.fn() },
}));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, from }) }));

const workspace = "10000000-0000-4000-8000-000000000001";
const actor = "20000000-0000-4000-8000-000000000002";
const exactImport = "30000000-0000-4000-8000-000000000003";

beforeEach(() => {
  vi.resetAllMocks();
  getUser.mockResolvedValue({ data: { user: { id: actor } }, error: null });
  from.mockReturnValue(query);
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.not.mockReturnValue(query);
  query.is.mockReturnValue(query);
});

it("looks up IDs only for an exact signed-in actor, workspace and saved ready validation", async () => {
  query.limit.mockResolvedValue({ data: [{ id: exactImport }], error: null });
  expect(await getFirstPortfolioImportResume(workspace)).toEqual({ mode: "exact", jobId: exactImport });
  expect(from).toHaveBeenCalledExactlyOnceWith("import_jobs");
  expect(query.select).toHaveBeenCalledExactlyOnceWith("id");
  expect(query.eq.mock.calls).toEqual([
    ["organization_id", workspace], ["created_by", actor], ["import_type", "portfolio"], ["status", "ready"],
  ]);
  expect(query.not.mock.calls).toEqual([["validation_hash", "is", null], ["validated_at", "is", null]]);
  expect(query.is).toHaveBeenCalledExactlyOnceWith("committed_at", null);
  expect(query.limit).toHaveBeenCalledExactlyOnceWith(2);
});

it("does not nominate a job when the workspace has multiple eligible validations", async () => {
  query.limit.mockResolvedValue({ data: [{ id: exactImport }, { id: "40000000-0000-4000-8000-000000000004" }], error: null });
  expect(await getFirstPortfolioImportResume(workspace)).toEqual({ mode: "multiple" });
});

it("keeps empty and unavailable reads distinct and never reads without an authenticated actor", async () => {
  query.limit.mockResolvedValueOnce({ data: [], error: null }).mockResolvedValueOnce({ data: null, error: { code: "42501" } });
  expect(await getFirstPortfolioImportResume(workspace)).toEqual({ mode: "none" });
  expect(await getFirstPortfolioImportResume(workspace)).toEqual({ mode: "unavailable" });
  from.mockClear();
  getUser.mockResolvedValue({ data: { user: null }, error: null });
  expect(await getFirstPortfolioImportResume(workspace)).toEqual({ mode: "unavailable" });
  expect(from).not.toHaveBeenCalled();
});
