import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "workspace-owner" } } }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { import_type: "combined" } }) }) }) }),
    rpc,
  }),
}));

const expectedValidationHash = "a".repeat(64);
const importJobId = "10000000-0000-4000-8000-000000000001";
const commit = () => POST(new Request(`http://localhost/api/v1/imports/${importJobId}/commit`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedValidationHash }),
}), { params: Promise.resolve({ importJobId }) });

beforeEach(() => vi.resetAllMocks());

it("explains loss of full-import admission and forwards the exact approved validation", async () => {
  rpc.mockResolvedValue({ error: { message: "IMPORT_PLAN_UNAVAILABLE" } });
  const response = await commit();
  expect(response.status).toBe(402);
  expect(await response.json()).toEqual({ error: "A current plan with full import is required. The validation receipt is still available." });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("commit_combined_import", {
    p_import_job_id: importJobId, p_expected_validation_hash: expectedValidationHash,
  });
});

it.each(["IMPORT_COMMIT_BUSY", "ASSISTED_IMPORT_STAGE_BUSY"])("turns %s into a retryable conflict", async (message) => {
  rpc.mockResolvedValue({ error: { message } });
  const response = await commit();
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "Another update is in progress. Retry the import after it finishes." });
});
