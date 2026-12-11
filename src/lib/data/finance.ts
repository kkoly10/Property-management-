import "server-only";

import { z } from "zod";
import { paymentRegisterCounts, paymentRegisterInput, paymentRegisterPage, paymentRegisterPageSize, type PaymentRegisterPage, type PaymentRegisterQuery } from "@/lib/data/operator-payment-register";
import { receivablePageSize, receivableRegisterInput, type ReceivableRegisterQuery } from "@/lib/data/operator-receivable-register";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

export type CurrencyCode = "USD" | "CAD" | "MXN";
export type ReceivableSummaryItem = {
  tenancyId: string; propertyName: string; unitCode: string; currencyCode: CurrencyCode;
  tenancyStatus?: string;
  balanceMinor: number; nextDueDate: string | null; nextDueAmountMinor: number | null; nextDueStatus: string | null;
};
type ReceivableCurrencyTotal = { currencyCode: CurrencyCode; outstandingMinor: number; creditMinor: number };
export type OperatorReceivablePage = {
  mode: DataMode; items: ReceivableSummaryItem[]; totals: ReceivableCurrencyTotal[];
  total: number; nextId: string | null; unavailable: boolean; requestId?: string;
};
export type PaymentSummaryItem = {
  paymentId: string; publicReference: string; propertyName: string; unitCode: string; householdName?: string;
  source: string; amountMinor: number; currencyCode: CurrencyCode; status: string; reconciliationStatus?: string;
  receivedAt: string | null; allocatedMinor?: number; unappliedMinor?: number; externalReference?: string | null; receiptDocumentId: string | null;
};
export type SettlementSummaryItem = {
  settlementId: string; publicReference: string; providerStatus: string; reconciliationStatus: string;
  grossMinor: number; feeMinor: number; netMinor: number; currencyCode: CurrencyCode;
  expectedArrivalDate: string | null; receivedAt: string | null; itemCount: number; matchedCount: number;
  canReadResolutionHistory?: boolean;
};
export type ReconciliationExceptionItem = {
  exceptionId: string; organizationId: string; settlementId: string; settlementReference: string; paymentId: string | null;
  paymentReference: string | null; exceptionType: string; status: string; expectedMinor: number | null;
  actualMinor: number | null; currencyCode: CurrencyCode; detail: string; detectedAt: string;
};
type PaymentAllocationConflict = {
  paymentId: string; paymentReference: string; amountMinor: number; currencyCode: CurrencyCode; isBookedCash: boolean;
};
export type ManualPaymentCharge = { chargeId: string; description: string; dueDate: string; amountMinor: number; allocatedMinor: number; remainingMinor: number };
export type ManualPaymentOption = {
  organizationId: string; tenancyId: string; propertyName: string; unitCode: string; householdName: string; currencyCode: CurrencyCode;
  tenancyStatus?: string;
  evidenceThresholdMinor: number; charges: ManualPaymentCharge[]; evidenceDocuments: { documentId: string; title: string }[];
};
export type ResidentPaymentSessionOption = {
  tenancyId: string; organizationId: string; organizationName: string; propertyName: string; unitCode: string; currencyCode: CurrencyCode;
  tenancyStatus?: string;
  connectionStatus: string; availableMethods: ("card" | "bank")[];
  charges: { chargeId: string; description: string; dueDate: string; amountMinor: number; remainingMinor: number }[];
};
export type ResidentPaymentRetryContext = {
  paymentId: string; publicReference: string; tenancyId: string; amountMinor: number; currencyCode: CurrencyCode;
  method: "card" | "bank"; failureCode: string; failedAt: string;
  allocations: { chargeId: string; amountMinor: number }[];
};
export type PaymentAttemptItem = {
  attemptId: string; method: "card" | "bank" | "unknown"; providerStatus: string; failureCode: string | null;
  initiatedAt: string; expiresAt: string | null; confirmedAt: string | null; isCurrent: boolean;
};
const postedReceiptAdjustment = z.object({
  kind: z.enum(["refund", "bank_return", "bank_return_recovery", "manual_payment_return", "manual_payment_reversal"]),
  amountMinor: z.int().positive(),
  currencyCode: z.enum(["USD", "CAD", "MXN"]),
  effectiveOn: z.iso.date(),
});
export type PaymentReceipt = Omit<PaymentSummaryItem, "receivedAt" | "receiptDocumentId"> & {
  receivedAt: string; receiptDocumentId: string;
  documentId: string; organizationName: string; householdName: string; reason: string; generatedAt: string;
  unappliedMinor?: number;
  allocations: { chargeId: string; description: string; dueDate: string; amountMinor: number }[];
  postedAdjustments: z.infer<typeof postedReceiptAdjustment>[];
};
type PaymentReferenceChange = { before: string | null; after: string | null };
export type PaymentDetail = PaymentSummaryItem & {
  organizationId: string; version: number; reason: string | null; journalTransactionId: string | null; canCorrect: boolean;
  canRefund: boolean; refundableMinor: number;
  unappliedMinor?: number;
  unappliedTargets?: { chargeId: string; description: string; availableMinor: number }[];
  reversibleCashApplications?: { journalId: string; amountMinor: number; postedAt: string; reason: string }[];
  allocations: { allocationId: string; chargeId: string; description: string; dueDate: string; amountMinor: number; allocatedAt: string; reversedAt: string | null; reversalReason: string | null }[];
  eligibleCharges: { chargeId: string; description: string; dueDate: string; amountMinor: number; availableMinor: number }[];
  refunds: { refundId: string; amountMinor: number; status: string; reason: string; requestedAt: string; completedAt: string | null;
    correctiveJournalTransactionId: string | null; failureCode: string | null }[];
  disputes: { disputeId: string; kind: string; amountMinor: number; currencyCode: CurrencyCode; reasonCode: string; status: string;
    evidenceDueAt: string | null; openedAt: string; closedAt: string | null; reversalJournalTransactionId: string | null;
    recoveryJournalTransactionId: string | null }[];
  settlements: SettlementSummaryItem[];
  attempts: PaymentAttemptItem[];
  corrections: {
    correctionId: string; correctionType: string; reason: string; paymentStatus: string; version: number;
    correctiveJournalTransactionId: string | null; correctedAt: string; referenceChange?: PaymentReferenceChange;
  }[];
};
type DataMode = "setup" | "ready" | "error";

