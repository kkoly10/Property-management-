import "server-only";
import { z } from "zod";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { readWorkspaceArchiveReview } from "./workspace-archive-review";

const count = z.number().int().nonnegative();
const readinessSchema = z.object({
  organizationId: z.uuid(),
  organizationStatus: z.enum(["trial", "active", "suspended", "closing", "closed"]),
  checkedAt: z.iso.datetime({ offset: true }),
  counts: z.object({
    occupiedTenancies: count, scheduledTenancies: count, pendingAgreements: count, pendingDocumentSignatures: count,
    residentLedgerPositions: count, openCharges: count, pendingPayments: count, unreconciledProviderPayments: count, pendingRefunds: count,
    openDisputes: count, pendingSettlements: count, reconciliationExceptions: count, unresolvedDepositTenancies: count,
    openWorkOrders: count, pendingOwnerApprovals: count, ownerLedgerPositions: count,
    openPrivacyRequests: count, privacyCasesWithHolds: count,
    // Historical saved review receipts and an older release during rollout lack these measurements.
    scheduledRenewals: count.optional(),
    unappliedResidentPayments: count.optional(), openVendorPayables: count.optional(),
    openMaintenanceRequests: count.optional(), unfinishedImportJobs: count.optional(), publishedListings: count.optional(),
    openInspectionAppointments: count.optional(),
    openRentalInquiries: count.optional(), openRentalTours: count.optional(), openRentalApplications: count.optional(),
    queuedOrClaimedNotifications: count.optional(), notificationsRequiringReview: count.optional(),
    queuedOrClaimedScans: count.optional(), scansRequiringReview: count.optional(), providerEventsRequiringReview: count.optional(),
    queuedOrClaimedRentalEvidenceScans: count.optional(), rentalEvidenceScansRequiringReview: count.optional(),
  }),
});

export type ClosureCounts = z.infer<typeof readinessSchema>["counts"];

const savedClosureAction = z.object({
  caseId: z.uuid(),
  caseVersion: z.number().int().positive(),
  status: z.enum(["requested", "reviewed", "canceled"]),
});
const closureReviewSchema = z.object({
  organizationId: z.uuid(),
  case: savedClosureAction.extend({
    recordedAt: z.iso.datetime({ offset: true }),
    reviewedReadiness: z.object({
      caseVersion: z.number().int().positive(),
      readiness: readinessSchema,
    }).nullable(),
  }).nullable(),
});
const closureActionInput = z.object({
  organizationId: z.uuid(),
  caseId: z.union([z.uuid(), z.literal("")]),
  caseVersion: z.string().regex(/^(?:0|[1-9][0-9]{0,8})$/).transform(Number),
  action: z.enum(["request", "review", "cancel"]),
  idempotencyKey: z.uuid(),
});
export type WorkspaceClosureReview = z.infer<typeof closureReviewSchema>;

const intakeControlSchema = z.object({
  organizationId: z.uuid(),
  version: count,
  action: z.enum(["pause", "resume"]).nullable(),
  recordedAt: z.iso.datetime({ offset: true }).nullable(),
  activeRentSchedules: count,
});
export type WorkspaceIntakeControl = z.infer<typeof intakeControlSchema>;
const intakeActionInput = z.object({
  organizationId: z.uuid(),
  expectedActorId: z.uuid(),
  version: z.string().regex(/^(?:0|[1-9][0-9]{0,8})$/).transform(Number),
  caseId: z.union([z.uuid(), z.literal("")]),
  caseVersion: z.union([z.string().regex(/^[1-9][0-9]{0,8}$/).transform(Number), z.literal("")]),
  action: z.enum(["pause", "resume"]),
  operationId: z.uuid(),
  confirmed: z.literal("on"),
});
const intakeReceiptSchema = z.object({
  organizationId: z.uuid(),
  action: z.enum(["pause", "resume"]),
  version: z.int().positive(),
  organizationStatus: z.enum(["trial", "active", "closing"]),
  recordedAt: z.iso.datetime({ offset: true }),
  replayed: z.boolean(),
});
const definitiveIntakeErrors = new Set(["22023", "23505", "23514", "40001", "42501", "55000", "P0002"]);

async function readWorkspaceClosureReview(supabase: Awaited<ReturnType<typeof createClient>>, organizationId: string) {
  try {
    const result = await supabase.rpc("get_workspace_closure_review", { p_organization_id: organizationId });
    if (result.error?.message === "WORKSPACE_OWNER_REQUIRED") return {};
    const review = closureReviewSchema.safeParse(result.data);
    if (result.error || !review.success || review.data.organizationId !== organizationId) return { reviewUnavailable: true };
    const snapshot = review.data.case?.reviewedReadiness;
    if (snapshot && snapshot.readiness.organizationId !== organizationId) return { reviewUnavailable: true };
    return { review: review.data };
  } catch {
    return { reviewUnavailable: true };
  }
}

async function readWorkspaceIntakeControl(supabase: Awaited<ReturnType<typeof createClient>>, organizationId: string) {
  try {
    const result = await supabase.rpc("get_workspace_intake_control", { p_organization_id: organizationId });
    const control = intakeControlSchema.safeParse(result.data);
    return !result.error && control.success && control.data.organizationId === organizationId ? control.data : undefined;
  } catch {
    return undefined;
  }
}

