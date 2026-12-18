import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET } from "./route";

const { createClient, createAdminClient, hasServerSupabaseCredential, getActiveOrganizationId } = vi.hoisted(() => ({
  createClient: vi.fn(), createAdminClient: vi.fn(), hasServerSupabaseCredential: vi.fn(), getActiveOrganizationId: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient, hasServerSupabaseCredential }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const requestId = "20000000-0000-4000-8000-000000000001";
const documentId = "30000000-0000-4000-8000-000000000001";
const released = {
  documentId, versionId: "31000000-0000-4000-8000-000000000001", fileName: "photo-30000000.jpg", mimeType: "image/jpeg",
  storageBucket: "private-documents", storagePath: `organizations/example/maintenance_request/${requestId}/v/photo.jpg`,
};
const getUser = vi.fn();
const rpc = vi.fn();
const bucket = vi.fn();
const signUrl = vi.fn();

function open(document = documentId) {
  return GET(new Request(`https://app.example.invalid/api/v1/maintenance-requests/${requestId}/photos/${document}`),
    { params: Promise.resolve({ requestId, documentId: document }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.invalid");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "fixture-publishable-key");
  getUser.mockResolvedValue({ data: { user: { id: "staff" } }, error: null });
  getActiveOrganizationId.mockResolvedValue(organizationId);
  rpc.mockResolvedValue({ data: released, error: null });
  createClient.mockResolvedValue({ auth: { getUser }, rpc });
  hasServerSupabaseCredential.mockReturnValue(true);
  bucket.mockReturnValue({ createSignedUrl: signUrl });
  createAdminClient.mockReturnValue({ storage: { from: bucket } });
});

afterEach(() => vi.unstubAllEnvs());

it("signs a one-minute inline link for exactly the photo the staff member's session was released", async () => {
  const signedUrl = "https://example.invalid/storage/v1/object/sign/fixture";
  signUrl.mockResolvedValueOnce({ data: { signedUrl }, error: null });

  const response = await open();

  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_maintenance_request_photo_file", {
    p_organization_id: organizationId, p_request_id: requestId, p_document_id: documentId,
  });
  expect(signUrl).toHaveBeenCalledExactlyOnceWith(released.storagePath, 60);
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(signedUrl);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});

it("answers every refusal with the same not-found and signs nothing", async () => {
  for (const message of ["MAINTENANCE_PHOTO_NOT_FOUND", "ORGANIZATION_SCOPE_DENIED"]) {
    rpc.mockResolvedValueOnce({ data: null, error: { message } });
    const response = await open();
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "That photo is not available." });
  }
  expect(signUrl).not.toHaveBeenCalled();
});

it("never signs something that is not an image, or a different file", async () => {
  rpc.mockResolvedValueOnce({ data: { ...released, mimeType: "application/pdf" }, error: null });
  expect((await open()).status).toBe(502);
  rpc.mockResolvedValueOnce({ data: { ...released, documentId: "30000000-0000-4000-8000-000000000002" }, error: null });
  expect((await open()).status).toBe(502);
  expect(signUrl).not.toHaveBeenCalled();
});

it("refuses without a session or an active workspace", async () => {
  getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
  expect((await open()).status).toBe(401);
  getActiveOrganizationId.mockResolvedValueOnce(null);
  expect((await open()).status).toBe(404);
  expect(rpc).not.toHaveBeenCalled();
});