const isCurrency = (value: unknown): value is CurrencyCode => value === "USD" || value === "CAD" || value === "MXN";
const objects = (value: unknown, key: string) => Array.isArray((value as Record<string, unknown> | null)?.[key]) ? (value as Record<string, unknown[]>)[key] : [];

function normalizeReceivables(data: unknown): ReceivableSummaryItem[] {
  return objects(data, "items").flatMap((raw) => {
    const item = raw as Record<string, unknown>;
    if (!isCurrency(item.currencyCode)) return [];
    return [{ tenancyId: String(item.tenancyId), propertyName: String(item.propertyName), unitCode: String(item.unitCode), currencyCode: item.currencyCode,
      tenancyStatus: typeof item.tenancyStatus === "string" ? item.tenancyStatus : undefined,
      balanceMinor: Number(item.balanceMinor), nextDueDate: item.nextDueDate ? String(item.nextDueDate) : null,
      nextDueAmountMinor: item.nextDueAmountMinor == null ? null : Number(item.nextDueAmountMinor), nextDueStatus: item.nextDueStatus ? String(item.nextDueStatus) : null }];
  });
}

function normalizePayments(data: unknown): PaymentSummaryItem[] {
  return objects(data, "items").flatMap((raw) => {
    const item = raw as Record<string, unknown>;
    if (!isCurrency(item.currencyCode)) return [];
    return [{ paymentId: String(item.paymentId), publicReference: String(item.publicReference), propertyName: String(item.propertyName), unitCode: String(item.unitCode),
      householdName: item.householdName ? String(item.householdName) : undefined, source: String(item.source), amountMinor: Number(item.amountMinor), currencyCode: item.currencyCode,
      status: String(item.status), reconciliationStatus: item.reconciliationStatus ? String(item.reconciliationStatus) : undefined, receivedAt: item.receivedAt ? String(item.receivedAt) : null,
      allocatedMinor: item.allocatedMinor == null ? undefined : Number(item.allocatedMinor),
      unappliedMinor: item.unappliedMinor == null ? undefined : Number(item.unappliedMinor), externalReference: item.externalReference ? String(item.externalReference) : null,
      receiptDocumentId: item.receiptDocumentId ? String(item.receiptDocumentId) : null }];
  });
}

function normalizeResidentPaymentOptions(data: unknown): ResidentPaymentSessionOption[] {
  return objects(data, "tenancies").flatMap((raw) => {
    const item = raw as Record<string, unknown>;
    if (!isCurrency(item.currencyCode)) return [];
    const methods = Array.isArray(item.availableMethods)
      ? item.availableMethods.filter((method): method is "card" | "bank" => method === "card" || method === "bank")
      : [];
    return [{
      tenancyId: String(item.tenancyId), organizationId: String(item.organizationId), organizationName: String(item.organizationName),
      tenancyStatus: typeof item.tenancyStatus === "string" ? item.tenancyStatus : undefined,
      propertyName: String(item.propertyName), unitCode: String(item.unitCode), currencyCode: item.currencyCode,
      connectionStatus: String(item.connectionStatus), availableMethods: methods,
      charges: objects(item, "charges").map((rawCharge) => { const charge = rawCharge as Record<string, unknown>; return {
        chargeId: String(charge.chargeId), description: String(charge.description), dueDate: String(charge.dueDate),
        amountMinor: Number(charge.amountMinor), remainingMinor: Number(charge.remainingMinor),
      }; }),
    }];
  });
}

function normalizeResidentPaymentRetry(data: unknown): ResidentPaymentRetryContext | null {
  const item = data as Record<string, unknown> | null;
  if (!item || !isCurrency(item.currencyCode) || (item.method !== "card" && item.method !== "bank")) return null;
  return {
    paymentId: String(item.paymentId), publicReference: String(item.publicReference), tenancyId: String(item.tenancyId),
    amountMinor: Number(item.amountMinor), currencyCode: item.currencyCode, method: item.method,
    failureCode: String(item.failureCode), failedAt: String(item.failedAt),
    allocations: objects(item, "allocations").map((raw) => { const value = raw as Record<string, unknown>; return {
      chargeId: String(value.chargeId), amountMinor: Number(value.amountMinor),
    }; }),
  };
}

