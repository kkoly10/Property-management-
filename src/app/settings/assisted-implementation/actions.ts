"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { assistedImplementationPath as path, possessionRecoveryHref } from "./possession-navigation";

const actionInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("claim"), organizationId: z.uuid(), operationKey: z.uuid(), assessmentId: z.uuid(),
    requestedImport: z.uuid().optional() }),
  z.object({ action: z.literal("validation"), organizationId: z.uuid(), operationKey: z.uuid(), assessmentId: z.uuid(),
    revision: z.string().regex(/^(?:0|[1-9][0-9]{0,8})$/).transform(Number),
    importJobId: z.uuid(), validationHash: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.object({ action: z.literal("cutover-review"), organizationId: z.uuid(), operationKey: z.uuid(),
    assessmentId: z.uuid(), validationReceiptId: z.uuid(), proofHash: z.string().regex(/^[0-9a-f]{64}$/),
    confirmed: z.literal("on") }),
]);

export async function saveAssistedImplementation(_state: { error: string }, form: FormData) {
  const input = actionInput.safeParse(Object.fromEntries(form));
  if (!input.success) return { error: "Check the assessment reference and try again." };
  const value = input.data;
  const context = await getOrganizationContext();
  if (context.state !== "active" || context.active.roleCode !== "org_owner"
    || context.active.organizationId !== value.organizationId) {
    return { error: "The selected workspace changed. Reopen its implementation settings." };
  }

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
    if (result.error || !result.data) return { error: "The workspace update could not be recorded." };
  } catch {
    return { error: "We couldn’t confirm the workspace update. Try again with the same details." };
  }
  revalidatePath(path);
  const importJob = value.action === "claim" ? value.requestedImport : value.action === "validation" ? value.importJobId : undefined;
  redirect(importJob ? `${path}?importJob=${importJob}` : path);
}

const importStageInput = z.object({
  organizationId: z.uuid(), assessmentId: z.uuid(), importJobId: z.uuid(), operationKey: z.uuid(),
  proofHash: z.string().regex(/^[0-9a-f]{64}$/), version: z.string().regex(/^(?:0|[1-9][0-9]{0,8})$/).transform(Number),
  state: z.enum(["held", "approved", "canceled"]), confirmed: z.literal("on"),
});
const importStageErrors: Record<string, string> = {
  MFA_REQUIRED: "Verify with your authenticator and try again.",
  ASSISTED_IMPORT_STAGE_VERSION_CHANGED: "The import stage changed. Refresh to review the latest status.",
  ASSISTED_IMPORT_STAGE_PROOF_CHANGED: "The recorded validation or source changed. Review the current import before trying again.",
  ASSISTED_IMPORT_STAGE_UNAVAILABLE: "This stage action is no longer available. Refresh to review what can be done.",
  WORKSPACE_NEW_WORK_UNAVAILABLE: "This workspace has stopped accepting new import stages.",
};

export async function saveAssistedImportStage(_state: { error: string }, form: FormData) {
  const input = importStageInput.safeParse(Object.fromEntries(form));
  if (!input.success) return { error: "Confirm the import stage action and try again." };
  const value = input.data;
  const context = await getOrganizationContext();
  if (context.state !== "active" || context.active.roleCode !== "org_owner" || context.active.organizationId !== value.organizationId) {
    return { error: "The selected workspace changed. Reopen its implementation settings." };
  }

  try {
    const { data, error } = await (await createClient()).rpc("record_assisted_import_stage", {
      p_organization_id: value.organizationId, p_assessment_id: value.assessmentId, p_import_job_id: value.importJobId,
      p_expected_version: value.version, p_expected_proof_hash: value.proofHash, p_state: value.state,
      p_confirmed: true, p_operation_key: value.operationKey,
    });
    if (error?.code === "55P03") return { error: "Another import update is in progress. Try again after it finishes." };
    if (error) return { error: importStageErrors[error.message] ?? "The import stage could not be recorded." };
    const receipt = z.object({ actionId: z.uuid(), version: z.int().positive(), state: importStageInput.shape.state }).safeParse(data);
    if (!receipt.success || receipt.data.version !== value.version + 1 || receipt.data.state !== value.state) {
      return { error: "The import stage could not be confirmed. Retry with the same details." };
    }
  } catch {
    return { error: "The import stage could not be confirmed. Retry with the same details." };
  }
  revalidatePath(path);
  revalidatePath(`/app/imports/${value.importJobId}`);
  redirect(`${path}?importJob=${value.importJobId}`);
}

const possessionInput = z.object({
  organizationId: z.uuid(), importJobId: z.uuid(), propertyId: z.uuid(), reviewId: z.uuid(), operationKey: z.uuid(),
  possessionAfter: z.uuid().optional(),
  proofHash: z.string().regex(/^[0-9a-f]{64}$/), version: z.string().regex(/^(?:0|[1-9][0-9]{0,8})$/).transform(Number),
  state: z.enum(["held", "released"]), confirmed: z.literal("on"),
});
const possessionReceipt = z.object({ stageActionId: z.uuid(), version: z.int().positive(), state: possessionInput.shape.state });
const possessionErrors: Record<string, string> = {
  MFA_REQUIRED: "Verify with your authenticator and try again.",
  ASSISTED_POSSESSION_VERSION_CONFLICT: "The property stage changed. Refresh to see its current state.",
  ASSISTED_POSSESSION_REVIEW_CHANGED: "The cutover proof changed. Review the current import evidence again.",
  ASSISTED_POSSESSION_NOT_ALL_SCHEDULED: "At least one of the imported tenancies is no longer scheduled.",
  ASSISTED_POSSESSION_CLEAN_AGREEMENTS_REQUIRED: "File a clean signed agreement for every scheduled tenancy at this property.",
  ASSISTED_POSSESSION_UNAVAILABLE: "The workspace or assessment can no longer accept this action.",
};

export async function saveAssistedPossessionStage(_state: { error: string }, form: FormData) {
  const input = possessionInput.safeParse(Object.fromEntries(form));
  if (!input.success) return { error: "Confirm the scheduled possession action and try again." };
  const value = input.data;
  const context = await getOrganizationContext();
  if (context.state !== "active" || context.active.roleCode !== "org_owner"
    || context.active.organizationId !== value.organizationId) {
    return { error: "The selected workspace changed. Reopen its implementation settings." };
  }
  try {
    const { data, error } = await (await createClient()).rpc("record_assisted_possession_stage", {
      p_organization_id: value.organizationId, p_import_job_id: value.importJobId, p_property_id: value.propertyId,
      p_review_id: value.reviewId, p_proof_hash: value.proofHash, p_expected_version: value.version,
      p_state: value.state, p_confirmed: true, p_operation_key: value.operationKey,
    });
    if (error?.code === "55P03") return { error: "A tenancy is being updated for this property. Retry the hold after it finishes." };
    if (error) return { error: possessionErrors[error.message] ?? "The scheduled possession action could not be recorded." };
    const receipt = possessionReceipt.safeParse(data);
    if (!receipt.success || receipt.data.state !== value.state || receipt.data.version !== value.version + 1) {
      return { error: "The action could not be confirmed. Retry the same form." };
    }
  } catch {
    return { error: "The action could not be confirmed. Try again with the same details." };
  }
  revalidatePath(path);
  redirect(possessionRecoveryHref(value.propertyId, value.importJobId, value.possessionAfter));
}
