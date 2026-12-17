"use server";

import { revalidatePath } from "next/cache";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { inspectionAppointmentCommand, readInspectionAppointmentReceipt } from "@/lib/tenancies/inspection-appointments";

const rejectedCodes = new Set(["22023", "23505", "23514", "28000", "40001", "42501", "P0002"]);

const errors: Record<string, string> = {
  INSPECTION_APPOINTMENT_LOCAL_TIME_INVALID: "This time is skipped or repeated in the property's time zone. Choose another time.",
  INSPECTION_APPOINTMENT_TIME_ZONE_INVALID: "Update the property's time zone before scheduling.",
  INSPECTION_APPOINTMENT_START_PAST: "Choose a future time in the property's time zone.",
  INSPECTION_APPOINTMENT_VERSION_CONFLICT: "The appointment changed. Reload before saving.",
  INSPECTION_APPOINTMENT_WORKSPACE_UNAVAILABLE: "This workspace has paused inspection scheduling.",
  INSPECTION_APPOINTMENT_WORKSPACE_CLOSED: "Appointment history is read-only in a closed workspace.",
  INSPECTION_APPOINTMENT_EPISODE_UNAVAILABLE: "This appointment is unavailable for the tenancy or date you selected.",
  INSPECTION_APPOINTMENT_ASSIGNEE_UNAVAILABLE: "Choose staff with lease management access for this property.",
  INSPECTION_APPOINTMENT_ALREADY_PLANNED: "This tenancy already has an appointment for that inspection purpose.",
  INSPECTION_APPOINTMENT_TERMINAL: "This appointment has already been closed. Reload to see it.",
  INSPECTION_APPOINTMENT_REPORT_UNAVAILABLE: "Choose a finalized report for the same tenancy and inspection purpose.",
  INSPECTION_APPOINTMENT_REPORT_ALREADY_LINKED: "That report already has a linked appointment.",
  IDEMPOTENCY_CONFLICT: "This form was already submitted. Reload before making changes.",
};

export type InspectionAppointmentResult =
  | { status: "success"; receipt: NonNullable<ReturnType<typeof readInspectionAppointmentReceipt>> }
  | { status: "error"; message: string }
  | { status: "uncertain" };

export async function recordInspectionAppointmentAction(form: FormData): Promise<InspectionAppointmentResult> {
  const parsed = inspectionAppointmentCommand.safeParse({
    organizationId: form.get("organizationId"), expectedActorId: form.get("expectedActorId"),
    tenancyId: form.get("tenancyId"), id: form.get("id"),
    operationId: form.get("operationId"), expectedVersion: form.get("expectedVersion"), command: form.get("command"),
    purpose: form.get("purpose"), scheduledLocal: form.get("scheduledLocal"),
    assigneeMembershipId: form.get("assigneeMembershipId") || null, reason: form.get("reason"),
    inspectionId: form.get("inspectionId"),
  });
  if (!parsed.success) return { status: "error", message: "Check the appointment details and try again." };
  const input = parsed.data;
  try {
    const context = await getOrganizationContext();
    if (context.state === "error") return { status: "uncertain" };
    if (context.state !== "active" || context.active.organizationId !== input.organizationId) {
      return { status: "error", message: "The workspace changed. Open the tenancy in its own workspace." };
    }
    const client = await createClient();
    const { data: auth, error: authError } = await client.auth.getUser();
    if (authError?.name === "AuthRetryableFetchError") return { status: "uncertain" };
    if (authError || auth.user?.id !== input.expectedActorId) {
      return { status: "error", message: "Sign in as the original operator to save this appointment." };
    }

    const scheduling = input.command === "schedule" || input.command === "change";
    const { data, error } = await client.rpc("record_tenancy_inspection_appointment", {
      p_organization_id: input.organizationId, p_tenancy_id: input.tenancyId,
      p_appointment_id: input.id, p_expected_version: input.expectedVersion, p_operation_id: input.operationId,
      p_action: input.command, p_purpose: input.command === "schedule" ? input.purpose : null,
      p_scheduled_local: scheduling ? input.scheduledLocal : null,
      p_assignee_membership_id: scheduling ? input.assigneeMembershipId : null,
      p_reason: input.command === "cancel" ? input.reason : null,
      p_inspection_id: input.command === "link_report" ? input.inspectionId : null,
    });
    if (error) return rejectedCodes.has(error.code)
      ? { status: "error", message: errors[error.message] ?? "The appointment could not be saved. Check your access and try again." }
      : { status: "uncertain" };
    const receipt = readInspectionAppointmentReceipt(data, input);
    if (!receipt) return { status: "uncertain" };
    revalidatePath(`/app/tenancies/${input.tenancyId}/inspections`);
    return { status: "success", receipt };
  } catch {
    return { status: "uncertain" };
  }
}