function normalizeOptions(data: unknown): ManualPaymentOption[] {
  return objects(data, "tenancies").flatMap((raw) => {
    const item = raw as Record<string, unknown>;
    if (!isCurrency(item.currencyCode)) return [];
    return [{ organizationId: String(item.organizationId), tenancyId: String(item.tenancyId), propertyName: String(item.propertyName), unitCode: String(item.unitCode),
      tenancyStatus: typeof item.tenancyStatus === "string" ? item.tenancyStatus : undefined,
      householdName: String(item.householdName), currencyCode: item.currencyCode, evidenceThresholdMinor: Number(item.evidenceThresholdMinor),
      charges: objects(item, "charges").map((charge) => { const value = charge as Record<string, unknown>; return { chargeId: String(value.chargeId), description: String(value.description), dueDate: String(value.dueDate), amountMinor: Number(value.amountMinor), allocatedMinor: Number(value.allocatedMinor), remainingMinor: Number(value.remainingMinor) }; }),
      evidenceDocuments: objects(item, "evidenceDocuments").map((document) => { const value = document as Record<string, unknown>; return { documentId: String(value.documentId), title: String(value.title) }; }) }];
  });
}

function normalizePaymentReferenceChange(value: unknown): PaymentReferenceChange | undefined {
  if (!value || typeof value !== "object") return;
  const { before, after } = value as Record<string, unknown>;
  if ((before === null || typeof before === "string") && (after === null || typeof after === "string") && before !== after) {
    return { before, after };
  }
}

function normalizePaymentDetail(data: unknown): PaymentDetail | null {
  const item = data as Record<string, unknown> | null;
  if (!item || !isCurrency(item.currencyCode)) return null;
  return {
    paymentId: String(item.paymentId), organizationId: String(item.organizationId), publicReference: String(item.publicReference),
    propertyName: String(item.propertyName), unitCode: String(item.unitCode), householdName: String(item.householdName),
    source: String(item.source), amountMinor: Number(item.amountMinor), currencyCode: item.currencyCode, status: String(item.status),
    version: Number(item.version), reconciliationStatus: String(item.reconciliationStatus), receivedAt: item.receivedAt ? String(item.receivedAt) : null,
    reason: item.reason ? String(item.reason) : null, externalReference: item.externalReference ? String(item.externalReference) : null,
    receiptDocumentId: item.receiptDocumentId ? String(item.receiptDocumentId) : null, journalTransactionId: item.journalTransactionId ? String(item.journalTransactionId) : null, canCorrect: Boolean(item.canCorrect),
    canRefund: false, refundableMinor: 0,
    unappliedMinor: Number(item.unappliedMinor ?? 0),
    unappliedTargets: objects(item, "unappliedTargets").map((raw) => {
      const value = raw as Record<string, unknown>;
      return { chargeId: String(value.chargeId), description: String(value.description), availableMinor: Number(value.availableMinor) };
    }),
    reversibleCashApplications: objects(item, "reversibleCashApplications").map((raw) => {
      const value = raw as Record<string, unknown>;
      return { journalId: String(value.journalId), amountMinor: Number(value.amountMinor), postedAt: String(value.postedAt), reason: String(value.reason) };
    }),
    allocations: objects(item, "allocations").map((raw) => { const value = raw as Record<string, unknown>; return {
      allocationId: String(value.allocationId), chargeId: String(value.chargeId), description: String(value.description), dueDate: String(value.dueDate),
      amountMinor: Number(value.amountMinor), allocatedAt: String(value.allocatedAt), reversedAt: value.reversedAt ? String(value.reversedAt) : null,
      reversalReason: value.reversalReason ? String(value.reversalReason) : null,
    }; }),
    eligibleCharges: objects(item, "eligibleCharges").map((raw) => { const value = raw as Record<string, unknown>; return {
      chargeId: String(value.chargeId), description: String(value.description), dueDate: String(value.dueDate), amountMinor: Number(value.amountMinor), availableMinor: Number(value.availableMinor),
    }; }),
    refunds: objects(item, "refunds").map((raw) => { const value = raw as Record<string, unknown>; return {
      refundId: String(value.refundId), amountMinor: Number(value.amountMinor), status: String(value.status), reason: String(value.reason),
      requestedAt: String(value.requestedAt), completedAt: value.completedAt ? String(value.completedAt) : null,
      correctiveJournalTransactionId: value.correctiveJournalTransactionId ? String(value.correctiveJournalTransactionId) : null,
      failureCode: value.failureCode ? String(value.failureCode) : null,
    }; }),
    disputes: [], settlements: [], attempts: [],
    corrections: objects(item, "corrections").map((raw) => {
      const value = raw as Record<string, unknown>;
      const referenceChange = value.correctionType === "metadata_correction" && item.source !== "provider"
        ? normalizePaymentReferenceChange(value.referenceChange)
        : undefined;
      return {
        correctionId: String(value.correctionId), correctionType: String(value.correctionType), reason: String(value.reason),
        paymentStatus: String(value.paymentStatus), version: Number(value.version),
        correctiveJournalTransactionId: value.correctiveJournalTransactionId ? String(value.correctiveJournalTransactionId) : null,
        correctedAt: String(value.correctedAt),
        ...(referenceChange && { referenceChange }),
      };
    }),
  };
}

