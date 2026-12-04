"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { ActionState } from "@/lib/actions/state";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { inspectionWrite } from "@/lib/tenancies/condition-inspection";

const receipt = z.object({ id: z.uuid(), version: z.number().int().positive(), finalizedAt: z.string().nullable() });
const errorMessages: Record<string, string> = {
  INSPECTION_INPUT_INVALID: "Check the observed date, checklist and notes.",
  INSPECTION_FINALIZED: "This inspection is already finalized. Reload to see the saved record.",
  INSPECTION_VERSION_CONFLICT: "This inspection was edited elsewhere. Reload before saving.",
  INSPECTION_OPERATION_CONFLICT: "This save was already used. Reload before submitting changes.",
  INSPECTION_DRAFT_REQUIRED: "Save the draft before finalizing.",
};

export async function saveInspectionAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const conditions = form.getAll("itemCondition");
  const itemNotes = form.getAll("itemNotes");
  const parsed = inspectionWrite.safeParse({
    organizationId: form.get("organizationId"),
    tenancyId: form.get("tenancyId"),
    id: form.get("id"),
    operationId: form.get("operationId"),
    expectedVersion: form.get("expectedVersion"),
    purpose: form.get("purpose"),
    observedOn: form.get("observedOn"),
    notes: form.get("notes"),
    command: form.get("command") ?? "draft",
    checklist: form.getAll("itemLabel").map((label, index) => ({ label, condition: conditions[index], notes: itemNotes[index] })),
  });
  if (!parsed.success) return { status: "error", message: "Choose a purpose and date, and name each checklist item." };
  const input = parsed.data;
  const organizationId = await getActiveOrganizationId();
  if (organizationId !== input.organizationId) return { status: "error", message: "The workspace changed. Reopen the tenancy in its own workspace." };
  const client = await createClient();
  const { data, error } = await client.rpc("save_tenancy_condition_inspection", {
    p_organization_id: organizationId,
    p_tenancy_id: input.tenancyId,
    p_inspection_id: input.id,
    p_expected_version: input.expectedVersion,
    p_operation_id: input.operationId,
    p_purpose: input.purpose,
    p_observed_on: input.observedOn,
    p_checklist: input.checklist,
    p_notes: input.notes,
    p_finalize: input.command === "finalize",
  });
  if (error) return { status: "error", message: errorMessages[error.message] ?? "The inspection could not be saved. Check access and retry." };
  const saved = receipt.safeParse(data);
  if (!saved.success || saved.data.id !== input.id || saved.data.version !== input.expectedVersion + 1
    || (saved.data.finalizedAt !== null) !== (input.command === "finalize")) {
    return { status: "error", message: "The save could not be confirmed. Retry the same form." };
  }
  const path = `/app/tenancies/${input.tenancyId}/inspections`;
  revalidatePath(path);
  redirect(`${path}?inspection=${input.id}`);
}
