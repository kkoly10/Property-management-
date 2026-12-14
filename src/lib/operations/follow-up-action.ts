"use server";

import { revalidatePath } from "next/cache";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { parseFollowUpSubmission, readFollowUpStoredValues, type FollowUpSaveResult } from "./follow-up-contract";

const refusals = new Map([
  ["INVALID_FOLLOW_UP", "Check the date and reopen the case if needed."],
  ["FOLLOW_UP_ASSIGNEE_UNAVAILABLE", "That teammate is no longer eligible for this property."],
  ["FOLLOW_UP_REVISION_CONFLICT", "Someone changed this follow-up. Reload the record to see the latest version."],
  ["FOLLOW_UP_SUBJECT_CLOSED", "This case has closed. Its previous follow-up is still recorded."],
  ["FOLLOW_UP_NOT_FOUND", "This follow-up is no longer available in your property scope."],
  ["ORGANIZATION_SCOPE_DENIED", "The workspace changed. Reopen this case in its workspace."],
]);

export async function recordFollowUpAction(form: FormData): Promise<FollowUpSaveResult> {
  const result = parseFollowUpSubmission(form);
  if (!result.success) return { status: "rejected", message: "Check the date and reopen the case if needed." };
  const submission = result.data;

  try {
    const context = await getOrganizationContext();
    if (context.state === "error") return { status: "unconfirmed" };
    if (context.state !== "active" || context.active.organizationId !== submission.organizationId) {
      return { status: "rejected", message: "The workspace changed. Reopen this case in its workspace." };
    }
    const supabase = await createClient();
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError?.name === "AuthRetryableFetchError") return { status: "unconfirmed" };
    const actorId = auth.user?.id;
    if (authError || !actorId || actorId !== submission.expectedActorId) {
      return { status: "rejected", message: "Sign in with the original operator account to continue this follow-up." };
    }

    const { data, error } = await supabase.rpc("record_operational_follow_up", {
      p_organization_id: context.active.organizationId, p_kind: submission.kind, p_resource_id: submission.resourceId,
      p_expected_revision: submission.expectedRevision, p_operation_id: submission.operationId,
      p_assignee_membership_id: submission.assignee || null, p_due_on: submission.dueOn || null, p_waiting_reason: submission.waiting || null,
    });
    if (error) {
      const refusal = refusals.get(error.message);
      return refusal ? { status: "rejected", message: refusal } : { status: "unconfirmed" };
    }
    const saved = readFollowUpStoredValues(data, submission);
    if (!saved) return { status: "unconfirmed" };

    if (submission.kind === "conversation") revalidatePath("/app/messages/" + submission.resourceId);
    if (submission.kind === "work_order" && submission.requestId) revalidatePath("/app/maintenance/" + submission.requestId);
    if (submission.kind === "inquiry" || submission.kind === "tour") revalidatePath("/app/rentals", "layout");
    revalidatePath("/app/follow-ups");
    return { status: "confirmed", receipt: {
      ...saved, actorId, organizationId: context.active.organizationId,
      kind: submission.kind, resourceId: submission.resourceId, operationId: submission.operationId,
    } };
  } catch {
    return { status: "unconfirmed" };
  }
}
