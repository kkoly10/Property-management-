import { createHash } from "node:crypto";
import { strFromU8, strToU8, unzipSync } from "fflate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const bindings = vi.hoisted(() => ({ context: vi.fn(), rpc: vi.fn(), record: vi.fn(), hasCredential: vi.fn(),
  user: vi.fn(), sign: vi.fn(), storage: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: bindings.context }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({ url: "https://fixtures.supabase.co", publishableKey: "test" }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: bindings.record }),
  hasServerSupabaseCredential: bindings.hasCredential }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: bindings.user }, rpc: bindings.rpc, storage: { from: bindings.storage } }),
}));

import { POST } from "./route";

const org = "26953092-a622-4b5f-b041-e48daf180a45";
const ownerId = "afae0363-d3f4-4965-af27-d3a84d5c9402";
const exportId = "3016cced-703c-457c-8017-a47707d39826";
const versionId = "86a172cc-393a-4b20-87d5-0ae13c222734";
const original = strToU8("original file");
const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const snapshotAt = "2026-12-04T00:00:00Z";

function request(includeOriginals = true, origin = "https://app.crecyos.com") {
  return new Request("https://app.crecyos.com/api/v1/portfolio-export", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ organizationId: org, includeOriginals }),
  });
}
function snapshot(includeOriginals = true) {
  const snapshotText = JSON.stringify({ formatVersion: 1, exportId, organizationId: org, snapshotAt,
    originalsRequested: includeOriginals, datasets: { properties: [{ id: "property" }] } });
  return { exportId, snapshotText, snapshotSha256: hash(strToU8(snapshotText)), files: includeOriginals ? [{
    versionId, path: "organization/original.pdf", originalFilename: "../actual.pdf", sha256: hash(original),
    sizeBytes: original.byteLength,
  }] : [] };
}

beforeEach(() => {
  vi.resetAllMocks();
  bindings.context.mockResolvedValue({ state: "active", active: { organizationId: org, roleCode: "org_owner" } });
  bindings.user.mockResolvedValue({ data: { user: { id: ownerId } }, error: null });
  bindings.storage.mockReturnValue({ createSignedUrl: bindings.sign });
  bindings.sign.mockResolvedValue({ data: { signedUrl: "https://fixtures.supabase.co/storage/v1/object/sign/private-documents/signed" } });
  bindings.rpc.mockResolvedValueOnce({ data: snapshot(), error: null }).mockResolvedValueOnce({ data: true, error: null });
  bindings.record.mockResolvedValue({ data: true, error: null });
  bindings.hasCredential.mockReturnValue(true);
});
afterEach(() => vi.unstubAllGlobals());

it("records the exact generated manifest and preserves the authorized ZIP download", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(original)));
  const response = await POST(request());
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
  expect(strFromU8(files["records.json"])).toBe(snapshot().snapshotText);
  const fileName = `documents/${versionId}/actual.pdf`;
  expect(Array.from(files[fileName])).toEqual(Array.from(original));
  const manifest = JSON.parse(strFromU8(files["manifest.json"]));
  expect(manifest.originals[0]).toMatchObject({ versionId, file: fileName, sha256: hash(original) });
  expect(manifest.records.sha256).toBe(hash(files["records.json"]));
  expect(strFromU8(files["SHA256SUMS.txt"])).toContain(`${hash(files["manifest.json"])}  manifest.json`);
  expect(bindings.sign).toHaveBeenCalledWith("organization/original.pdf", 60);
  expect(bindings.rpc).toHaveBeenLastCalledWith("authorize_portfolio_export_download", {
    p_organization_id: org, p_export_id: exportId, p_snapshot_sha256: snapshot().snapshotSha256,
  });
  expect(bindings.record).toHaveBeenCalledExactlyOnceWith("record_portfolio_archive_generation", {
    p_organization_id: org, p_actor_user_id: ownerId, p_export_id: exportId, p_snapshot_sha256: hash(files["records.json"]),
    p_manifest_sha256: hash(files["manifest.json"]), p_record_count: 1, p_original_count: 1,
  });
  expect(bindings.rpc.mock.invocationCallOrder[1]).toBeLessThan(bindings.record.mock.invocationCallOrder[0]);
});

