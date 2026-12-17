"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getActiveOrganizationId, getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { readMoveInAppointmentReceipt, readMoveInHandoverReceipt, readReservationReleaseReceipt } from "@/lib/tenancies/move-in-state";
import { mixedHomeInventoryCode, mixedHomeInventoryCopy } from "@/lib/tenancies/rental-inventory";

const request = z.object({
  organizationId: z.uuid(),
  tenancyId: z.uuid(),
  operationId: z.uuid(),
  expectedVersion: z.string().regex(/^\d{1,9}$/).transform(Number),
  eventOn: z.iso.date(),
  action: z.enum(["plan", "no_show"]),
});

const handoverRequest = request.extend({
  expectedActorId: z.uuid(),
  action: z.literal("handover"),
  keys: z.string().regex(/^(?:[0-9]{1,2}|100)$/).transform(Number),
  condition: z.string().trim().min(1).max(240),
  keepDates: z.literal("on"),
});

const errorMessages: Record<string, string> = {
  [mixedHomeInventoryCode]: mixedHomeInventoryCopy["en-US"],
  MOVE_IN_VERSION_CONFLICT: "The move-in record changed. Reload this page before trying again.",
  IDEMPOTENCY_CONFLICT: "This form has already been used. Reload the move-in record before trying again.",
  MOVE_IN_INVALID_DATE: "Choose a date within the recorded lease. Actual events must be today or earlier.",
  MOVE_IN_NO_APPOINTMENT: "A no-show must match the date of the planned appointment.",
  MOVE_IN_ACTION_UNAVAILABLE: "This action is unavailable for the current tenancy status. Reload to check the latest record.",
  MOVE_IN_POSSESSION_UNAVAILABLE: "Another household still has possession or returned it on this date.",
};

const moveInRejectionCodes = new Set(["22023", "23505", "23514", "28000", "40001", "42501", "P0002"]);
const appointmentRequest = request.extend({ expectedActorId: z.uuid() });

export type MoveInAppointmentResult = { status: "success"; receipt: NonNullable<ReturnType<typeof readMoveInAppointmentReceipt>> }
  | { status: "error"; message: string }
  | { status: "uncertain" };

export async function recordMoveInAction(form: FormData): Promise<MoveInAppointmentResult> {
  const parsed = appointmentRequest.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { status: "error", message: "Check the date and reopen the move-in record if necessary." };
  const input = parsed.data;
  try {
    const context = await getOrganizationContext();
    if (context.state === "error") return { status: "uncertain" };
    if (context.state !== "active" || context.active.organizationId !== input.organizationId) {
      return { status: "error", message: "The workspace changed. Reopen the tenancy in its own workspace." };
    }
    const supabase = await createClient();
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError?.name === "AuthRetryableFetchError") return { status: "uncertain" };
    if (authError || auth.user?.id !== input.expectedActorId) {
      return { status: "error", message: "The signed-in account could not be verified. Reopen the move-in record with the intended account." };
    }
    const { data, error } = await supabase.rpc("record_tenancy_move_in", {
      p_organization_id: input.organizationId, p_tenancy_id: input.tenancyId, p_expected_version: input.expectedVersion,
      p_operation_id: input.operationId, p_action: input.action, p_event_on: input.eventOn,
      p_keys_transferred: null, p_condition_reference: null, p_keep_financial_dates: false,
    });
    if (error) return moveInRejectionCodes.has(error.code)
      ? { status: "error", message: errorMessages[error.message] ?? "The move-in action could not be saved. Check access and try again." }
      : { status: "uncertain" };
    const receipt = readMoveInAppointmentReceipt(data, input);
    if (!receipt) return { status: "uncertain" };
    revalidatePath(`/app/tenancies/${input.tenancyId}/move-in`);
    return { status: "success", receipt };
  } catch {
    return { status: "uncertain" };
  }
}

export type MoveInHandoverResult = { status: "success"; receipt: NonNullable<ReturnType<typeof readMoveInHandoverReceipt>> }
  | { status: "error"; message: string }
  | { status: "uncertain" };

