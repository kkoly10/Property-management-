import "server-only";

import { z } from "zod";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { readinessSchema } from "@/lib/validation/workspace-closure-readiness";

const contextSchema = z.object({ caseId: z.uuid(), caseVersion: z.int().positive(), intakeVersion: z.int().positive() });
const archiveIdentity = z.object({ generationAuditId: z.uuid(), exportId: z.uuid() });
const sha256 = z.string().trim().toLowerCase().regex(/^[0-9a-f]{64}$/);
const receiptSchema = contextSchema.extend(archiveIdentity.shape).extend({
  reviewId: z.uuid(), manifestSha256: sha256, recordedAt: z.iso.datetime({ offset: true }),
});
const candidateSchema = archiveIdentity.extend({
  recordCount: z.int().min(0).max(10_000), originalCount: z.int().min(0).max(96),
  originalsRequested: z.boolean(), generatedAt: z.iso.datetime({ offset: true }),
});
const reviewSchema = z.object({
  organizationId: z.uuid(),
  context: contextSchema.nullable(),
  candidates: z.array(candidateSchema).max(12),
  reviews: z.array(receiptSchema).max(12),
});
export type WorkspaceArchiveReview = z.infer<typeof reviewSchema> & {
  lookup?: "found" | "invalid" | "not_found" | "unavailable";
};
const candidateLookup = z.object({
  organizationId: z.uuid(), context: contextSchema.nullable(), candidate: candidateSchema.nullable(),
});

const historyPage = z.strictObject({
  organizationId: z.uuid(), context: contextSchema.nullable(), items: z.array(receiptSchema).max(25), nextId: z.uuid().nullable(),
});

const savedReadinessSchema = contextSchema.extend({
  organizationId: z.uuid(), reviewId: z.uuid(), exportId: z.uuid(), manifestSha256: sha256, readiness: readinessSchema,
});

const versionInput = z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(z.int().max(2_147_483_647));
const reviewInput = z.object({
  organizationId: z.uuid(), caseId: z.uuid(), caseVersion: versionInput, intakeVersion: versionInput,
  generationAuditId: z.uuid(), manifestSha256: sha256, operationId: z.uuid(), confirmed: z.literal("on"),
});

export async function readWorkspaceArchiveReview(
  supabase: Awaited<ReturnType<typeof createClient>>, organizationId: string, exportId?: string | null,
): Promise<WorkspaceArchiveReview | undefined> {
  let overview;
  try {
    const result = await supabase.rpc("get_workspace_archive_review", { p_organization_id: organizationId });
    const review = reviewSchema.safeParse(result.data);
    if (result.error || !review.success || review.data.organizationId !== organizationId) return undefined;
    overview = review.data;
  } catch {
    return undefined;
  }
  if (exportId === undefined) return overview;
  const empty = { ...overview, candidates: [] };
  if (exportId === null) return { ...empty, lookup: "invalid" };
  if (!overview.context) return { ...empty, lookup: "not_found" };

  try {
    const { data, error } = await supabase.rpc("get_workspace_archive_review_candidate", {
      p_organization_id: organizationId, p_export_id: exportId,
    });
    const exact = candidateLookup.safeParse(data);
    if (error || !exact.success || exact.data.organizationId !== organizationId) return { ...empty, lookup: "unavailable" };
    const { candidate, context } = exact.data;
    if (!context || context.caseId !== overview.context.caseId || context.caseVersion !== overview.context.caseVersion
      || context.intakeVersion !== overview.context.intakeVersion || !candidate || candidate.exportId !== exportId) {
      return { ...empty, lookup: "not_found" };
    }
    return { ...overview, lookup: "found", candidates: [candidate] };
  } catch {
    return { ...empty, lookup: "unavailable" };
  }
}

export async function getWorkspaceArchiveReviewHistory(beforeId: string | null, invalidCursor: boolean) {
  const context = await getOrganizationContext();
  if (context.state === "setup" || context.state === "error") return { mode: "unavailable" } as const;
  if (context.state !== "active") return { mode: "workspace_required" } as const;
  const { organizationId, displayName, roleCode } = context.active;
  if (roleCode !== "org_owner") return { mode: "forbidden" } as const;

  try {
    // The RPC checks owner and MFA before rejecting a zero page size and before reading receipts.
    const { data, error } = await (await createClient()).rpc("get_workspace_archive_review_history", {
      p_organization_id: organizationId, p_before_review_id: beforeId, p_limit: invalidCursor ? 0 : 25,
    });
    if (error?.message === "MFA_REQUIRED") return { mode: "mfa" } as const;
    if (error?.code === "42501") return { mode: "forbidden" } as const;
    if (error?.message === "ARCHIVE_REVIEW_HISTORY_CURSOR_UNAVAILABLE"
      || (invalidCursor && error?.code === "22023" && error.message === "INVALID_ARCHIVE_REVIEW_HISTORY_PAGE")) {
      return { mode: "cursor_unavailable" } as const;
    }
    if (invalidCursor) return { mode: "unavailable" } as const;
    const result = historyPage.safeParse(data);
    if (!error && result.success && result.data.organizationId === organizationId) {
      return { mode: "ready", workspaceName: displayName, ...result.data } as const;
    }
  } catch {
    return { mode: "unavailable" } as const;
  }
  return { mode: "unavailable" } as const;
}

export async function getWorkspaceArchiveReviewReadiness(reviewId: string) {
  const context = await getOrganizationContext();
  if (context.state === "setup" || context.state === "error") return { mode: "unavailable" } as const;
  if (context.state !== "active") return { mode: "workspace_required" } as const;
  const { organizationId, displayName, roleCode } = context.active;
  if (roleCode !== "org_owner") return { mode: "forbidden" } as const;

  try {
    const { data, error } = await (await createClient()).rpc("get_workspace_archive_review_readiness", {
      p_organization_id: organizationId, p_review_id: reviewId,
    });
    if (error?.message === "MFA_REQUIRED") return { mode: "mfa" } as const;
    if (error?.code === "42501") return { mode: "forbidden" } as const;
    if (data === null && !error) return { mode: "missing" } as const;
    const result = savedReadinessSchema.safeParse(data);
    if (!error && result.success && result.data.organizationId === organizationId
      && result.data.reviewId === reviewId && result.data.readiness.organizationId === organizationId) {
      return { mode: "ready", workspaceName: displayName, ...result.data } as const;
    }
  } catch {
    return { mode: "unavailable" } as const;
  }
  return { mode: "unavailable" } as const;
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
