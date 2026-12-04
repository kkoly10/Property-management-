"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/lib/actions/state";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";

const scope = z.object({ organizationId: z.uuid(), workOrderId: z.uuid(), requestId: z.uuid(), operationId: z.uuid() });
const settlement = z.discriminatedUnion("action", [
  scope.extend({ action: z.literal("record"), settledOn: z.iso.date(), method: z.enum(["check", "bank_transfer", "cash"]),
    reference: z.string().trim().min(3).max(120) }),
  scope.extend({ action: z.literal("reverse"), settlementId: z.uuid(), reason: z.string().trim().min(8).max(300) }),
]);

export async function updateVendorSettlement(_state: ActionState, form: FormData): Promise<ActionState> {
  const input = settlement.safeParse(Object.fromEntries(form));
  if (!input.success) return { status: "error", message: "Check the settlement details." };
  const data = input.data;
  if (await getActiveOrganizationId() !== data.organizationId) {
    return { status: "error", message: "The workspace changed. Reopen the work order in its workspace." };
  }
  const client = await createClient();
  const reversal = data.action === "reverse";
  const { error } = await client.rpc("record_work_order_vendor_settlement", {
    p_organization_id: data.organizationId, p_work_order_id: data.workOrderId, p_operation_id: data.operationId,
    p_settled_on: reversal ? null : data.settledOn, p_method: reversal ? null : data.method,
    p_reference: reversal ? null : data.reference, p_reverse_id: reversal ? data.settlementId : null,
    p_reversal_reason: reversal ? data.reason : null,
  });
  if (error) return { status: "error", message: error.message === "MFA_REQUIRED"
    ? "Verify with MFA before updating the settlement."
    : "The settlement could not be saved. Review the posted cost, payment reference and access, then try again." };
  revalidatePath(`/app/maintenance/${data.requestId}`);
  return { status: "success", message: reversal ? "Settlement correction recorded." : "External vendor settlement recorded." };
}