function normalizeSettlementWorkspace(data: unknown) {
  const batches = objects(data, "batches").flatMap((raw) => {
    const item = raw as Record<string, unknown>;
    if (!isCurrency(item.currencyCode)) return [];
    return [{
      settlementId: String(item.settlementId), publicReference: String(item.publicReference), providerStatus: String(item.providerStatus),
      reconciliationStatus: String(item.reconciliationStatus), grossMinor: Number(item.grossMinor), feeMinor: Number(item.feeMinor),
      netMinor: Number(item.netMinor), currencyCode: item.currencyCode, expectedArrivalDate: item.expectedArrivalDate ? String(item.expectedArrivalDate) : null,
      receivedAt: item.receivedAt ? String(item.receivedAt) : null, itemCount: Number(item.itemCount ?? 1), matchedCount: Number(item.matchedCount ?? 1),
      canReadResolutionHistory: item.canReadResolutionHistory === true,
    } satisfies SettlementSummaryItem];
  });
  const exceptions = objects(data, "exceptions").flatMap((raw) => {
    const item = raw as Record<string, unknown>;
    if (!isCurrency(item.currencyCode)) return [];
    return [{
      exceptionId: String(item.exceptionId), organizationId: String(item.organizationId), settlementId: String(item.settlementId), settlementReference: String(item.settlementReference),
      paymentId: item.paymentId ? String(item.paymentId) : null, paymentReference: item.paymentReference ? String(item.paymentReference) : null,
      exceptionType: String(item.exceptionType), status: String(item.status), expectedMinor: item.expectedMinor == null ? null : Number(item.expectedMinor),
      actualMinor: item.actualMinor == null ? null : Number(item.actualMinor), currencyCode: item.currencyCode,
      detail: String(item.detail), detectedAt: String(item.detectedAt),
    } satisfies ReconciliationExceptionItem];
  });
  const paymentAllocationConflicts = objects(data, "paymentAllocationConflicts").flatMap((raw) => {
    const item = raw as Record<string, unknown>;
    if (!isCurrency(item.currencyCode)) return [];
    return [{
      paymentId: String(item.paymentId), paymentReference: String(item.paymentReference),
      amountMinor: Number(item.amountMinor), currencyCode: item.currencyCode,
      isBookedCash: item.isBookedCash === true,
    } satisfies PaymentAllocationConflict];
  });
  return { batches, exceptions, paymentAllocationConflicts };
}

const previewReceivable: ReceivableSummaryItem = { tenancyId: "20000000-0000-4000-8000-000000000002", propertyName: "Maple Court", unitCode: "101", currencyCode: "USD", balanceMinor: 142500, nextDueDate: "2026-08-01", nextDueAmountMinor: 100000, nextDueStatus: "partially_paid" };
const previewPayment: PaymentSummaryItem = { paymentId: "50000000-0000-4000-8000-000000000005", publicReference: "PAY-8C4A2F7B91D0", propertyName: "Maple Court", unitCode: "101", householdName: "Morgan household", source: "check", amountMinor: 85000, currencyCode: "USD", status: "succeeded", reconciliationStatus: "unreconciled", receivedAt: "2026-07-20T15:45:00Z", allocatedMinor: 85000, externalReference: "CHECK-1042", receiptDocumentId: "60000000-0000-4000-8000-000000000006" };
const previewFailedPayment: PaymentSummaryItem = { paymentId: "51000000-0000-4000-8000-000000000015", publicReference: "PAY-FAILED91D0", propertyName: "Maple Court", unitCode: "101", householdName: "Morgan household", source: "provider", amountMinor: 50000, currencyCode: "USD", status: "failed", reconciliationStatus: "unreconciled", receivedAt: null, allocatedMinor: 0, externalReference: null, receiptDocumentId: null };
const previewOption: ManualPaymentOption = { organizationId: "10000000-0000-4000-8000-000000000001", tenancyId: previewReceivable.tenancyId, propertyName: "Maple Court", unitCode: "101", householdName: "Morgan household", currencyCode: "USD", evidenceThresholdMinor: 0, charges: [{ chargeId: "40000000-0000-4000-8000-000000000004", description: "Monthly rent", dueDate: "2026-08-01", amountMinor: 185000, allocatedMinor: 85000, remainingMinor: 100000 }], evidenceDocuments: [{ documentId: "30000000-0000-4000-8000-000000000003", title: "Check 1042 scan" }] };
const previewResidentPaymentOption: ResidentPaymentSessionOption = { organizationId: previewOption.organizationId, tenancyId: previewOption.tenancyId, organizationName: "Crecy Demo", propertyName: previewOption.propertyName, unitCode: previewOption.unitCode, currencyCode: previewOption.currencyCode, connectionStatus: "enabled", availableMethods: ["card", "bank"], charges: previewOption.charges.map((charge) => ({ chargeId: charge.chargeId, description: charge.description, dueDate: charge.dueDate, amountMinor: charge.amountMinor, remainingMinor: charge.remainingMinor })) };
const previewPaymentDetail: PaymentDetail = { ...previewPayment, organizationId: previewOption.organizationId, version: 1, reason: "Check received at the office", journalTransactionId: "70000000-0000-4000-8000-000000000007", canCorrect: true, canRefund: false, refundableMinor: 0,
  allocations: [{ allocationId: "80000000-0000-4000-8000-000000000008", chargeId: previewOption.charges[0].chargeId, description: "Monthly rent", dueDate: "2026-08-01", amountMinor: 85000, allocatedAt: previewPayment.receivedAt!, reversedAt: null, reversalReason: null }],
  eligibleCharges: [{ chargeId: previewOption.charges[0].chargeId, description: "Monthly rent", dueDate: "2026-08-01", amountMinor: 185000, availableMinor: 185000 }], refunds: [], disputes: [], settlements: [], attempts: [], corrections: [] };