export async function confirmMoveInHandoverAction(form: FormData): Promise<MoveInHandoverResult> {
  const parsed = handoverRequest.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { status: "error", message: "Check the handover date, key count and condition reference, and confirm the lease and rent dates." };
  const input = parsed.data;
  const organizationId = await getActiveOrganizationId();
  if (organizationId !== input.organizationId) return { status: "error", message: "The workspace changed. Reopen the tenancy in its own workspace." };
  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || auth.user?.id !== input.expectedActorId) {
    return { status: "error", message: "The signed-in account could not be verified. Reopen the move-in record with the intended account." };
  }
  try {
    const { data, error } = await supabase.rpc("record_tenancy_move_in", {
      p_organization_id: organizationId, p_tenancy_id: input.tenancyId, p_expected_version: input.expectedVersion,
      p_operation_id: input.operationId, p_action: input.action, p_event_on: input.eventOn,
      p_keys_transferred: input.keys, p_condition_reference: input.condition, p_keep_financial_dates: true,
    });
    if (error) return moveInRejectionCodes.has(error.code)
      ? { status: "error", message: errorMessages[error.message] ?? "The handover could not be saved. Check access and try again." }
      : { status: "uncertain" };
    const receipt = readMoveInHandoverReceipt(data, input);
    if (!receipt) return { status: "uncertain" };
    revalidatePath(`/app/tenancies/${input.tenancyId}/move-in`);
    return { status: "success", receipt };
  } catch {
    return { status: "uncertain" };
  }
}

const releaseRequest = request.pick({ organizationId: true, tenancyId: true, operationId: true, expectedVersion: true }).extend({
  expectedActorId: z.uuid(),
  evidenceReference: z.string().trim().min(1).max(240),
  confirmed: z.literal("on"),
});

const releaseErrors: Record<string, string> = {
  MFA_REQUIRED: "Verify with multi-factor authentication before releasing this reservation.",
  MOVE_IN_VERSION_CONFLICT: "The move-in record changed. Reload this page before trying again.",
  RESERVATION_RELEASE_UNAVAILABLE: "This tenancy has started or has a recorded handover. Review its latest status.",
  RESERVATION_RELEASE_ALREADY_RECORDED: "This reservation was already released. Reload to see the recorded decision.",
  RESERVATION_RELEASE_FINANCIAL_REVIEW_REQUIRED: "The reservation requires a financial review. Open the latest move-in record to see the blocking records.",
};

export type ReservationReleaseResult = { status: "success"; receipt: NonNullable<ReturnType<typeof readReservationReleaseReceipt>> }
  | { status: "error"; message: string }
  | { status: "uncertain" };

export async function releaseReservationAction(form: FormData): Promise<ReservationReleaseResult> {
  const parsed = releaseRequest.safeParse({
    organizationId: form.get("organizationId"),
    expectedActorId: form.get("expectedActorId"),
    tenancyId: form.get("tenancyId"),
    operationId: form.get("operationId"),
    expectedVersion: form.get("expectedVersion"),
    evidenceReference: form.get("evidenceReference"),
    confirmed: form.get("confirmed"),
  });
  if (!parsed.success) return { status: "error", message: "Enter the record reference and confirm the cancellation decision." };
  const input = parsed.data;
  try {
    const organizationId = await getActiveOrganizationId();
    if (organizationId !== input.organizationId) return { status: "error", message: "The workspace changed. Reopen the tenancy in its own workspace." };
    const supabase = await createClient();
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError || auth.user?.id !== input.expectedActorId) {
      return { status: "error", message: "The signed-in account could not be verified. Reopen the move-in record with the intended account." };
    }
    const { data, error } = await supabase.rpc("release_unstarted_tenancy_reservation", {
      p_organization_id: organizationId,
      p_tenancy_id: input.tenancyId,
      p_expected_move_in_version: input.expectedVersion,
      p_operation_id: input.operationId,
      p_evidence_reference: input.evidenceReference,
      p_confirmed: true,
    });
    if (error) {
      if (!moveInRejectionCodes.has(error.code)) return { status: "uncertain" };
      const message = error.code === "40001" ? "The reservation changed. Review the latest move-in record before trying again."
        : releaseErrors[error.message] ?? "The reservation release could not be saved. Check access and retry the same form.";
      return { status: "error", message };
    }
    const receipt = readReservationReleaseReceipt(data, input.tenancyId);
    if (!receipt) return { status: "uncertain" };
    revalidatePath(`/app/tenancies/${input.tenancyId}/move-in`);
    revalidatePath(`/app/tenancies/${input.tenancyId}/closeout`);
    return { status: "success", receipt };
  } catch {
    return { status: "uncertain" };
  }
}
