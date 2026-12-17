"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { assistedImplementationPath as path, possessionPropertiesHref, possessionRecoveryHref } from "./possession-navigation";

const actionUuid = z.uuid().toLowerCase();
const actionScope = { organizationId: actionUuid, operationKey: actionUuid, assessmentId: actionUuid };
const actionInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("claim"), ...actionScope, requestedImport: actionUuid.optional() }),
  z.object({ action: z.literal("validation"), ...actionScope,
    revision: z.string().regex(/^(?:0|[1-9][0-9]{0,8})$/).transform(Number),
    importJobId: actionUuid, validationHash: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.object({ action: z.literal("cutover-review"), ...actionScope,
    validationReceiptId: actionUuid, proofHash: z.string().regex(/^[0-9a-f]{64}$/),
    confirmed: z.literal("on"),
    returnImportJobId: actionUuid.optional(), returnPropertyId: actionUuid.optional(),
    returnTenancyAfter: actionUuid.optional(), returnPropertyAfter: actionUuid.optional() }),
]);
type AssistedAction = z.infer<typeof actionInput>;
type AssistedActionState = { error: string; retry?: AssistedAction };
const actionTime = z.iso.datetime({ offset: true });
const claimReceipt = z.object({ assessmentId: actionUuid, claimedAt: actionTime });
const validationReceipt = z.object({ receiptId: actionUuid, revision: z.int().positive(), recordedAt: actionTime });
const cutoverReceipt = z.object({ reviewId: actionUuid, recordedAt: actionTime });
const definitiveActionErrors = new Set(["22023", "23505", "40001", "42501", "55000", "P0002"]);

function isUnconfirmedAction(code: string, status: number) {
  // PostgREST can use HTTP 500 for a definitive database rejection such as P0002.
  return !definitiveActionErrors.has(code) && (status === 0 || status >= 500);
}

function confirmsAction(action: AssistedAction, data: unknown) {
  switch (action.action) {
    case "claim": {
      const receipt = claimReceipt.safeParse(data);
      return receipt.success && receipt.data.assessmentId === action.assessmentId;
    }
    case "validation": {
      const receipt = validationReceipt.safeParse(data);
      return receipt.success && receipt.data.revision === action.revision + 1;
    }
    case "cutover-review": return cutoverReceipt.safeParse(data).success;
  }
}

export async function saveAssistedImplementation(_state: AssistedActionState, form: FormData): Promise<AssistedActionState> {
  const input = actionInput.safeParse(Object.fromEntries(form));
  if (!input.success) return { error: "Check the assessment reference and try again." };
  const value = input.data;
  const context = await getOrganizationContext();
  if (context.state !== "active" || context.active.roleCode !== "org_owner"
    || context.active.organizationId !== value.organizationId) {
    return { error: "The selected workspace changed. Reopen its implementation settings." };
  }

  const unconfirmed = { error: "We couldn’t confirm the workspace update. Retry the same action.", retry: value };

  try {
    const supabase = await createClient();
    const base = {
      p_organization_id: value.organizationId, p_assessment_id: value.assessmentId, p_operation_key: value.operationKey,
    };
    const result = value.action === "claim"
      ? await supabase.rpc("claim_assisted_workspace", base)
      : value.action === "validation"
        ? await supabase.rpc("record_assisted_import_validation", { ...base, p_expected_revision: value.revision,
          p_import_job_id: value.importJobId, p_expected_validation_hash: value.validationHash })
        : await supabase.rpc("record_assisted_cutover_review", { ...base, p_validation_receipt_id: value.validationReceiptId,
          p_expected_proof_hash: value.proofHash, p_review_confirmed: true });
    if (result.error?.message === "MFA_REQUIRED") return { error: "Verify with your authenticator and try again." };
    if (result.error?.message === "ASSISTED_ASSESSMENT_UNAVAILABLE") {
      return { error: "Check for an accepted assessment using your verified work email." };
    }
    if (result.error?.message === "ASSISTED_WORKSPACE_ALREADY_LINKED") return { error: "This workspace already has an assessment. Refresh to see it." };
    if (result.error?.message === "ASSISTED_VALIDATION_HAS_HELD_POSSESSION") {
      return { error: "Resolve the held scheduled tenancies before recording another import validation." };
    }
    if (result.error?.message === "ASSISTED_IMPORT_VALIDATION_CHANGED" || result.error?.message === "ASSISTED_VALIDATION_REVISION_CHANGED") {
      return { error: "The import validation or assessment changed. Reopen the validated job before recording it." };
    }
    if (result.error?.message === "ASSISTED_CUTOVER_PROOF_CHANGED" || result.error?.message === "ASSISTED_CUTOVER_REVIEW_UNAVAILABLE") {
      return { error: "The committed import or portfolio proof changed. Refresh and review the current evidence." };
    }
    if (result.error) {
      return isUnconfirmedAction(result.error.code, result.status)
        ? unconfirmed : { error: "The workspace update could not be recorded." };
    }
    if (!confirmsAction(value, result.data)) return unconfirmed;
  } catch {
    return unconfirmed;
  }
  revalidatePath(path);
  if (value.action === "cutover-review" && value.returnImportJobId) {
    if (value.returnPropertyId && !value.returnPropertyAfter) {
      redirect(possessionRecoveryHref(value.returnPropertyId, value.returnImportJobId, value.returnTenancyAfter));
    }
    if (value.returnPropertyAfter && !value.returnPropertyId && !value.returnTenancyAfter) {
      redirect(possessionPropertiesHref(value.returnImportJobId, value.returnPropertyAfter));
    }
  }
  const importJob = value.action === "claim" ? value.requestedImport : value.action === "validation" ? value.importJobId : undefined;
  redirect(importJob ? `${path}?importJob=${importJob}` : path);
}

