"use server";

import { z } from "zod";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";

const requestSchema = z.object({
  organizationId: z.uuid(),
  documentVersionId: z.uuid(),
  jobId: z.uuid(),
  operationId: z.uuid(),
  reason: z.string().trim().min(8).max(500),
});
const receiptSchema = z.object({
  documentScanJobId: z.uuid(),
  documentVersionId: z.uuid(),
  status: z.literal("queued"),
  uploadStatus: z.literal("quarantined"),
  correlationId: z.uuid(),
});

const uncertain = { status: "unconfirmed", message: "The retry could not be confirmed. Submit the same request again." } as const;
const errors: Record<string, string> = {
  AUTHENTICATION_REQUIRED: "Sign in again to retry this document scan.",
  DOCUMENT_SCAN_RETRY_TARGET_UNAVAILABLE: "This version’s retry is unavailable. Reload the document.",
  ORGANIZATION_SCOPE_DENIED: "You no longer have permission to retry this document scan.",
  DOCUMENT_SCOPE_DENIED: "You no longer have permission to retry this document scan.",
  DOCUMENT_SCAN_JOB_NOT_FOUND: "This scan could not be found. Reload the document.",
  DOCUMENT_VERSION_NOT_FOUND: "This scan could not be found. Reload the document.",
  DOCUMENT_SCAN_JOB_NOT_DEAD_LETTERED: "This scan no longer needs a retry. Reload the document.",
  DOCUMENT_VERSION_NOT_SCANNABLE: "This version cannot be scanned again. Reload the document.",
  SCAN_RETRY_REASON_REQUIRED: "Enter a reason between 8 and 500 characters.",
  IDEMPOTENCY_CONFLICT: "This retry was already used for a different request. Reload the document.",
};

export async function retryDocumentScanAction(input: z.input<typeof requestSchema>) {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { status: "error", message: "Check the document and enter a reason between 8 and 500 characters." } as const;
  const { organizationId, documentVersionId, jobId, operationId, reason } = parsed.data;
  try {
    const context = await getOrganizationContext();
    if (context.state === "error") return uncertain;
    if (context.state !== "active" || context.active.organizationId !== organizationId) {
      return { status: "error", message: "Reopen the document in its original workspace to retry the scan." } as const;
    }
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("retry_exact_operator_document_scan", {
      p_organization_id: organizationId,
      p_document_version_id: documentVersionId,
      p_document_scan_job_id: jobId,
      p_reason: reason,
      p_idempotency_key: operationId,
    });
    if (error) {
      const message = errors[error.message];
      return typeof message === "string" ? { status: "error", message } as const : uncertain;
    }
    const receipt = receiptSchema.safeParse(data);
    if (!receipt.success || receipt.data.documentScanJobId !== jobId || receipt.data.documentVersionId !== documentVersionId) return uncertain;
    return { status: "queued" } as const;
  } catch {
    return uncertain;
  }
}
