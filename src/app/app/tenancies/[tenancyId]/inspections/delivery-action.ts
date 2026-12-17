"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/lib/actions/state";
import { getActiveOrganizationId, getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { depositNoticeId, depositNoticeSubmission, inspectionEvidence, inspectionEvidenceAttachment,
  inspectionRepairLinks, inspectionRepairRequestId, inspectionRepairSubmission,
  type DepositNoticeReceipt, type InspectionEvidenceAttachment, type InspectionRepairReceipt } from "@/lib/tenancies/condition-inspection";

const delivery = z.object({ organizationId: z.uuid(), tenancyId: z.uuid(), inspectionId: z.uuid(), relationshipId: z.uuid() });

export async function deliverInspection(_state: ActionState, form: FormData): Promise<ActionState> {
  const input = delivery.safeParse(Object.fromEntries(form));
  if (!input.success) return { status: "error", message: "Select an eligible resident." };
  const { organizationId, tenancyId, inspectionId, relationshipId } = input.data;
  if (await getActiveOrganizationId() !== organizationId) return { status: "error", message: "The workspace changed. Reopen the inspection in its workspace." };
  const client = await createClient();
  const { error } = await client.rpc("deliver_condition_inspection", {
    p_organization_id: organizationId, p_tenancy_id: tenancyId,
    p_inspection_id: inspectionId, p_relationship_id: relationshipId,
  });
  if (error) return { status: "error", message: "The report could not be shared. Verify the recipient still has access." };
  revalidatePath(`/app/tenancies/${tenancyId}/inspections`);
  revalidatePath("/home/inspections");
  return { status: "success", message: "Report shared in the resident portal." };
}

export type InspectionEvidenceResult =
  | { status: "success"; receipt: InspectionEvidenceAttachment }
  | { status: "error"; message: string }
  | { status: "uncertain" };

export async function attachInspectionEvidence(form: FormData): Promise<InspectionEvidenceResult> {
  const input = inspectionEvidenceAttachment.safeParse(Object.fromEntries(form));
  if (!input.success) return { status: "error", message: "Select a scanned evidence version." };
  const { organizationId, tenancyId, inspectionId, versionId, expectedActorId } = input.data;
  try {
    const context = await getOrganizationContext();
    if (context.state === "error") return { status: "uncertain" };
    if (context.state !== "active" || context.active.organizationId !== organizationId) {
      return { status: "error", message: "The workspace changed. Reopen the inspection in its workspace." };
    }
    const client = await createClient();
    const { data: auth, error: authError } = await client.auth.getUser();
    if (authError?.name === "AuthRetryableFetchError") return { status: "uncertain" };
    if (authError || auth.user?.id !== expectedActorId) {
      return { status: "error", message: "Sign in as the original operator to finish attaching this evidence." };
    }

    const scope = { p_organization_id: organizationId, p_tenancy_id: tenancyId, p_inspection_id: inspectionId };
    const { error } = await client.rpc("attach_condition_inspection_evidence", { ...scope, p_version_id: versionId });
    if (error?.message === "INSPECTION_FINALIZED") {
      return { status: "error", message: "This report is finalized. Its evidence is locked." };
    }
    if (error?.message === "INSPECTION_EVIDENCE_LIMIT") {
      return { status: "error", message: "This draft already has 12 linked evidence versions." };
    }
    if (error?.code === "42501" || error?.code === "P0002") {
      return { status: "error", message: "The evidence could not be attached. Check the file and inspection scope." };
    }
    if (error) return { status: "uncertain" };

    const linked = await client.rpc("get_condition_inspection_evidence", scope);
    const readback = inspectionEvidence.safeParse(linked.data);
    if (linked.error || !readback.success || !readback.data.attached.some((file) => file.versionId === versionId)) {
      return { status: "uncertain" };
    }
    revalidatePath(`/app/tenancies/${tenancyId}/inspections`);
    return { status: "success", receipt: input.data };
  } catch {
    return { status: "uncertain" };
  }
}

export type InspectionRepairResult = { status: "success"; receipt: InspectionRepairReceipt }
  | { status: "error"; message: string } | { status: "uncertain" };

export async function createInspectionRepair(form: FormData): Promise<InspectionRepairResult> {
  const input = inspectionRepairSubmission.safeParse(Object.fromEntries(form));
  if (!input.success) return { status: "error", message: "Select a finding and enter a title and repair description." };
  const { organizationId, tenancyId, inspectionId, itemIndex, title, description, expectedActorId } = input.data;
  try {
    const context = await getOrganizationContext();
    if (context.state === "error") return { status: "uncertain" };
    if (context.state !== "active" || context.active.organizationId !== organizationId) {
      return { status: "error", message: "The workspace changed. Reopen the inspection in its workspace." };
    }
    const client = await createClient();
    const { data: auth, error: authError } = await client.auth.getUser();
    if (authError?.name === "AuthRetryableFetchError") return { status: "uncertain" };
    if (authError || auth.user?.id !== expectedActorId) {
      return { status: "error", message: "Sign in as the original operator to create this repair request." };
    }
    const scope = { p_organization_id: organizationId, p_tenancy_id: tenancyId, p_inspection_id: inspectionId };
    const { data, error } = await client.rpc("create_condition_inspection_repair", {
      ...scope, p_item_index: itemIndex, p_title: title, p_description: description,
    });
    if (error?.code === "23505" && error.message === "INSPECTION_REPAIR_ALREADY_CREATED") {
      return { status: "error", message: "This finding already has a maintenance request. Reload to open it." };
    }
    if (error?.code === "42501" || error?.code === "P0002" || error?.code === "22023"
      || (error?.code === "23514" && error.message === "INSPECTION_UNIT_UNAVAILABLE")) {
      return { status: "error", message: "The request could not be created. Check the finding and your access." };
    }
    const requestId = inspectionRepairRequestId.safeParse(data);
    if (error || !requestId.success) return { status: "uncertain" };
    const linked = await client.rpc("list_condition_inspection_repairs", scope);
    const links = inspectionRepairLinks.safeParse(linked.data);
    if (linked.error || !links.success || !links.data.some((repair) => repair.itemIndex === itemIndex && repair.requestId === requestId.data)) {
      return { status: "uncertain" };
    }
    revalidatePath(`/app/tenancies/${tenancyId}/inspections`);
    revalidatePath("/app/maintenance");
    return { status: "success", receipt: { ...input.data, requestId: requestId.data } };
  } catch {
    return { status: "uncertain" };
  }
}

export type DepositNoticeShareResult = { status: "success"; receipt: DepositNoticeReceipt }
  | { status: "error"; message: string } | { status: "uncertain" };

export async function shareInspectionDepositNotice(form: FormData): Promise<DepositNoticeShareResult> {
  const input = depositNoticeSubmission.safeParse(Object.fromEntries(form));
  if (!input.success) return { status: "error", message: "Select a recipient and deposit entry, then enter an explanation." };
  const { organizationId, tenancyId, inspectionId, deliveryId, entryId, explanation, expectedActorId } = input.data;
  try {
    const context = await getOrganizationContext();
    if (context.state === "error") return { status: "uncertain" };
    if (context.state !== "active" || context.active.organizationId !== organizationId) {
      return { status: "error", message: "The workspace changed. Reopen the inspection in its workspace." };
    }
    const client = await createClient();
    const { data: auth, error: authError } = await client.auth.getUser();
    if (authError?.name === "AuthRetryableFetchError") return { status: "uncertain" };
    if (authError || auth.user?.id !== expectedActorId) {
      return { status: "error", message: "Sign in as the original operator to share this deposit notice." };
    }
    const { data, error } = await client.rpc("share_inspection_deposit_notice", {
      p_organization_id: organizationId, p_tenancy_id: tenancyId, p_inspection_id: inspectionId,
      p_delivery_id: deliveryId, p_entry_id: entryId, p_explanation: explanation,
    });
    if (error?.code === "23505" && error.message === "DEPOSIT_NOTICE_ALREADY_SHARED") {
      return { status: "error", message: "A notice for this entry and resident has already been shared. Record a deposit correction if the underlying entry is wrong." };
    }
    if (error?.code === "42501" || error?.code === "P0002" || error?.code === "22023") {
      return { status: "error", message: "The notice could not be shared. Check the resident, deposit entry, and inspection evidence." };
    }
    const noticeId = depositNoticeId.safeParse(data);
    if (error || !noticeId.success) return { status: "uncertain" };
    revalidatePath(`/app/tenancies/${tenancyId}/inspections`);
    revalidatePath("/home/inspections");
    return { status: "success", receipt: { ...input.data, noticeId: noticeId.data } };
  } catch {
    return { status: "uncertain" };
  }
}
