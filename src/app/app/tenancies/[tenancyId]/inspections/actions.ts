"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { inspectionWrite, readInspectionSaveReceipt } from "@/lib/tenancies/condition-inspection";

const write = inspectionWrite.extend({ expectedActorId: z.uuid() });
const rejectedCodes = new Set(["22023", "23505", "23514", "28000", "40001", "42501", "P0002"]);
const errorMessages: Record<string, string> = {
  INSPECTION_INPUT_INVALID: "Check the observed date, checklist and notes.",
  INSPECTION_FINALIZED: "This inspection is already finalized. Reload to see the saved record.",
  INSPECTION_VERSION_CONFLICT: "This inspection was edited elsewhere. Reload before saving.",
  INSPECTION_OPERATION_CONFLICT: "This save was already used. Reload before submitting changes.",
  INSPECTION_DRAFT_REQUIRED: "Save the draft before finalizing.",
};

export type InspectionSaveResult = { status: "success"; receipt: NonNullable<ReturnType<typeof readInspectionSaveReceipt>> }
  | { status: "error"; message: string }
  | { status: "uncertain" };

export async function saveInspectionAction(form: FormData): Promise<InspectionSaveResult> {
  const conditions = form.getAll("itemCondition");
  const itemNotes = form.getAll("itemNotes");
  const parsed = write.safeParse({
    organizationId: form.get("organizationId"),
    expectedActorId: form.get("expectedActorId"),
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
  const { data: auth, error: authError } = await client.auth.getUser();
  if (authError || auth.user?.id !== input.expectedActorId) {
    return { status: "error", message: "The signed-in account changed. Reopen the inspection with the intended account." };
  }
  const finalize = input.command === "finalize";
  try {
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
      p_finalize: finalize,
    });
    if (error) return rejectedCodes.has(error.code)
      ? { status: "error", message: errorMessages[error.message] ?? "The inspection could not be saved. Check access and retry." }
      : { status: "uncertain" };
    const receipt = readInspectionSaveReceipt(data, { id: input.id, expectedVersion: input.expectedVersion, finalize });
    if (!receipt) return { status: "uncertain" };
    revalidatePath(`/app/tenancies/${input.tenancyId}/inspections`);
    return { status: "success", receipt };
  } catch {
    return { status: "uncertain" };
  }
}