const previewFailedPaymentDetail: PaymentDetail = { ...previewFailedPayment, organizationId: previewOption.organizationId, version: 1, reason: null, journalTransactionId: null, canCorrect: false, canRefund: false, refundableMinor: 0, allocations: [], eligibleCharges: previewPaymentDetail.eligibleCharges, refunds: [], disputes: [], settlements: [], corrections: [], attempts: [{ attemptId: "52000000-0000-4000-8000-000000000016", method: "card", providerStatus: "expired", failureCode: "checkout_session_expired", initiatedAt: "2026-07-21T15:45:00Z", expiresAt: "2026-07-21T16:15:00Z", confirmedAt: null, isCurrent: true }] };
const previewRetryContext: ResidentPaymentRetryContext = { paymentId: previewFailedPayment.paymentId, publicReference: previewFailedPayment.publicReference, tenancyId: previewOption.tenancyId, amountMinor: previewFailedPayment.amountMinor, currencyCode: previewFailedPayment.currencyCode, method: "card", failureCode: "checkout_session_expired", failedAt: "2026-07-21T16:15:00Z", allocations: [{ chargeId: previewOption.charges[0].chargeId, amountMinor: previewFailedPayment.amountMinor }] };
const previewSettlement: SettlementSummaryItem = { settlementId: "90000000-0000-4000-8000-000000000009", publicReference: "SET-3F7A91C224BE", providerStatus: "paid", reconciliationStatus: "reconciled", grossMinor: 185000, feeMinor: 5665, netMinor: 179335, currencyCode: "USD", expectedArrivalDate: "2026-07-23", receivedAt: "2026-07-23T14:00:00Z", itemCount: 1, matchedCount: 1 };
const previewException: ReconciliationExceptionItem = { exceptionId: "91000000-0000-4000-8000-000000000010", organizationId: "10000000-0000-4000-8000-000000000001", settlementId: "92000000-0000-4000-8000-000000000011", settlementReference: "SET-5DB42C991F10", paymentId: null, paymentReference: null, exceptionType: "amount_mismatch", status: "open", expectedMinor: 179335, actualMinor: 178835, currencyCode: "USD", detail: "The payout amount does not equal the net of its imported provider balance transactions.", detectedAt: "2026-07-24T14:00:00Z" };

const operatorPaymentPageSchema = z.object({
  items: z.array(z.unknown()).max(paymentRegisterPageSize), total: z.int().nonnegative(), start: z.int().nonnegative(),
  invalidPage: z.boolean(), collected: z.int().nonnegative(), review: z.int().nonnegative(),
});

async function readOperatorPaymentRegister(
  supabase: Awaited<ReturnType<typeof createClient>>, organizationId: string, query: PaymentRegisterQuery,
) {
  const input = paymentRegisterInput(query);
  const scope = { p_organization_id: organizationId };
  const after = input.validReference && !input.invalidPage ? input.after : null;
  const result = await supabase.rpc("get_operator_payment_register", {
    ...scope, p_reference: input.reference || null, p_after_id: after,
    p_after_date: after ? input.afterDate : null, p_limit: paymentRegisterPageSize,
  });
  if (result.error?.code === "PGRST202") {
    // During an expand-first rollout the legacy reader remains available until PostgREST sees the new RPC.
    const legacy = await supabase.rpc("get_operator_payment_summary", scope);
    if (legacy.error) throw legacy.error;
    const payments = normalizePayments(legacy.data);
    return { register: paymentRegisterPage(payments, query), ...paymentRegisterCounts(payments) };
  }
  if (result.error) throw result.error;
  const page = operatorPaymentPageSchema.parse(result.data);
  const invalidPage = input.invalidPage || page.invalidPage;
  const items = input.validReference && !invalidPage ? normalizePayments(page) : [];
  const total = input.validReference ? page.total : 0;
  return {
    register: { ...input, invalidPage, items, total, start: page.start,
      next: page.start + items.length < total ? items.at(-1) : undefined },
    collected: page.collected, review: page.review,
  };
}