const importStageInput = z.object({
  ...actionScope, importJobId: actionUuid, expectedActorId: actionUuid,
  proofHash: z.string().regex(/^[0-9a-f]{64}$/), version: z.string().regex(/^(?:0|[1-9][0-9]{0,8})$/).transform(Number),
  state: z.enum(["held", "approved", "canceled"]), confirmed: z.literal("on"),
});
export type AssistedStageResult = { status: "rejected"; error: string } | { status: "uncertain" }
  | { status: "confirmed"; operationKey: string };

function rejectStage(error: string): AssistedStageResult {
  return { status: "rejected", error };
}

async function getStageClient(expectedActorId: string) {
  const client = await createClient();
  const { data, error } = await client.auth.getUser();
  return !error && data.user?.id === expectedActorId ? client : null;
}

const actorChanged = "The signed-in account changed. Reopen implementation settings to review this action.";
const importStageReceipt = z.object({
  actionId: actionUuid, version: z.int().positive(), state: importStageInput.shape.state, recordedAt: actionTime,
});
const importStageErrors: Record<string, string> = {
  MFA_REQUIRED: "Verify with your authenticator and try again.",
  ASSISTED_IMPORT_STAGE_VERSION_CHANGED: "The import stage changed. Refresh to review the latest status.",
  ASSISTED_IMPORT_STAGE_PROOF_CHANGED: "The recorded validation or source changed. Review the current import before trying again.",
  ASSISTED_IMPORT_STAGE_UNAVAILABLE: "This stage action is no longer available. Refresh to review what can be done.",
  WORKSPACE_NEW_WORK_UNAVAILABLE: "This workspace has stopped accepting new import stages.",
};

