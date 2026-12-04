"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { assessmentUpdate } from "@/lib/validation/enterprise-assessment";

type UpdateState = { error: string };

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
  try {
    const { error } = await (await createClient()).rpc("update_enterprise_assessment", {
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
    if (error) return { error: "The assessment could not be updated. Refresh and try again." };
  } catch {
    return { error: "The update could not be confirmed. Try again with the same details." };
  }

  revalidatePath("/platform/assessments");
  redirect(`/platform/assessments/${value.assessmentId}`);
}