it("blocks cross-origin and changed workspace requests before a snapshot", async () => {
  expect((await POST(request(true, "https://example.invalid"))).status).toBe(403);
  bindings.context.mockResolvedValueOnce({ state: "active", active: { organizationId: versionId, roleCode: "org_owner" } });
  expect((await POST(request())).status).toBe(409);
  expect(bindings.rpc).not.toHaveBeenCalled();
  expect(bindings.sign).not.toHaveBeenCalled();
  expect(bindings.record).not.toHaveBeenCalled();
});

it("fails the entire package if an original's bytes or final authority changed", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("wrong version")));
  expect((await POST(request())).status).toBe(502);
  expect(bindings.rpc).toHaveBeenCalledTimes(1);
  expect(bindings.record).not.toHaveBeenCalled();

  vi.stubGlobal("fetch", vi.fn(async () => new Response(original)));
  bindings.rpc.mockReset().mockResolvedValueOnce({ data: snapshot() }).mockResolvedValueOnce({ data: false });
  expect((await POST(request())).status).toBe(409);
  expect(bindings.record).not.toHaveBeenCalled();
});

it("exports only structured data when requested without originals", async () => {
  bindings.rpc.mockReset().mockResolvedValueOnce({ data: snapshot(false) }).mockResolvedValueOnce({ data: true });
  const response = await POST(request(false));
  expect(response.status).toBe(200);
  expect(bindings.sign).not.toHaveBeenCalled();
  const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
  expect(Object.keys(files).sort()).toEqual(["SHA256SUMS.txt", "manifest.json", "records.json"]);
  expect(bindings.record).toHaveBeenCalledExactlyOnceWith("record_portfolio_archive_generation", expect.objectContaining({
    p_manifest_sha256: hash(files["manifest.json"]), p_record_count: 1, p_original_count: 0,
  }));
});

it("requires current user MFA before recording or releasing the archive", async () => {
  bindings.rpc.mockReset().mockResolvedValueOnce({ data: snapshot(false) })
    .mockResolvedValueOnce({ data: null, error: { message: "MFA_REQUIRED" } });
  expect((await POST(request(false))).status).toBe(403);
  expect(bindings.record).not.toHaveBeenCalled();
});

it("withholds the archive if its generation receipt fails", async () => {
  bindings.rpc.mockReset().mockResolvedValueOnce({ data: snapshot(false) }).mockResolvedValueOnce({ data: true });
  bindings.record.mockResolvedValueOnce({ data: null, error: { message: "PORTFOLIO_EXPORT_GENERATION_CONFLICT" } });
  const response = await POST(request(false));
  expect(response.status).toBe(503);
  expect(response.headers.get("content-disposition")).toBeNull();
});

it.each(["older schema", "public-only configuration"])("preserves authorized exports during %s compatibility", async (mode) => {
  bindings.rpc.mockReset().mockResolvedValueOnce({ data: snapshot(false) }).mockResolvedValueOnce({ data: true });
  if (mode === "older schema") {
    bindings.record.mockResolvedValueOnce({ data: null, error: { code: "PGRST202" } });
  } else {
    bindings.hasCredential.mockReturnValue(false);
  }
  const response = await POST(request(false));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/zip");
  expect(bindings.record).toHaveBeenCalledTimes(mode === "older schema" ? 1 : 0);

  bindings.rpc.mockReset().mockResolvedValueOnce({ data: snapshot(false) }).mockResolvedValueOnce({ data: false });
  expect((await POST(request(false))).status).toBe(409);
  expect(bindings.record).toHaveBeenCalledTimes(mode === "older schema" ? 1 : 0);
});

it.each([false, { code: "42501", message: "WORKSPACE_OWNER_REQUIRED" }])(
  "withholds the archive when the recorder detects a changed grant or inventory (%s)", async (denial) => {
    bindings.rpc.mockReset().mockResolvedValueOnce({ data: snapshot(false) }).mockResolvedValueOnce({ data: true });
    bindings.record.mockResolvedValueOnce(denial ? { data: null, error: denial } : { data: false, error: null });
    expect((await POST(request(false))).status).toBe(denial ? 403 : 409);
  },
);