export async function getOperatorPaymentWorkspace(organizationId: string | null, query: PaymentRegisterQuery = {}): Promise<{
  mode: DataMode; register: PaymentRegisterPage; collected: number; review: number;
  settlements: SettlementSummaryItem[]; exceptions: ReconciliationExceptionItem[];
  paymentAllocationConflicts: PaymentAllocationConflict[]; requestId?: string;
}> {
  if (!getPublicSupabaseConfig()) {
    const payments = [previewPayment, previewFailedPayment];
    return { mode: "setup", register: paymentRegisterPage(payments, query),
      ...paymentRegisterCounts(payments), settlements: [previewSettlement],
      exceptions: [previewException], paymentAllocationConflicts: [] };
  }
  const unavailable = { mode: "error" as const, register: paymentRegisterPage([], query), collected: 0, review: 0,
    settlements: [], exceptions: [], paymentAllocationConflicts: [] };
  if (!organizationId) return unavailable;
  try {
    const supabase = await createClient();
    const scope = { p_organization_id: organizationId };
    const [register, reconciliation] = await Promise.all([
      readOperatorPaymentRegister(supabase, organizationId, query),
      supabase.rpc("get_settlement_reconciliation_workspace", scope),
    ]);
    if (reconciliation.error) throw reconciliation.error;
    const settlementWorkspace = normalizeSettlementWorkspace(reconciliation.data);
    return { mode: "ready", ...register,
      settlements: settlementWorkspace.batches, exceptions: settlementWorkspace.exceptions, paymentAllocationConflicts: settlementWorkspace.paymentAllocationConflicts };
  } catch { return { ...unavailable, requestId: crypto.randomUUID() }; }
}

const operatorReceivablePageSchema = z.object({
  items: z.array(z.unknown()).max(receivablePageSize), total: z.int().nonnegative(), nextId: z.uuid().nullable(),
  unavailable: z.boolean(), totals: z.array(z.object({ currencyCode: z.enum(["USD", "CAD", "MXN"]),
    outstandingMinor: z.int().nonnegative(), creditMinor: z.int().nonnegative() })).max(3),
});

export async function getOperatorReceivableRegister(organizationId: string | null, query: ReceivableRegisterQuery): Promise<OperatorReceivablePage> {
  const input = receivableRegisterInput(query);
  if (!getPublicSupabaseConfig()) {
    const unavailable = input.invalid || input.afterId !== null || input.propertyId !== null
      || (input.tenancyId !== null && input.tenancyId !== previewReceivable.tenancyId);
    return { mode: "setup", items: unavailable ? [] : [previewReceivable], total: unavailable ? 0 : 1, nextId: null, unavailable,
      totals: [{ currencyCode: previewReceivable.currencyCode, outstandingMinor: previewReceivable.balanceMinor, creditMinor: 0 }] };
  }
  const unavailable = { mode: "error" as const, items: [], total: 0, totals: [], nextId: null, unavailable: false };
  if (!organizationId) return unavailable;
  try {
    const supabase = await createClient();
    // If the query is malformed, fetch totals without exposing rows for a different selection.
    const { data, error } = await supabase.rpc("get_operator_receivable_page", {
      p_organization_id: organizationId, p_property_id: input.invalid ? null : input.propertyId,
      p_after_id: input.invalid ? null : input.afterId, p_tenancy_id: input.invalid ? null : input.tenancyId,
      p_limit: input.invalid ? 1 : receivablePageSize,
    });
    if (error) throw error;
    const page = operatorReceivablePageSchema.parse(data);
    if (input.invalid || page.unavailable) return { ...page, mode: "ready", items: [], total: 0, nextId: null, unavailable: true };
    return { ...page, mode: "ready", items: normalizeReceivables(page) };
  } catch { return { ...unavailable, requestId: crypto.randomUUID() }; }
}

export async function getManualPaymentOptions(organizationId: string | null): Promise<{ mode: DataMode; options: ManualPaymentOption[]; requestId?: string }> {
  if (!getPublicSupabaseConfig()) return { mode: "setup", options: [previewOption] };
  if (!organizationId) return { mode: "error", options: [] };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_manual_payment_options", { p_organization_id: organizationId });
    if (error) throw error;
    return { mode: "ready", options: normalizeOptions(data) };
  } catch { return { mode: "error", options: [], requestId: crypto.randomUUID() }; }
}

const writeOffPageSize = 25;
const writeOffTenancy = z.object({ tenancyId: z.uuid(), propertyName: z.string(), unitCode: z.string(), householdName: z.string(),
  tenancyStatus: z.string(), currencyCode: z.enum(["USD", "CAD", "MXN"]) });
const writeOffCharge = z.object({ chargeId: z.uuid(), description: z.string(), dueDate: z.iso.date(), remainingMinor: z.int().nonnegative() });
const writeOffPage = z.object({ tenancies: z.array(writeOffTenancy).max(writeOffPageSize), selected: writeOffTenancy.nullable(),
  charges: z.array(writeOffCharge).max(writeOffPageSize), nextId: z.uuid().nullable(), total: z.int().nonnegative(), unavailable: z.boolean() });
export type WriteOffCharge = z.infer<typeof writeOffCharge>;
export type WriteOffPage = z.infer<typeof writeOffPage> & { mode: DataMode; organizationId: string | null };

