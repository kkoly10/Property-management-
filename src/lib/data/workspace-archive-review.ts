import "server-only";

import { z } from "zod";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";

const contextSchema = z.object({ caseId: z.uuid(), caseVersion: z.int().positive(), intakeVersion: z.int().positive() });
const archiveIdentity = z.object({ generationAuditId: z.uuid(), exportId: z.uuid() });
const sha256 = z.string().trim().toLowerCase().regex(/^[0-9a-f]{64}$/);
const receiptSchema = contextSchema.extend(archiveIdentity.shape).extend({
  reviewId: z.uuid(), manifestSha256: sha256, recordedAt: z.iso.datetime({ offset: true }),
});
const reviewSchema = z.object({
  organizationId: z.uuid(),
  context: contextSchema.nullable(),
  candidates: z.array(archiveIdentity.extend({
    recordCount: z.int().min(0).max(10_000), originalCount: z.int().min(0).max(96),
    originalsRequested: z.boolean(), generatedAt: z.iso.datetime({ offset: true }),
  })).max(12),
  reviews: z.array(receiptSchema).max(12),
});
export type WorkspaceArchiveReview = z.infer<typeof reviewSchema>;

const versionInput = z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(z.int().max(2_147_483_647));
const reviewInput = z.object({
  organizationId: z.uuid(), caseId: z.uuid(), caseVersion: versionInput, intakeVersion: versionInput,
  generationAuditId: z.uuid(), manifestSha256: sha256, operationId: z.uuid(), confirmed: z.literal("on"),
});

export async function readWorkspaceArchiveReview(supabase: Awaited<ReturnType<typeof createClient>>, organizationId: string) {
  try {
    const result = await supabase.rpc("get_workspace_archive_review", { p_organization_id: organizationId });
    const review = reviewSchema.safeParse(result.data);
    return !result.error && review.success && review.data.organizationId === organizationId ? review.data : undefined;
  } catch {
    return undefined;
  }
}

export async function recordWorkspaceArchiveReview(form: FormData) {
  const input = reviewInput.safeParse(Object.fromEntries(form));
  if (!input.success) return "invalid";
  const data = input.data;
  const context = await getOrganizationContext();
  if (context.state !== "active" || context.active.organizationId !== data.organizationId) return "changed";
  if (context.active.roleCode !== "org_owner") return "forbidden";
  try {
    const supabase = await createClient();
    const { data: session, error: sessionError } = await supabase.auth.getUser();
    if (sessionError || !session.user) return "forbidden";
    const result = await supabase.rpc("record_workspace_archive_review", {
      p_organization_id: context.active.organizationId, p_case_id: data.caseId,
      p_case_version: data.caseVersion, p_intake_version: data.intakeVersion,
      p_generation_audit_id: data.generationAuditId, p_manifest_sha256: data.manifestSha256,
      p_operation_id: data.operationId, p_confirmed: true,
    });
    if (result.error) {
      switch (result.error.message) {
        case "MFA_REQUIRED": return "mfa";
        case "ORGANIZATION_SCOPE_DENIED":
        case "WORKSPACE_OWNER_REQUIRED": return "forbidden";
        case "WORKSPACE_ARCHIVE_CHECKSUM_MISMATCH": return "checksum";
        case "WORKSPACE_ARCHIVE_UNAVAILABLE":
        case "WORKSPACE_ARCHIVE_ALREADY_REVIEWED":
        case "IDEMPOTENCY_CONFLICT": return "changed";
        default: return result.error.code === "40001" ? "changed" : "unavailable";
      }
    }
    const resultReceipt = receiptSchema.safeParse(result.data);
    return resultReceipt.success && resultReceipt.data.generationAuditId === data.generationAuditId
      && resultReceipt.data.caseId === data.caseId && resultReceipt.data.caseVersion === data.caseVersion
      && resultReceipt.data.intakeVersion === data.intakeVersion && resultReceipt.data.manifestSha256 === data.manifestSha256
      ? "saved" : "unavailable";
  } catch {
    return "unavailable";
  }
}
