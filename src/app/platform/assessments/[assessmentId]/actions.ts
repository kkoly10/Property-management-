"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { assessmentUpdate, assessmentUpdateReceipt, type AssessmentUpdate } from "@/lib/validation/enterprise-assessment";

type UpdateState = { error: string; retry?: AssessmentUpdate };
const nextStatus = { contact: "contacted", accept: "accepted", handoff: "validation_handoff", close: "closed" } as const;
const assessmentRejectionCodes = new Set(["22023", "23505", "40001", "42501", "55000", "P0002"]);

export async function updateAssessment(_state: UpdateState, form: FormData): Promise<UpdateState> {
  const input = assessmentUpdate.safeParse({
    assessmentId: form.get("assessmentId"),
    expectedRevision: form.get("revision"),
    action: form.get("action"),
    assignedActorId: form.get("assignedActorId") ?? "",
    operationKey: form.get("operationKey"),
  });
  if (!input.success) return { error: "Review the assessment action and try again." };

  const value = input.data;
  const unconfirmed = { error: "The update could not be confirmed. Retry the same action.", retry: value };
  try {
    const { data, error, status } = await (await createClient()).rpc("update_enterprise_assessment", {
      p_assessment_id: value.assessmentId,
      p_expected_revision: value.expectedRevision,
      p_action: value.action,
      p_assigned_actor_id: value.assignedActorId,
      p_operation_key: value.operationKey,
    });
    if (error?.message === "MFA_STEP_UP_REQUIRED") return { error: "Verify with MFA and try again." };
    if (error?.message === "ASSESSMENT_REVISION_CHANGED") return { error: "Someone updated this assessment. Refresh before continuing." };
    if (error?.message === "ASSESSMENT_TRANSITION_UNAVAILABLE") return { error: "This action is unavailable at the current stage. Refresh and review the assessment." };
    if (error?.message === "ASSESSMENT_ASSIGNEE_UNAVAILABLE") return { error: "That staff member is unavailable. Refresh and choose an active reviewer." };
    // PostgREST can return HTTP 500 for a definitive SQL rejection such as P0002.
    if (error && !assessmentRejectionCodes.has(error.code) && (status === 0 || status >= 500)) return unconfirmed;
    if (error) return { error: "The assessment could not be updated. Refresh and try again." };

    const receipt = assessmentUpdateReceipt.safeParse(data);
    if (!receipt.success || receipt.data.assessmentId !== value.assessmentId
      || receipt.data.revision !== value.expectedRevision + 1) return unconfirmed;
    const currentStatus = receipt.data.status;
    const expectedStatus = value.action === "assign" ? (value.assignedActorId ? "reviewing" : "new") : nextStatus[value.action];
    const retainedStatus = value.action === "assign" && (currentStatus === "contacted" || currentStatus === "accepted" || currentStatus === "validation_handoff");
    if (currentStatus !== expectedStatus && !retainedStatus) return unconfirmed;
  } catch {
    return unconfirmed;
  }

  revalidatePath("/platform/assessments");
  redirect(`/platform/assessments/${value.assessmentId}`);
}
