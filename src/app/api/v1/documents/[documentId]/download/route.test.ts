import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET } from "./route";

const createClient = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient }));

const documentId = "e2000000-0000-4000-8000-000000000022";
const versionId = "e2000000-0000-4000-8000-000000000023";
const getUser = vi.fn();
const readVersion = vi.fn();
const filter = vi.fn();
const select = vi.fn();
const table = vi.fn();
const storage = vi.fn();
const signUrl = vi.fn();

function request(id = documentId, version = versionId) {
  return GET(new Request(`https://operator.example.invalid/api/v1/documents/${id}/download?versionId=${version}`),
    { params: Promise.resolve({ documentId: id }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.invalid");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "fixture-publishable-key");
  getUser.mockResolvedValue({ data: { user: { id: "operator" } }, error: null });
  filter.mockReturnThis();
  select.mockReturnValue({ eq: filter, maybeSingle: readVersion });
  table.mockReturnValue({ select });
  storage.mockReturnValue({ createSignedUrl: signUrl });
  createClient.mockResolvedValue({ auth: { getUser }, from: table, storage: { from: storage } });
});

afterEach(() => vi.unstubAllEnvs());

it("returns a defined response without creating an auth client when downloads are unavailable", async () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
  createClient.mockRejectedValueOnce(new Error("Supabase is not configured"));

  const response = await request("preview-document-clean", "preview-version-clean");

  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "Document downloads are unavailable." });
  expect(createClient).not.toHaveBeenCalled();
});

it("requires a signed-in actor when connected", async () => {
  getUser.mockResolvedValueOnce({ data: { user: null }, error: null });

  expect((await request()).status).toBe(401);
  expect(table).not.toHaveBeenCalled();
  expect(signUrl).not.toHaveBeenCalled();
});

it("only signs the exact clean version resolved by the authenticated client", async () => {
  const signedUrl = "https://example.invalid/fixture-download";
  readVersion.mockResolvedValueOnce({ data: { storage_bucket: "private-documents", storage_path: "fixture/receipt.pdf",
    original_filename: "receipt.pdf" }, error: null });
  signUrl.mockResolvedValueOnce({ data: { signedUrl }, error: null });

  const response = await request();

  expect(table).toHaveBeenCalledWith("document_versions");
  expect(filter.mock.calls).toEqual([["document_id", documentId], ["upload_status", "clean"], ["id", versionId]]);
  expect(storage).toHaveBeenCalledWith("private-documents");
  expect(signUrl).toHaveBeenCalledWith("fixture/receipt.pdf", 60, { download: "receipt.pdf" });
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(signedUrl);
});

it("leaves an unavailable exact version unsigned", async () => {
  readVersion.mockResolvedValueOnce({ data: null, error: null });

  expect((await request()).status).toBe(404);
  expect(signUrl).not.toHaveBeenCalled();
});
