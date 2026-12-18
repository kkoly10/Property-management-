import { z } from "zod";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a valid ISO date.");

export const generateRecurringChargesSchema = z.object({
  runDate: isoDate,
  scheduleIds: z.array(z.uuid()).max(500).optional(),
  workerRunId: z.string().trim().min(8).max(200),
});

const manualPaymentAllocationSchema = z.object({
  chargeId: z.uuid(),
  amountMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

export const paymentReviewActorHeader = "x-crecy-expected-actor-id";

export const recordManualPaymentSchema = z.object({
  organizationId: z.uuid(),
  tenancyId: z.uuid(),
  source: z.enum(["cash", "external_bank_transfer", "check", "other_manual"]),
  amountMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  currencyCode: z.enum(["USD", "CAD", "MXN"]),
  receivedAt: z.iso.datetime({ offset: true }),
  reason: z.string().trim().min(3).max(1000),
  evidenceDocumentId: z.uuid().optional(),
  externalReference: z.string().trim().max(160).optional(),
  // Empty or short of the amount is allowed: the rest is held as the renter's credit until applied.
  allocations: z.array(manualPaymentAllocationSchema).max(100),
}).superRefine((payment, context) => {
  if (new Set(payment.allocations.map(({ chargeId }) => chargeId)).size !== payment.allocations.length) {
    context.addIssue({ code: "custom", path: ["allocations"], message: "Allocate to each charge only once." });
  }
  if (payment.allocations.reduce((total, allocation) => total + allocation.amountMinor, 0) > payment.amountMinor) {
    context.addIssue({ code: "custom", path: ["allocations"], message: "The amounts applied to charges can't add up to more than the payment." });
  }
});

const replacementAllocationSchema = z.object({
  chargeId: z.uuid(),
  amountMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

const unappliedRentCashContext = {
  organizationId: z.uuid(),
  expectedVersion: z.number().int().positive(),
  reason: z.string().trim().min(3).max(1000),
  operationKey: z.uuid(),
};

export const transitionUnappliedRentCashSchema = z.discriminatedUnion("action", [
  z.object({
    ...unappliedRentCashContext,
    action: z.literal("apply"),
    allocations: z.array(replacementAllocationSchema).min(1).max(100),
  }).strict(),
  z.object({
    ...unappliedRentCashContext,
    action: z.literal("reverse"),
    applicationJournalId: z.uuid(),
  }).strict(),
]);

export const cashApplicationActorHeader = "x-crecy-expected-actor-id";
export const cashApplicationReceiptSchema = z.object({
  paymentId: z.uuid(), action: z.enum(["apply", "reverse"]), journalTransactionId: z.uuid(),
  amountMinor: z.int().positive(), unappliedMinor: z.int().nonnegative(), version: z.int().positive(),
});
export const cashApplicationRejectionSchema = z.object({ code: z.literal("CASH_APPLICATION_REJECTED"), error: z.string().min(1) });

export const correctPaymentSchema = z.object({
  organizationId: z.uuid().optional(),
  expectedActorId: z.uuid().optional(),
  correctionType: z.enum(["return", "reversal", "allocation_correction", "metadata_correction"]),
  reason: z.string().trim().min(3).max(1000),
  expectedStatus: z.string().trim().min(1).max(40),
  expectedVersion: z.number().int().positive(),
  replacementAllocations: z.array(replacementAllocationSchema).min(1).max(100).optional(),
  metadataCorrection: z.object({
    manualReason: z.string().trim().min(3).max(1000).optional(),
    externalReference: z.string().trim().max(160).optional(),
  }).strict().optional(),
}).superRefine((correction, context) => {
  if (Boolean(correction.organizationId) !== Boolean(correction.expectedActorId)) {
    context.addIssue({ code: "custom", path: ["organizationId"], message: "Reopen the payment in its workspace before continuing." });
  }
  if (correction.correctionType === "allocation_correction") {
    if (!correction.replacementAllocations?.length) context.addIssue({ code: "custom", path: ["replacementAllocations"], message: "Add at least one replacement allocation." });
    if (correction.replacementAllocations && new Set(correction.replacementAllocations.map(({ chargeId }) => chargeId)).size !== correction.replacementAllocations.length) {
      context.addIssue({ code: "custom", path: ["replacementAllocations"], message: "Allocate to each charge only once." });
    }
  } else if (correction.replacementAllocations) {
    context.addIssue({ code: "custom", path: ["replacementAllocations"], message: "Replacement allocations are only valid for an allocation correction." });
  }
  if (correction.correctionType === "metadata_correction") {
    if (!correction.metadataCorrection || (!correction.metadataCorrection.manualReason && correction.metadataCorrection.externalReference === undefined)) {
      context.addIssue({ code: "custom", path: ["metadataCorrection"], message: "Enter the corrected reason or external reference." });
    }
  } else if (correction.metadataCorrection) {
    context.addIssue({ code: "custom", path: ["metadataCorrection"], message: "Metadata values are only valid for a metadata correction." });
  }
});

const residentPaymentAllocationSchema = z.object({
  chargeId: z.uuid(),
  amountMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
}).strict();

export const createResidentPaymentSessionSchema = z.object({
  tenancyId: z.uuid(),
  amountMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  currencyCode: z.enum(["USD", "CAD", "MXN"]),
  allocationPreference: z.array(residentPaymentAllocationSchema).min(1).max(100),
  methodPreference: z.enum(["bank", "card"]).optional(),
  returnUrl: z.url({ protocol: /^https?$/ }).max(2048),
}).strict().superRefine((payment, context) => {
  const chargeIds = payment.allocationPreference.map((allocation) => allocation.chargeId);
  if (new Set(chargeIds).size !== chargeIds.length) {
    context.addIssue({ code: "custom", path: ["allocationPreference"], message: "Allocate to each charge only once." });
  }
  const allocatedMinor = payment.allocationPreference.reduce((total, allocation) => total + allocation.amountMinor, 0);
  if (!Number.isSafeInteger(allocatedMinor) || allocatedMinor !== payment.amountMinor) {
    context.addIssue({ code: "custom", path: ["allocationPreference"], message: "Allocations must equal the payment amount." });
  }
});

export const refundPaymentSchema = z.object({
  organizationId: z.uuid().optional(),
  expectedActorId: z.uuid().optional(),
  amountMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  reason: z.string().trim().min(3).max(1000),
  expectedStatus: z.string().trim().min(1).max(40),
  expectedVersion: z.number().int().positive(),
  idempotencyKey: z.string().trim().min(8).max(200),
}).strict().refine((refund) => Boolean(refund.organizationId) === Boolean(refund.expectedActorId), {
  path: ["organizationId"], message: "Reopen the payment in its workspace before continuing.",
});

export const providerRefundReceiptSchema = z.object({
  paymentId: z.uuid(),
  refundId: z.uuid(),
  refundStatus: z.enum(["requested", "pending", "succeeded", "failed", "canceled"]),
  paymentStatus: z.string().min(1),
  correctiveJournalTransactionId: z.uuid().nullable(),
  failureCode: z.string().nullish(),
}).passthrough().refine((refund) => Boolean(refund.correctiveJournalTransactionId) === (refund.refundStatus === "succeeded"));

export const providerRefundFailureSchema = z.object({
  code: z.string(), error: z.string().min(1), paymentId: z.uuid(), refundId: z.uuid(), refundStatus: z.enum(["failed", "canceled"]),
});

export const providerRefundReconciliationSchema = z.object({
  code: z.literal("REFUND_RECONCILIATION_REQUIRED"), paymentId: z.uuid(), refundId: z.uuid(), error: z.string().min(1),
});

const reconciliationResolutionSchema = z.enum(["resolved", "waived", "escalated"]);

export const resolveReconciliationExceptionSchema = z.object({
  organizationId: z.uuid(),
  resolution: reconciliationResolutionSchema,
  evidence: z.string().trim().min(8).max(1000).optional(),
}).strict().superRefine((resolution, context) => {
  if (resolution.resolution !== "escalated" && !resolution.evidence) {
    context.addIssue({ code: "custom", path: ["evidence"], message: "Record an evidence note when resolving or waiving an exception." });
  }
});

export const reconciliationResolutionActorHeader = "x-crecy-expected-actor-id";
export const reconciliationResolutionRejectionSchema = z.object({
  code: z.literal("RECONCILIATION_RESOLUTION_REJECTED"),
  error: z.string().min(1),
});
export const reconciliationResolutionReceiptSchema = z.object({
  reconciliationExceptionId: z.uuid(),
  settlementBatchId: z.uuid(),
  status: reconciliationResolutionSchema,
  resolution: reconciliationResolutionSchema,
  resolvedAt: z.iso.datetime({ offset: true }).nullable(),
  batchCleared: z.boolean(),
});

export const writeOffReceivableSchema = z.object({
  organizationId: z.uuid(),
  tenancyId: z.uuid(),
  chargeIds: z.array(z.uuid()).min(1).max(100).refine((ids) => new Set(ids).size === ids.length, "List each charge only once."),
  reason: z.string().trim().min(3).max(1000),
}).strict();

const writeOffReceiptSchema = z.object({
  receivableAccountId: z.uuid(), tenancyId: z.uuid(), journalTransactionId: z.uuid(),
  writtenOffMinor: z.int().positive(), currencyCode: z.enum(["USD", "CAD", "MXN"]),
  chargeCount: z.int().min(1).max(100), chargeIds: z.array(z.uuid()).min(1).max(100),
});

export function matchingWriteOffReceipt(value: unknown, tenancyId: string, chargeIds: string[]) {
  const receipt = writeOffReceiptSchema.safeParse(value);
  const expected = [...new Set(chargeIds.map((id) => id.toLowerCase()))].sort();
  if (!receipt.success || receipt.data.tenancyId.toLowerCase() !== tenancyId.toLowerCase()
    || receipt.data.chargeCount !== expected.length || receipt.data.chargeIds.length !== expected.length) return null;
  return receipt.data.chargeIds.map((id) => id.toLowerCase()).sort().every((id, index) => id === expected[index]) ? receipt.data : null;
}

export type GenerateRecurringChargesInput = z.infer<typeof generateRecurringChargesSchema>;
export type RecordManualPaymentInput = z.infer<typeof recordManualPaymentSchema>;
export type CorrectPaymentInput = z.infer<typeof correctPaymentSchema>;
export type CreateResidentPaymentSessionInput = z.infer<typeof createResidentPaymentSessionSchema>;
export type RefundPaymentInput = z.infer<typeof refundPaymentSchema>;
export type ResolveReconciliationExceptionInput = z.infer<typeof resolveReconciliationExceptionSchema>;
export type WriteOffReceivableInput = z.infer<typeof writeOffReceivableSchema>;