export async function getOrganizationClosureReadiness(archiveExportId?: string | null) {
  const context = await getOrganizationContext();
  if (context.state === "setup" || context.state === "error") return { state: "unavailable" } as const;
  if (context.state !== "active") return { state: "workspace_required" } as const;
  const { active } = context;

  try {
    const supabase = await createClient();
    const { data: session, error: sessionError } = await supabase.auth.getUser();
    if (sessionError || !session.user) return { state: "sign_in_required" } as const;
    const result = await supabase.rpc("get_organization_closure_readiness", { p_organization_id: active.organizationId });
    if (result.error?.message === "MFA_REQUIRED") return { state: "mfa_required", workspaceName: active.displayName } as const;
    if (result.error?.message === "ORGANIZATION_SCOPE_DENIED") return { state: "forbidden" } as const;
    const readiness = readinessSchema.safeParse(result.data);
    if (result.error || !readiness.success || readiness.data.organizationId !== active.organizationId) {
      return { state: "unavailable" } as const;
    }
    const [ownerReview, intake, archiveReview] = active.roleCode === "org_owner" ? await Promise.all([
      readWorkspaceClosureReview(supabase, active.organizationId), readWorkspaceIntakeControl(supabase, active.organizationId),
      readWorkspaceArchiveReview(supabase, active.organizationId, archiveExportId),
    ]) : [{}, undefined, undefined];
    return { state: "ready", workspaceName: active.displayName, readiness: readiness.data, ...ownerReview, intake, archiveReview, intakeActorId: intake ? session.user.id : undefined } as const;
  } catch {
    return { state: "unavailable" } as const;
  }
}

export async function recordWorkspaceIntakeAction(form: FormData) {
  const input = intakeActionInput.safeParse({
    organizationId: form.get("organizationId"), expectedActorId: form.get("expectedActorId"),
    version: form.get("intakeVersion"), caseId: form.get("caseId"),
    caseVersion: form.get("caseVersion"), action: form.get("intakeAction"), operationId: form.get("operationId"),
    confirmed: form.get("confirmed"),
  });
  if (!input.success) return "invalid";
  const data = input.data;
  const context = await getOrganizationContext();
  if (context.state !== "active" || context.active.organizationId !== data.organizationId) return "changed";
  if (context.active.roleCode !== "org_owner") return "forbidden";
  try {
    const supabase = await createClient();
    const { data: session, error: sessionError } = await supabase.auth.getUser();
    if (sessionError || !session.user) return "forbidden";
    if (session.user.id !== data.expectedActorId) return "changed";
    const result = await supabase.rpc("record_workspace_intake_action", {
      p_organization_id: context.active.organizationId,
      p_expected_version: data.version,
      p_review_case_id: data.caseId || null,
      p_review_case_version: typeof data.caseVersion === "number" ? data.caseVersion : null,
      p_action: data.action,
      p_operation_id: data.operationId,
      p_confirmed: true,
    });
    if (!result.error) {
      const receipt = intakeReceiptSchema.safeParse(result.data);
      if (!receipt.success || receipt.data.organizationId !== data.organizationId || receipt.data.action !== data.action
        || receipt.data.version !== data.version + 1 || (receipt.data.organizationStatus === "closing") !== (data.action === "pause")) {
        return "unconfirmed";
      }
      return { operationId: data.operationId };
    }
    switch (result.error.message) {
      case "MFA_REQUIRED": return "mfa";
      case "WORKSPACE_OWNER_REQUIRED":
      case "ORGANIZATION_SCOPE_DENIED": return "forbidden";
      case "WORKSPACE_INTAKE_OCCUPANCY_BLOCKED": return "blocked";
      case "CLOSURE_VERSION_CONFLICT":
      case "WORKSPACE_INTAKE_VERSION_CONFLICT":
      case "WORKSPACE_INTAKE_REFRESH_REQUIRED":
      case "WORKSPACE_INTAKE_ACTION_UNAVAILABLE":
      case "IDEMPOTENCY_CONFLICT": return "changed";
      default:
        if (result.error.code === "40001") return "changed";
        return !definitiveIntakeErrors.has(result.error.code) && (result.status === 0 || result.status >= 500)
          ? "unconfirmed" : "unavailable";
    }
  } catch {
    return "unconfirmed";
  }
}

export async function recordWorkspaceClosureAction(form: FormData) {
  const input = closureActionInput.safeParse({
    organizationId: form.get("organizationId"), caseId: form.get("caseId"), caseVersion: form.get("caseVersion"),
    action: form.get("closureAction"), idempotencyKey: form.get("idempotencyKey"),
  });
  if (!input.success) return "invalid";
  const request = input.data;
  const context = await getOrganizationContext();
  if (context.state !== "active" || context.active.organizationId !== request.organizationId) return "changed";

  try {
    const supabase = await createClient();
    const { data: session, error: sessionError } = await supabase.auth.getUser();
    if (sessionError || !session.user) return "forbidden";
    const result = await supabase.rpc("record_workspace_closure_action", {
      p_organization_id: context.active.organizationId,
      p_expected_case_id: request.caseId || null,
      p_expected_case_version: request.caseVersion,
      p_action: request.action,
      p_idempotency_key: request.idempotencyKey,
    });
    if (result.error) {
      switch (result.error.message) {
        case "MFA_REQUIRED": return "mfa";
        case "WORKSPACE_OWNER_REQUIRED":
        case "ORGANIZATION_SCOPE_DENIED": return "forbidden";
        case "CLOSURE_VERSION_CONFLICT":
        case "CLOSURE_REVIEW_ALREADY_ACTIVE_OR_UNAVAILABLE":
        case "CLOSURE_REVIEW_NOT_ACTIVE":
        case "IDEMPOTENCY_CONFLICT": return "changed";
        default: return "unavailable";
      }
    }
    return savedClosureAction.safeParse(result.data).success ? "saved" : "unavailable";
  } catch {
    return "unavailable";
  }
}
