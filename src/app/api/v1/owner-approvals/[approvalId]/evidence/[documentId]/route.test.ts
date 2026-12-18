import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET } from "./route";

const { createClient, createAdminClient, hasServerSupabaseCredential } = vi.hoisted(() => ({
  createClient: vi.fn(), createAdminClient: vi.fn(), hasServerSupabaseCredential: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient, hasServerSupabaseCredential }));

const approvalId = "d0000000-0000-4000-8000-000000000001";
const documentId = "d3000000-0000-4000-8000-000000000001";
const released = {
  documentId, versionId: "d3100000-0000-4000-8000-000000000001", fileName: "igniter.jpg", mimeType: "image/jpeg",
  storageBucket: "private-documents", storagePath: `organizations/example/work_order/example/${documentId}/igniter.jpg`,
};
const getUser = vi.fn();
const rpc = vi.fn();
const bucket = vi.fn();
const signUrl = vi.fn();

function open(approval = approvalId, document = documentId) {
  return GET(new Request(`https://owner.example.invalid/api/v1/owner-approvals/${approval}/evidence/${document}`),
    { params: Promise.resolve({ approvalId: approval, documentId: document }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.invalid");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "fixture-publishable-key");
  getUser.mockResolvedValue({ data: { user: { id: "owner" } }, error: null });
  rpc.mockResolvedValue({ data: released, error: null });
  createClient.mockResolvedValue({ auth: { getUser }, rpc });
  hasServerSupabaseCredential.mockReturnValue(true);
  bucket.mockReturnValue({ createSignedUrl: signUrl });
  createAdminClient.mockReturnValue({ storage: { from: bucket } });
});

afterEach(() => vi.unstubAllEnvs());

it("signs a one-minute download for exactly the file the owner's own session was released", async () => {
  const signedUrl = "https://example.invalid/storage/v1/object/sign/fixture";
  signUrl.mockResolvedValueOnce({ data: { signedUrl }, error: null });

  const response = await open();

  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_owner_approval_evidence_file", {
    p_approval_request_id: approvalId, p_document_id: documentId,
  });
  expect(bucket).toHaveBeenCalledExactlyOnceWith("private-documents");
  expect(signUrl).toHaveBeenCalledExactlyOnceWith(released.storagePath, 60, { download: "igniter.jpg" });
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(signedUrl);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
});

it("answers every refusal with the same not-found and signs nothing", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { code: "P0002", message: "OWNER_APPROVAL_EVIDENCE_NOT_FOUND" } });

  const response = await open();

  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "That file is not available." });
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(createAdminClient).not.toHaveBeenCalled();
});

it("requires a signed-in owner before asking the database", async () => {
  getUser.mockResolvedValueOnce({ data: { user: null }, error: null });

  expect((await open()).status).toBe(401);
  expect(rpc).not.toHaveBeenCalled();
  expect(createAdminClient).not.toHaveBeenCalled();
});

it("rejects malformed ids without creating a session client", async () => {
  expect((await open("not-an-approval", documentId)).status).toBe(400);
  expect((await open(approvalId, "../../other-file")).status).toBe(400);
  expect(createClient).not.toHaveBeenCalled();
});

it("reports a missing server key or setup mode as unavailable without authorizing", async () => {
  hasServerSupabaseCredential.mockReturnValueOnce(false);
  expect((await open()).status).toBe(503);
  expect(rpc).not.toHaveBeenCalled();

  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
  expect((await open()).status).toBe(503);
  expect(createClient).toHaveBeenCalledOnce();
});

it("never signs a payload outside the private document bucket or for another file", async () => {
  for (const data of [
    { ...released, storageBucket: "public-assets" },
    { ...released, documentId: "d3000000-0000-4000-8000-000000000002" },
    { ...released, storagePath: "" },
    null,
  ]) {
    rpc.mockResolvedValueOnce({ data, error: null });
    expect((await open()).status).toBe(502);
  }
  expect(createAdminClient).not.toHaveBeenCalled();
});

it("does not turn an unexpected database or storage failure into a download", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
  expect((await open()).status).toBe(502);

  signUrl.mockResolvedValueOnce({ data: null, error: { message: "Object not found" } });
  expect((await open()).status).toBe(502);
});
