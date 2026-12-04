"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/lib/actions/state";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { followUpKind, waitingReason } from "./follow-up-contract";

const input = z.object({
  organizationId: z.uuid(),
  kind: followUpKind,
  resourceId: z.uuid(),
  requestId: z.uuid().nullable(),
  expectedRevision: z.string().regex(/^\d{1,9}$/).transform(Number),
  operationId: z.uuid(),
  assignee: z.union([z.uuid(), z.literal("")]),
  dueOn: z.union([z.iso.date(), z.literal("")]),
  waiting: z.union([waitingReason, z.literal("")]),
});

const errors: Record<string, string> = {
  FOLLOW_UP_ASSIGNEE_UNAVAILABLE: "That teammate is no longer eligible for this property.",
  FOLLOW_UP_REVISION_CONFLICT: "Someone changed this follow-up. Reload the record to see the latest version.",
  IDEMPOTENCY_CONFLICT: "This form has already been used. Reload the record before trying again.",
  FOLLOW_UP_SUBJECT_CLOSED: "This case has closed. Its previous follow-up is still recorded.",
};

export async function recordFollowUpAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  const result = input.safeParse({
    organizationId: form.get("organizationId"), kind: form.get("kind"), resourceId: form.get("resourceId"),
    requestId: form.get("requestId"), expectedRevision: form.get("expectedRevision"), operationId: form.get("operationId"),
    assignee: form.get("assignee"), dueOn: form.get("dueOn"), waiting: form.get("waiting"),
  });
  if (!result.success) return { status: "error", message: "Check the date and reopen the case if needed." };
  const data = result.data;
  const organizationId = await getActiveOrganizationId();
  if (organizationId !== data.organizationId) return { status: "error", message: "The workspace changed. Reopen this case in its workspace." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("record_operational_follow_up", {
    p_organization_id: organizationId, p_kind: data.kind, p_resource_id: data.resourceId,
    p_expected_revision: data.expectedRevision, p_operation_id: data.operationId,
    p_assignee_membership_id: data.assignee || null, p_due_on: data.dueOn || null, p_waiting_reason: data.waiting || null,
  });
  if (error) return { status: "error", message: errors[error.message] ?? "The follow-up could not be saved. Check your access and try again." };
  if (data.kind === "conversation") revalidatePath("/app/messages/" + data.resourceId);
  if (data.kind === "work_order" && data.requestId) revalidatePath("/app/maintenance/" + data.requestId);
  if (data.kind === "inquiry" || data.kind === "tour") revalidatePath("/app/rentals", "layout");
  revalidatePath("/app/follow-ups");
  return { status: "success", message: "Follow-up saved." };
}
