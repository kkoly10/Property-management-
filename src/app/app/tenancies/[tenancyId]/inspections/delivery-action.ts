"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/lib/actions/state";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";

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

export async function attachInspectionEvidence(_state: ActionState, form: FormData): Promise<ActionState> {
  const input = delivery.omit({ relationshipId: true }).extend({ versionId: z.uuid() }).safeParse(Object.fromEntries(form));
  if (!input.success) return { status: "error", message: "Select a scanned evidence version." };
  const { organizationId, tenancyId, inspectionId, versionId } = input.data;
  if (await getActiveOrganizationId() !== organizationId) return { status: "error", message: "The workspace changed. Reopen the inspection in its workspace." };
  const client = await createClient();
  const { error } = await client.rpc("attach_condition_inspection_evidence", {
    p_organization_id: organizationId, p_tenancy_id: tenancyId, p_inspection_id: inspectionId, p_version_id: versionId,
  });
  if (error) return { status: "error", message: error.message === "INSPECTION_FINALIZED"
    ? "This report is finalized. Its evidence is locked." : "The evidence could not be attached. Check the file and inspection scope." };
  revalidatePath(`/app/tenancies/${tenancyId}/inspections`);
  return { status: "success", message: "Evidence attached." };
}

export async function createInspectionRepair(_state: ActionState, form: FormData): Promise<ActionState> {
  const input = delivery.omit({ relationshipId: true }).extend({
    itemIndex: z.string().regex(/^\d{1,2}$/).transform(Number),
    title: z.string().trim().min(3).max(160),
    description: z.string().trim().min(10).max(4000),
  }).safeParse(Object.fromEntries(form));
  if (!input.success) return { status: "error", message: "Select a finding and enter a title and repair description." };
  const { organizationId, tenancyId, inspectionId, itemIndex, title, description } = input.data;
  if (await getActiveOrganizationId() !== organizationId) {
    return { status: "error", message: "The workspace changed. Reopen the inspection in its workspace." };
  }
  const client = await createClient();
  const { error } = await client.rpc("create_condition_inspection_repair", {
    p_organization_id: organizationId, p_tenancy_id: tenancyId, p_inspection_id: inspectionId,
    p_item_index: itemIndex, p_title: title, p_description: description,
  });
  if (error) return { status: "error", message: error.message === "INSPECTION_REPAIR_ALREADY_CREATED"
    ? "This finding already has a maintenance request. Reload to open it." : "The request could not be created. Check the finding and your access." };
  revalidatePath(`/app/tenancies/${tenancyId}/inspections`);
  revalidatePath("/app/maintenance");
  return { status: "success", message: "Maintenance request created." };
}
