import { z } from "zod";

export const ownerApprovalExpectedActorHeader = "x-crecy-expected-actor";
export const ownerApprovalOperationReceiptHeader = "x-crecy-owner-approval-operation-key";
export const ownerApprovalRejectionHeader = "x-crecy-owner-approval-rejected";

const decision = z.enum(["approved", "rejected"]);
const receipt = z.object({
  approvalRequestId: z.uuid(),
  approvalRequestVersion: z.number().int().positive(),
  approvalRequestStatus: decision,
  decision,
  workOrderId: z.uuid(),
  workOrderStatus: z.string().min(1),
  workOrderApprovalStatus: z.enum(["pending", "approved", "rejected"]),
  workOrderVersion: z.number().int().positive(),
});
export const ownerApprovalRejection = z.object({ error: z.string().min(1) });
export type OwnerApprovalDecisionReceipt = z.infer<typeof receipt>;

export function readOwnerApprovalDecisionReceipt(value: unknown, expected: {
  approvalRequestId: string;
  expectedVersion: number;
  decision: z.infer<typeof decision>;
  workOrderId?: string;
}) {
  const parsed = receipt.safeParse(value);
  if (!parsed.success) return null;
  const result = parsed.data;
  return result.approvalRequestId === expected.approvalRequestId
    && result.approvalRequestVersion === expected.expectedVersion + 1
    && result.decision === expected.decision
    && result.approvalRequestStatus === expected.decision
    && (expected.workOrderId === undefined || result.workOrderId === expected.workOrderId)
    ? result : null;
}