export async function getOperatorWriteOffOptions(organizationId: string | null, tenancyId: string | null, afterId: string | null): Promise<WriteOffPage> {
  const empty = { organizationId, tenancies: [], selected: null, charges: [], nextId: null, total: 0 };
  if (!getPublicSupabaseConfig()) {
    const { tenancyId: sampleId, propertyName, unitCode, householdName, currencyCode } = previewOption;
    const sample = { tenancyId: sampleId, propertyName, unitCode, householdName, currencyCode, tenancyStatus: "active" };
    if (afterId || (tenancyId && tenancyId !== sampleId)) return { ...empty, mode: "setup", unavailable: true };
    const charges = previewOption.charges.map(({ chargeId, description, dueDate, remainingMinor }) => ({ chargeId, description, dueDate, remainingMinor }));
    return { ...empty, organizationId: previewOption.organizationId, mode: "setup", unavailable: false,
      tenancies: tenancyId ? [] : [sample], selected: tenancyId ? sample : null, charges: tenancyId ? charges : [],
      total: tenancyId ? charges.length : 1 };
  }
  const errorPage = { ...empty, mode: "error" as const, unavailable: true };
  if (!organizationId) return errorPage;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_write_off_options", {
      p_organization_id: organizationId, p_tenancy_id: tenancyId, p_after_id: afterId, p_limit: writeOffPageSize,
    });
    if (error) throw error;
    const page = writeOffPage.parse(data);
    if (page.unavailable || (tenancyId && page.selected?.tenancyId !== tenancyId.toLowerCase())) {
      return { ...empty, mode: "ready", unavailable: true };
    }
    return { ...page, organizationId, mode: "ready" };
  } catch { return errorPage; }
}

export async function getResidentBalance(): Promise<{ mode: DataMode; items: ReceivableSummaryItem[]; payments: PaymentSummaryItem[]; requestId?: string }> {
  if (!getPublicSupabaseConfig()) return { mode: "setup", items: [previewReceivable], payments: [previewFailedPayment, previewPayment] };
  try {
    const supabase = await createClient();
    const [balances, payments] = await Promise.all([supabase.rpc("get_resident_balance_summary"), supabase.rpc("get_resident_payment_history")]);
    if (balances.error || payments.error) throw balances.error ?? payments.error;
    return { mode: "ready", items: normalizeReceivables(balances.data), payments: normalizePayments(payments.data) };
  } catch { return { mode: "error", items: [], payments: [], requestId: crypto.randomUUID() }; }
}

export async function getResidentPaymentSessionOptions(): Promise<{ mode: DataMode; options: ResidentPaymentSessionOption[]; requestId?: string }> {
  if (!getPublicSupabaseConfig()) return { mode: "setup", options: [previewResidentPaymentOption] };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_resident_payment_session_options");
    if (error || !data) throw error ?? new Error("Payment options are unavailable.");
    return { mode: "ready", options: normalizeResidentPaymentOptions(data) };
  } catch { return { mode: "error", options: [], requestId: crypto.randomUUID() }; }
}

export async function getResidentPaymentRetryContext(paymentId: string): Promise<{ mode: DataMode | "not_found"; retry?: ResidentPaymentRetryContext; requestId?: string }> {
  if (!getPublicSupabaseConfig()) return paymentId === previewFailedPayment.paymentId ? { mode: "setup", retry: previewRetryContext } : { mode: "not_found" };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_resident_payment_retry_context", { p_payment_id: paymentId });
    if (error || !data) return { mode: "not_found" };
    const retry = normalizeResidentPaymentRetry(data);
    return retry ? { mode: "ready", retry } : { mode: "not_found" };
  } catch { return { mode: "error", requestId: crypto.randomUUID() }; }
}

export async function getPaymentReceipt(documentId: string): Promise<{ mode: DataMode | "not_found"; receipt?: PaymentReceipt; requestId?: string }> {
  if (!getPublicSupabaseConfig()) {
    if (documentId !== previewPayment.receiptDocumentId) return { mode: "not_found" };
    return { mode: "setup", receipt: { ...previewPayment, receivedAt: previewPayment.receivedAt!, receiptDocumentId: previewPayment.receiptDocumentId!, documentId, organizationName: "Crecy Demo", householdName: "Morgan household", reason: "Check received at the office", generatedAt: previewPayment.receivedAt!, allocations: [{ chargeId: previewOption.charges[0].chargeId, description: "Monthly rent", dueDate: "2026-08-01", amountMinor: 85000 }], postedAdjustments: [] } };
  }
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_payment_receipt", { p_document_id: documentId });
    if (error || !data) return { mode: "not_found" };
    const item = data as Record<string, unknown>;
    if (!isCurrency(item.currencyCode)) return { mode: "not_found" };
    const postedAdjustments = objects(item, "postedAdjustments").flatMap((adjustment) => {
      const parsed = postedReceiptAdjustment.safeParse(adjustment);
      return parsed.success && parsed.data.currencyCode === item.currencyCode ? [parsed.data] : [];
    });
    return { mode: "ready", receipt: { paymentId: String(item.paymentId), documentId: String(item.documentId), publicReference: String(item.publicReference), organizationName: String(item.organizationName), propertyName: String(item.propertyName), unitCode: String(item.unitCode), householdName: String(item.householdName), source: String(item.source), amountMinor: Number(item.amountMinor), currencyCode: item.currencyCode, status: String(item.status), reconciliationStatus: String(item.reconciliationStatus), receivedAt: String(item.receivedAt), receiptDocumentId: String(item.documentId), reason: String(item.reason), generatedAt: String(item.generatedAt), unappliedMinor: Number(item.unappliedMinor ?? 0), externalReference: item.externalReference ? String(item.externalReference) : null, allocations: objects(item, "allocations").map((allocation) => { const value = allocation as Record<string, unknown>; return { chargeId: String(value.chargeId), description: String(value.description), dueDate: String(value.dueDate), amountMinor: Number(value.amountMinor) }; }), postedAdjustments } };
  } catch { return { mode: "error", requestId: crypto.randomUUID() }; }
}

