import { queueRecordId } from "@/lib/data/queue-cursor";
import { createClient } from "@/lib/supabase/client";

/**
 * Browser side of a private document upload, for forms that take one file in passing (a payment's
 * receipt) rather than through Documents: grant → signed upload → finalize, then watch the scan. The
 * same three server steps as the Documents upload form, so the file lands quarantined and is usable only
 * once the scanner clears it.
 */
export type UploadParent = { type: "organization" | "property" | "unit" | "organization_membership"; id: string };
export type UploadStage = "hashing" | "uploading" | "finalizing";

async function sha256Hex(file: File) {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function uploadPrivateDocument(input: {
  organizationId: string; parent: UploadParent; documentType: string; title: string; file: File;
  onStage?: (stage: UploadStage) => void;
}): Promise<{ documentId: string; scanStatus: string }> {
  const { organizationId, parent, documentType, title, file, onStage } = input;
  onStage?.("hashing");
  const checksum = await sha256Hex(file);
  const grantResponse = await fetch("/api/v1/documents/upload-grants", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
    body: JSON.stringify({ organizationId, parent, documentType, title, originalFilename: file.name, mimeType: file.type, sizeBytes: file.size }),
  });
  const grant = await grantResponse.json().catch(() => ({})) as { uploadUrl?: string; grantId?: string; storagePath?: string; error?: string };
  if (!grantResponse.ok || !grant.uploadUrl || !grant.grantId || !grant.storagePath) throw new Error(grant.error ?? "The upload could not be prepared.");
  const token = new URL(grant.uploadUrl).searchParams.get("token");
  if (!token) throw new Error("The private upload token is missing.");

  onStage?.("uploading");
  const uploaded = await createClient().storage.from("private-documents")
    .uploadToSignedUrl(grant.storagePath, token, file, { contentType: file.type, upsert: false });
  if (uploaded.error) throw uploaded.error;

  onStage?.("finalizing");
  const finalizeResponse = await fetch("/api/v1/documents/finalize", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
    body: JSON.stringify({ grantId: grant.grantId, sha256Hex: checksum }),
  });
  const finalized = await finalizeResponse.json().catch(() => ({})) as { documentId?: unknown; scanStatus?: unknown; error?: string };
  const documentId = queueRecordId(finalized.documentId);
  if (!finalizeResponse.ok || !documentId) throw new Error(finalized.error ?? "The document could not be finalized.");
  return { documentId, scanStatus: typeof finalized.scanStatus === "string" ? finalized.scanStatus : "pending" };
}

/** Polls the scan until it is clean or rejected; "pending" means it is still running when the wait ends. */
export async function waitForScan(documentId: string, options: { attempts?: number; intervalMs?: number; cancelled?: () => boolean } = {}) {
  const { attempts = 40, intervalMs = 3_000, cancelled = () => false } = options;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    if (cancelled()) return "pending" as const;
    const response = await fetch(`/api/v1/documents/scan-status?ids=${documentId}`, { cache: "no-store" }).catch(() => null);
    const body = response?.ok ? await response.json().catch(() => null) as { versions?: Array<{ documentId?: string; uploadStatus?: string }> } | null : null;
    const status = body?.versions?.find((version) => version.documentId === documentId)?.uploadStatus;
    if (status === "clean" || status === "rejected") return status;
  }
  return "pending" as const;
}
