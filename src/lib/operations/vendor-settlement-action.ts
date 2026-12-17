"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getOperatorWorkOrderDetail } from "@/lib/data/maintenance";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";

const scope = z.object({ organizationId: z.uuid(), workOrderId: z.uuid(), requestId: z.uuid(), operationId: z.uuid(), expectedActorId: z.uuid() });
const settlement = z.discriminatedUnion("action", [
  scope.extend({ action: z.literal("record"), settledOn: z.iso.date(), method: z.enum(["check", "bank_transfer", "cash"]),
    reference: z.string().trim().min(3).max(120) }),
  scope.extend({ action: z.literal("reverse"), settlementId: z.uuid(), reason: z.string().trim().min(8).max(300) }),
]);

export type VendorSettlementReceipt = z.infer<typeof scope> & { action: "record" | "reverse"; settlementId: string };
export type VendorSettlementActionResult =
  | { status: "confirmed"; receipt: VendorSettlementReceipt }
  | { status: "rejected"; message: string }
  | { status: "unconfirmed" };

const rejections: Partial<Record<string, string>> = {
  MFA_REQUIRED: "Verify with MFA before updating the settlement.",
  PROPERTY_SCOPE_DENIED: "You do not have finance access for this vendor payable.",
  ORGANIZATION_SCOPE_DENIED: "The workspace changed. Reopen the work order in its workspace.",
  VENDOR_PAYABLE_NOT_FOUND: "The posted vendor payable is unavailable.",
  VENDOR_SETTLEMENT_NOT_FOUND: "The vendor payment receipt is unavailable.",
  ACCOUNTING_BOOK_NOT_OPEN: "The accounting book must be open before updating a vendor settlement.",
  INVALID_VENDOR_SETTLEMENT: "Check the settlement details, date and reference.",
  VENDOR_PAYABLE_ALREADY_SETTLED: "This vendor payable already has a recorded external payment.",
  VENDOR_SETTLEMENT_ALREADY_REVERSED: "This vendor payment has already been corrected.",
  IDEMPOTENCY_CONFLICT: "This attempt no longer matches the original vendor settlement.",
};

export async function updateVendorSettlement(form: FormData): Promise<VendorSettlementActionResult> {
  const input = settlement.safeParse(Object.fromEntries(form));
  if (!input.success) return { status: "rejected", message: "Check the settlement details." };
  const data = input.data;
  try {
    const client = await createClient();
    const { data: auth, error: authError } = await client.auth.getUser();
    if (authError || auth.user?.id !== data.expectedActorId || await getActiveOrganizationId() !== data.organizationId) {
      return { status: "rejected", message: "The signed-in account or workspace changed. Reopen the original work order." };
    }
    const detail = await getOperatorWorkOrderDetail(data.organizationId, data.requestId);
    if (detail.mode === "error") return { status: "unconfirmed" };
    if (detail.mode !== "ready" || detail.item?.maintenanceRequestId !== data.requestId
      || detail.item.organizationId !== data.organizationId || detail.item.workOrder?.workOrderId !== data.workOrderId) {
      return { status: "rejected", message: "Reopen the maintenance request for this vendor payable." };
    }
    const reversal = data.action === "reverse";
    const { data: saved, error } = await client.rpc("record_work_order_vendor_settlement", {
      p_organization_id: data.organizationId, p_work_order_id: data.workOrderId, p_operation_id: data.operationId,
      p_settled_on: reversal ? null : data.settledOn, p_method: reversal ? null : data.method,
      p_reference: reversal ? null : data.reference, p_reverse_id: reversal ? data.settlementId : null,
      p_reversal_reason: reversal ? data.reason : null,
    });
    if (error) {
      const message = Object.hasOwn(rejections, error.message) ? rejections[error.message] : undefined;
      return message ? { status: "rejected", message } : { status: "unconfirmed" };
    }
    const receiptId = z.uuid().safeParse(saved);
    if (!receiptId.success || (reversal && receiptId.data !== data.settlementId)) return { status: "unconfirmed" };
    revalidatePath(`/app/maintenance/${data.requestId}`);
    return { status: "confirmed", receipt: { organizationId: data.organizationId, workOrderId: data.workOrderId,
      requestId: data.requestId, operationId: data.operationId, expectedActorId: data.expectedActorId,
      action: data.action, settlementId: receiptId.data } };
  } catch {
    return { status: "unconfirmed" };
  }
}