/**
 * Operator payment detail. The organization is passed even though a payment belongs to exactly one
 * organization and RLS already decides visibility: it pins the active context, so opening a stale link
 * to another tenant's payment finds nothing rather than quietly rendering it under the wrong shell.
 */
export async function getPaymentDetail(organizationId: string | null, paymentId: string): Promise<{ mode: DataMode | "not_found"; payment?: PaymentDetail; requestId?: string }> {
  if (!getPublicSupabaseConfig()) return paymentId === previewPayment.paymentId ? { mode: "setup", payment: previewPaymentDetail } : paymentId === previewFailedPayment.paymentId ? { mode: "setup", payment: previewFailedPaymentDetail } : { mode: "not_found" };
  try {
    const supabase = await createClient();
    const scope = organizationId ? { p_organization_id: organizationId } : {};
    const [detail, eligibility, disputeHistory, settlementHistory, attemptHistory] = await Promise.all([
      supabase.rpc("get_payment_detail", { ...scope, p_payment_id: paymentId }),
      supabase.rpc("get_payment_refund_eligibility", { ...scope, p_payment_id: paymentId }),
      supabase.rpc("get_payment_dispute_history", { ...scope, p_payment_id: paymentId }),
      supabase.rpc("get_payment_settlement_history", { ...scope, p_payment_id: paymentId }),
      supabase.rpc("get_payment_attempt_history", { ...scope, p_payment_id: paymentId }),
    ]);
    if (detail.error || !detail.data || eligibility.error || !eligibility.data || disputeHistory.error || !disputeHistory.data || settlementHistory.error || !settlementHistory.data || attemptHistory.error || !attemptHistory.data) return { mode: "not_found" };
    const payment = normalizePaymentDetail(detail.data);
    if (payment) {
      const refund = eligibility.data as Record<string, unknown>;
      payment.canRefund = Boolean(refund.canRefund);
      payment.refundableMinor = Number(refund.refundableMinor ?? 0);
      payment.refunds = objects(refund, "refunds").map((raw) => { const value = raw as Record<string, unknown>; return {
        refundId: String(value.refundId), amountMinor: Number(value.amountMinor), status: String(value.status), reason: String(value.reason),
        requestedAt: String(value.requestedAt), completedAt: value.completedAt ? String(value.completedAt) : null,
        correctiveJournalTransactionId: value.correctiveJournalTransactionId ? String(value.correctiveJournalTransactionId) : null,
        failureCode: value.failureCode ? String(value.failureCode) : null,
      }; });
      payment.disputes = objects(disputeHistory.data, "disputes").flatMap((raw) => {
        const value = raw as Record<string, unknown>;
        if (!isCurrency(value.currencyCode)) return [];
        return [{
          disputeId: String(value.disputeId), kind: String(value.kind), amountMinor: Number(value.amountMinor), currencyCode: value.currencyCode,
          reasonCode: String(value.reasonCode), status: String(value.status), evidenceDueAt: value.evidenceDueAt ? String(value.evidenceDueAt) : null,
          openedAt: String(value.openedAt), closedAt: value.closedAt ? String(value.closedAt) : null,
          reversalJournalTransactionId: value.reversalJournalTransactionId ? String(value.reversalJournalTransactionId) : null,
          recoveryJournalTransactionId: value.recoveryJournalTransactionId ? String(value.recoveryJournalTransactionId) : null,
        }];
      });
      payment.settlements = normalizeSettlementWorkspace({ batches: objects(settlementHistory.data, "settlements"), exceptions: [] }).batches;
      payment.attempts = objects(attemptHistory.data, "attempts").map((raw) => { const value = raw as Record<string, unknown>; return {
        attemptId: String(value.attemptId), method: value.method === "card" || value.method === "bank" ? value.method : "unknown",
        providerStatus: String(value.providerStatus), failureCode: value.failureCode ? String(value.failureCode) : null,
        initiatedAt: String(value.initiatedAt), expiresAt: value.expiresAt ? String(value.expiresAt) : null,
        confirmedAt: value.confirmedAt ? String(value.confirmedAt) : null, isCurrent: Boolean(value.isCurrent),
      }; });
    }
    return payment ? { mode: "ready", payment } : { mode: "not_found" };
  } catch { return { mode: "error", requestId: crypto.randomUUID() }; }
}
