import { createHash } from "node:crypto";
import { strToU8, zipSync } from "fflate";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getOrganizationContext } from "@/lib/organization/context";
import { createAdminClient, hasServerSupabaseCredential } from "@/lib/supabase/admin";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_RECORDS_BYTES = 5 * 1024 * 1024;
const MAX_RECORD_COUNT = 10_000;
const MAX_ORIGINALS_BYTES = 32 * 1024 * 1024;
const DOCUMENT_BUCKET = "private-documents";
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
const changedExport = "The export is unavailable because access or the document inventory changed. Start a fresh export.";
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const requestSchema = z.object({ organizationId: z.uuid(), includeOriginals: z.boolean() }).strict();
const originalSchema = z.object({
  versionId: z.uuid(), path: z.string().min(1).max(1024), originalFilename: z.string().min(1).max(512),
  sha256: digest, sizeBytes: z.int().nonnegative().max(MAX_ORIGINALS_BYTES),
}).strict();
const preparationSchema = z.object({
  exportId: z.uuid(), snapshotText: z.string().max(MAX_RECORDS_BYTES), snapshotSha256: digest,
  files: z.array(originalSchema).max(96),
}).strict();
const snapshotSchema = z.object({
  formatVersion: z.literal(1), exportId: z.uuid(), organizationId: z.uuid(),
  snapshotAt: z.iso.datetime({ offset: true }), originalsRequested: z.boolean(),
  datasets: z.record(z.string().regex(/^[a-z_]+$/), z.array(z.record(z.string(), z.unknown()))),
}).strict();

const sha256 = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");

function failure(status: number, error: string) {
  return NextResponse.json({ error }, { status, headers });
}

function databaseFailure(message?: string) {
  switch (message) {
    case "MFA_REQUIRED": return failure(403, "Verify with your authenticator to export the portfolio.");
    case "WORKSPACE_OWNER_REQUIRED":
    case "ORGANIZATION_SCOPE_DENIED": return failure(403, "Portfolio export requires ownership of the selected workspace.");
    case "PORTFOLIO_EXPORT_RATE_LIMITED": return failure(429, "An export was just prepared. Wait a moment and try again.");
    case "PORTFOLIO_EXPORT_ORIGINAL_LIMIT": return failure(422, "This portfolio exceeds the original-file limit. Clear the option to include originals and retry for the structured records.");
    case "PORTFOLIO_EXPORT_RECORD_LIMIT": return failure(422, "This portfolio exceeds the structured-record limit for an interactive export.");
    default: return failure(503, "Portfolio export is temporarily unavailable.");
  }
}

class BodyLimitError extends Error {}

async function readBounded(body: ReadableStream<Uint8Array>, limit: number) {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => undefined);
        throw new BodyLimitError();
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

type Original = z.infer<typeof originalSchema>;
const archivePath = (original: Original) => {
  const basename = original.originalFilename.split(/[\\/]/).pop()?.replace(/[^\p{L}\p{N}._ -]/gu, "_")
    .replace(/^\.+/, "").replace(/[. ]+$/, "").slice(0, 160);
  return `documents/${original.versionId}/${basename || "original"}`;
};