export async function saveAssistedImportStage(form: FormData): Promise<AssistedStageResult> {
  const input = importStageInput.safeParse(Object.fromEntries(form));
  if (!input.success) return rejectStage("Confirm the import stage action and try again.");
  const value = input.data;
  const context = await getOrganizationContext();
  if (context.state !== "active" || context.active.roleCode !== "org_owner" || context.active.organizationId !== value.organizationId) {
    return rejectStage("The selected workspace changed. Reopen its implementation settings.");
  }

  try {
    const client = await getStageClient(value.expectedActorId);
    if (!client) return rejectStage(actorChanged);
    const { data, error, status } = await client.rpc("record_assisted_import_stage", {
      p_organization_id: value.organizationId, p_assessment_id: value.assessmentId, p_import_job_id: value.importJobId,
      p_expected_version: value.version, p_expected_proof_hash: value.proofHash, p_state: value.state,
      p_confirmed: true, p_operation_key: value.operationKey,
    });
    if (error?.code === "55P03") return rejectStage("Another import update is in progress. Try again after it finishes.");
    if (error) {
      if (Object.hasOwn(importStageErrors, error.message)) return rejectStage(importStageErrors[error.message]);
      return isUnconfirmedAction(error.code, status) ? { status: "uncertain" } : rejectStage("The import stage could not be recorded.");
    }
    const receipt = importStageReceipt.safeParse(data);
    if (!receipt.success || receipt.data.version !== value.version + 1 || receipt.data.state !== value.state) {
      return { status: "uncertain" };
    }
  } catch {
    return { status: "uncertain" };
  }
  revalidatePath(path);
  revalidatePath(`/app/imports/${value.importJobId}`);
  return { status: "confirmed", operationKey: value.operationKey };
}

const possessionInput = z.object({
  organizationId: actionUuid, importJobId: actionUuid, propertyId: actionUuid, reviewId: actionUuid, operationKey: actionUuid,
  expectedActorId: actionUuid,
  possessionAfter: actionUuid.optional(),
  proofHash: z.string().regex(/^[0-9a-f]{64}$/), version: z.string().regex(/^(?:0|[1-9][0-9]{0,8})$/).transform(Number),
  state: z.enum(["held", "released"]), confirmed: z.literal("on"),
});
const possessionReceipt = z.object({
  stageActionId: actionUuid, version: z.int().positive(), state: possessionInput.shape.state, recordedAt: actionTime,
});
const possessionErrors: Record<string, string> = {
  MFA_REQUIRED: "Verify with your authenticator and try again.",
  ASSISTED_POSSESSION_VERSION_CONFLICT: "The property stage changed. Refresh to see its current state.",
  ASSISTED_POSSESSION_REVIEW_CHANGED: "The cutover proof changed. Review the current import evidence again.",
  ASSISTED_POSSESSION_NOT_ALL_SCHEDULED: "At least one of the imported tenancies is no longer scheduled.",
  ASSISTED_POSSESSION_CLEAN_AGREEMENTS_REQUIRED: "File a clean signed agreement for every scheduled tenancy at this property.",
  ASSISTED_POSSESSION_UNAVAILABLE: "The workspace or assessment can no longer accept this action.",
};

export async function saveAssistedPossessionStage(form: FormData): Promise<AssistedStageResult> {
  const input = possessionInput.safeParse(Object.fromEntries(form));
  if (!input.success) return rejectStage("Confirm the scheduled possession action and try again.");
  const value = input.data;
  const context = await getOrganizationContext();
  if (context.state !== "active" || context.active.roleCode !== "org_owner"
    || context.active.organizationId !== value.organizationId) {
    return rejectStage("The selected workspace changed. Reopen its implementation settings.");
  }
  try {
    const client = await getStageClient(value.expectedActorId);
    if (!client) return rejectStage(actorChanged);
    const { data, error, status } = await client.rpc("record_assisted_possession_stage", {
      p_organization_id: value.organizationId, p_import_job_id: value.importJobId, p_property_id: value.propertyId,
      p_review_id: value.reviewId, p_proof_hash: value.proofHash, p_expected_version: value.version,
      p_state: value.state, p_confirmed: true, p_operation_key: value.operationKey,
    });
    if (error?.code === "55P03") return rejectStage("A tenancy is being updated for this property. Retry after it finishes.");
    if (error) {
      if (Object.hasOwn(possessionErrors, error.message)) return rejectStage(possessionErrors[error.message]);
      return isUnconfirmedAction(error.code, status) ? { status: "uncertain" } : rejectStage("The scheduled possession action could not be recorded.");
    }
    const receipt = possessionReceipt.safeParse(data);
    if (!receipt.success || receipt.data.state !== value.state || receipt.data.version !== value.version + 1) {
      return { status: "uncertain" };
    }
  } catch {
    return { status: "uncertain" };
  }
  revalidatePath(path);
  return { status: "confirmed", operationKey: value.operationKey };
}
