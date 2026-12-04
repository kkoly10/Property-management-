import { createHash } from "node:crypto";
import { strFromU8, strToU8, unzipSync } from "fflate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const bindings = vi.hoisted(() => ({ context: vi.fn(), rpc: vi.fn(), user: vi.fn(), sign: vi.fn(), storage: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: bindings.context }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({ url: "https://fixtures.supabase.co", publishableKey: "test" }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: bindings.user }, rpc: bindings.rpc, storage: { from: bindings.storage } }),
}));

import { POST } from "./route";

const org = "26953092-a622-4b5f-b041-e48daf180a45";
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
  bindings.user.mockResolvedValue({ data: { user: { id: "owner" } }, error: null });
  bindings.storage.mockReturnValue({ createSignedUrl: bindings.sign });
  bindings.sign.mockResolvedValue({ data: { signedUrl: "https://fixtures.supabase.co/storage/v1/object/sign/private-documents/signed" } });
  bindings.rpc.mockResolvedValueOnce({ data: snapshot(), error: null }).mockResolvedValueOnce({ data: true, error: null });
});
afterEach(() => vi.unstubAllGlobals());

it("gives a pinned original and manifest hashes to the owner after an authority recheck", async () => {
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
});

it("blocks cross-origin and changed workspace requests before a snapshot", async () => {
  expect((await POST(request(true, "https://example.invalid"))).status).toBe(403);
  bindings.context.mockResolvedValueOnce({ state: "active", active: { organizationId: versionId, roleCode: "org_owner" } });
  expect((await POST(request())).status).toBe(409);
  expect(bindings.rpc).not.toHaveBeenCalled();
  expect(bindings.sign).not.toHaveBeenCalled();
});

it("fails the entire package if an original's bytes or final authority changed", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("wrong version")));
  expect((await POST(request())).status).toBe(502);
  expect(bindings.rpc).toHaveBeenCalledTimes(1);

  vi.stubGlobal("fetch", vi.fn(async () => new Response(original)));
  bindings.rpc.mockReset().mockResolvedValueOnce({ data: snapshot() }).mockResolvedValueOnce({ data: false });
  expect((await POST(request())).status).toBe(409);
});

it("exports only structured data when requested without originals", async () => {
  bindings.rpc.mockReset().mockResolvedValueOnce({ data: snapshot(false) }).mockResolvedValueOnce({ data: true });
  const response = await POST(request(false));
  expect(response.status).toBe(200);
  expect(bindings.sign).not.toHaveBeenCalled();
  const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
  expect(Object.keys(files).sort()).toEqual(["SHA256SUMS.txt", "manifest.json", "records.json"]);
});
