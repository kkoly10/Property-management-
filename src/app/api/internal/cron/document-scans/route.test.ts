import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET } from "./route";

const { rpc, createAdminClient, dispatch, evidenceScan } = vi.hoisted(() => {
  const rpc = vi.fn();
  return {
    rpc,
    createAdminClient: vi.fn(() => ({ rpc: (name: string, args: unknown) => ({ abortSignal: () => rpc(name, args) }) })),
    dispatch: vi.fn(),
    evidenceScan: vi.fn(),
  };
});
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient }));
vi.mock("@/lib/runtime/jobs", () => ({ runDocumentScanDispatch: dispatch }));
vi.mock("@/lib/rental-evidence/worker", () => ({ runRentalEvidenceScan: evidenceScan }));

const cronSecret = "crecy-scan-test-cron-secret";
const documentSummary = { claimed: 2, cleaned: 2, failed: 0, unsettled: 0 };

function request(secret = cronSecret) {
  return new Request("https://app.example.test/api/internal/cron/document-scans", {
    headers: { authorization: `Bearer ${secret}` },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", cronSecret);
  vi.stubEnv("CRECY_INTERNAL_WORKER_SECRET", "");
  vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");
  vi.stubEnv("VERCEL_DEPLOYMENT_ID", "");
  rpc.mockResolvedValue({ error: null });
  dispatch.mockResolvedValue({ ok: true, summary: documentSummary });
  evidenceScan.mockResolvedValue({ state: "disabled", claimed: 0, failed: 0 });
});

afterEach(() => vi.unstubAllEnvs());

it("records a successful regular scan and no restricted evidence metrics when disabled", async () => {
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(documentSummary);
  expect(rpc).toHaveBeenCalledWith("record_runtime_heartbeat", {
    p_job: "document-scans", p_started_at: expect.any(String), p_status: 200,
  });
});

it("reports an interrupted restricted evidence scan while preserving ordinary scan results", async () => {
  evidenceScan.mockRejectedValueOnce(new Error("Restricted worker response unavailable"));

  const response = await GET(request());
  expect(response.status).toBe(207);
  expect(await response.json()).toEqual({ ...documentSummary, evidence: { state: "worker-interrupted", claimed: 0, failed: 1 } });
  expect(rpc).toHaveBeenCalledWith("record_runtime_heartbeat", {
    p_job: "document-scans", p_started_at: expect.any(String), p_status: 207,
  });
});

it("waits for restricted evidence settlement after the ordinary worker interrupts", async () => {
  dispatch.mockRejectedValueOnce(new Error("Ordinary worker response unavailable"));
  const restricted = Promise.withResolvers<{ state: string; claimed: number; failed: number }>();
  evidenceScan.mockReturnValueOnce(restricted.promise);

  const responsePromise = GET(request()).catch((error: unknown) => error);
  await vi.waitFor(() => expect(evidenceScan).toHaveBeenCalledOnce());
  expect(rpc).not.toHaveBeenCalled();
  restricted.resolve({ state: "processed", claimed: 1, failed: 0 });

  const response = await responsePromise;
  expect(response).toBeInstanceOf(Response);
  if (!(response instanceof Response)) return;
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({ error: "Document scan worker was interrupted." });
  expect(rpc).toHaveBeenCalledWith("record_runtime_heartbeat", {
    p_job: "document-scans", p_started_at: expect.any(String), p_status: 502,
  });
});

it("returns the ordinary worker configuration error and refuses uncredentialed runs", async () => {
  const rejected = await GET(request("invalid-test-cron-secret"));
  expect(rejected.status).toBe(401);
  expect(createAdminClient).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
  expect(evidenceScan).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();

  dispatch.mockResolvedValueOnce({ ok: false, status: 503, error: "Scanner is unavailable." });
  const response = await GET(request());
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "Scanner is unavailable." });
  expect(rpc).toHaveBeenCalledWith("record_runtime_heartbeat", {
    p_job: "document-scans", p_started_at: expect.any(String), p_status: 503,
  });
});
