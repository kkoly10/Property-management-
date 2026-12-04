"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";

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
const path = "/settings/assisted-implementation";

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
  redirect(value.action === "claim" && value.requestedImport ? `${path}?importJob=${value.requestedImport}` : path);
}