async function readOriginal(
  supabase: Awaited<ReturnType<typeof createClient>>, original: Original, storageOrigin: string, signal: AbortSignal,
) {
  const signed = await supabase.storage.from(DOCUMENT_BUCKET).createSignedUrl(original.path, 60);
  if (signed.error || !signed.data) throw new Error("Document unavailable");
  const url = new URL(signed.data.signedUrl);
  if (url.origin !== storageOrigin) throw new Error("Storage origin changed");
  const response = await fetch(url, { cache: "no-store", redirect: "error", signal });
  if (!response.ok || !response.body) throw new Error("Document unavailable");
  const bytes = await readBounded(response.body, original.sizeBytes);
  if (bytes.byteLength !== original.sizeBytes || sha256(bytes) !== original.sha256) {
    throw new Error("Document integrity check failed");
  }
  return bytes;
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return failure(403, "Start the export from your workspace.");
  if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json" || !request.body) {
    return failure(415, "Use the workspace portfolio export form.");
  }

  let input;
  try {
    const payload: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readBounded(request.body, 1024)));
    input = requestSchema.safeParse(payload);
  } catch (error) {
    return error instanceof BodyLimitError ? failure(413, "The export request is too large.") : failure(400, "Check the export request and try again.");
  }
  if (!input.success) return failure(400, "Check the export request and try again.");

  const config = getPublicSupabaseConfig();
  if (!config) return databaseFailure();
  const requested = input.data;
  try {
    const context = await getOrganizationContext();
    if (context.state !== "active" || context.active.organizationId !== requested.organizationId) {
      return failure(409, "The selected workspace changed. Open its settings and start the export again.");
    }
    if (context.active.roleCode !== "org_owner") return databaseFailure("WORKSPACE_OWNER_REQUIRED");
    const supabase = await createClient();
    const { data: session, error: sessionError } = await supabase.auth.getUser();
    if (sessionError || !session.user) return failure(401, "Sign in to export your portfolio.");

    const result = await supabase.rpc("prepare_portfolio_export", {
      p_organization_id: requested.organizationId, p_include_originals: requested.includeOriginals,
    });
    if (result.error) return databaseFailure(result.error.message);
    const preparation = preparationSchema.parse(result.data);
    const snapshot = snapshotSchema.parse(JSON.parse(preparation.snapshotText));
    const records = strToU8(preparation.snapshotText);
    const datasetCounts = Object.fromEntries(Object.entries(snapshot.datasets).map(([name, rows]) => [name, rows.length]));
    const recordCount = Object.values(datasetCounts).reduce((total, count) => total + count, 0);
    if (snapshot.organizationId !== requested.organizationId || snapshot.exportId !== preparation.exportId
      || snapshot.originalsRequested !== requested.includeOriginals
      || records.byteLength > MAX_RECORDS_BYTES || sha256(records) !== preparation.snapshotSha256
      || recordCount > MAX_RECORD_COUNT
      || (!requested.includeOriginals && preparation.files.length > 0)
      || preparation.files.reduce((total, file) => total + file.sizeBytes, 0) > MAX_ORIGINALS_BYTES
      || new Set(preparation.files.map((file) => file.versionId)).size !== preparation.files.length) {
      return databaseFailure();
    }

    const files: Record<string, Uint8Array> = { "records.json": records };
    const originals: { file: string; versionId: string; originalFilename: string; sizeBytes: number; sha256: string }[] = [];
    const storageOrigin = new URL(config.url).origin;
    const transferDeadline = AbortSignal.any([AbortSignal.timeout(45_000), request.signal]);
    try {
      for (let offset = 0; offset < preparation.files.length; offset += 4) {
        await Promise.all(preparation.files.slice(offset, offset + 4).map(async (original) => {
          const file = archivePath(original);
          files[file] = await readOriginal(supabase, original, storageOrigin, transferDeadline);
        }));
      }
      for (const original of preparation.files) {
        originals.push({ file: archivePath(original), versionId: original.versionId, originalFilename: original.originalFilename,
          sizeBytes: original.sizeBytes, sha256: original.sha256 });
      }
    } catch {
      return failure(502, "An original could not be verified. Retry, or export the structured records separately.");
    }

    const manifest = strToU8(JSON.stringify({
      formatVersion: 1, exportId: snapshot.exportId, organizationId: snapshot.organizationId,
      snapshotAt: snapshot.snapshotAt, originalsRequested: snapshot.originalsRequested,
      records: { file: "records.json", sizeBytes: records.byteLength, sha256: preparation.snapshotSha256,
        datasets: datasetCounts },
      originals,
    }, null, 2));
    const manifestSha256 = sha256(manifest);
    files["manifest.json"] = manifest;
    files["SHA256SUMS.txt"] = strToU8([
      `${manifestSha256}  manifest.json`, `${preparation.snapshotSha256}  records.json`,
      ...originals.map((original) => `${original.sha256}  ${original.file}`),
    ].join("\n") + "\n");
    const bundle = zipSync(files, { level: 0 });

    const authorization = await supabase.rpc("authorize_portfolio_export_download", {
      p_organization_id: requested.organizationId, p_export_id: preparation.exportId,
      p_snapshot_sha256: preparation.snapshotSha256,
    });
    if (authorization.error) return databaseFailure(authorization.error.message);
    if (authorization.data !== true) {
      return failure(409, changedExport);
    }
    if (hasServerSupabaseCredential(config.url)) {
      const receipt = await createAdminClient().rpc("record_portfolio_archive_generation", {
        p_organization_id: requested.organizationId, p_actor_user_id: session.user.id, p_export_id: preparation.exportId,
        p_snapshot_sha256: preparation.snapshotSha256, p_manifest_sha256: manifestSha256,
        p_record_count: recordCount, p_original_count: originals.length,
      });
      // Allow already-authorized exports while the additive RPC is rolling out.
      if (receipt.error?.code !== "PGRST202") {
        if (receipt.error) return databaseFailure(receipt.error.message);
        if (receipt.data !== true) return failure(409, changedExport);
      }
    }
    let offset = 0;
    const contents = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset === bundle.length) { controller.close(); return; }
        const end = Math.min(offset + 65_536, bundle.length);
        controller.enqueue(bundle.subarray(offset, end));
        offset = end;
      },
    });
    return new Response(contents, {
      headers: {
        ...headers,
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="crecy-portfolio-${preparation.exportId}.zip"`,
      },
    });
  } catch {
    return databaseFailure();
  }
}
