import type Stripe from "stripe";

export type DirectChargeRefundInput = {
  providerAccountId: string;
  providerChargeId: string;
  organizationId: string;
  paymentId: string;
  refundId: string;
  amountMinor: number;
  idempotencyKey: string;
};

export type DirectChargeRefundInspectionInput = Omit<DirectChargeRefundInput, "idempotencyKey"> & {
  currencyCode: string;
  providerRefundId: string | null;
};

export type StripeRefundInspection = {
  providerRefundId: string;
  providerStatus: "pending" | "succeeded" | "failed";
  failureCode: string | null;
  failureDetail: string | null;
  providerCreatedAt: string;
};

export function buildDirectChargeRefundRequest(input: DirectChargeRefundInput): {
  params: Stripe.RefundCreateParams;
  options: Stripe.RequestOptions;
} {
  return {
    params: {
      charge: input.providerChargeId,
      amount: input.amountMinor,
      metadata: {
        crecy_organization_id: input.organizationId,
        crecy_payment_id: input.paymentId,
        crecy_refund_id: input.refundId,
      },
    },
    options: {
      stripeAccount: input.providerAccountId,
      idempotencyKey: input.idempotencyKey,
    },
  };
}

export function normalizeStripeRefundStatus(status: Stripe.Refund["status"]) {
  if (status === "succeeded") return "succeeded" as const;
  if (status === "failed" || status === "canceled") return "failed" as const;
  return "pending" as const;
}

export function isStripeRefundReference(refund: Stripe.Refund | null): refund is Stripe.Refund {
  return refund?.object === "refund" && typeof refund.id === "string" && /^re_[A-Za-z0-9_]{1,252}$/.test(refund.id);
}

export function hasExactDirectChargeRefundScope(refund: Stripe.Refund, input: DirectChargeRefundInspectionInput) {
  const chargeId = typeof refund.charge === "string" ? refund.charge : refund.charge?.id;
  return chargeId === input.providerChargeId
    && Number.isSafeInteger(refund.amount) && refund.amount > 0 && refund.amount === input.amountMinor
    && typeof refund.currency === "string" && /^[A-Za-z]{3}$/.test(refund.currency)
    && refund.currency.toLowerCase() === input.currencyCode.toLowerCase()
    && refund.metadata?.crecy_organization_id === input.organizationId
    && refund.metadata?.crecy_payment_id === input.paymentId
    && refund.metadata?.crecy_refund_id === input.refundId;
}

export function inspectStripeRefund(refund: Stripe.Refund): StripeRefundInspection | null {
  if (!isStripeRefundReference(refund) || !Number.isSafeInteger(refund.created) || refund.created <= 0) return null;
  const { status } = refund;
  if (status !== "pending" && status !== "requires_action" && status !== "succeeded" && status !== "failed" && status !== "canceled") return null;
  const createdAt = new Date(refund.created * 1_000);
  if (!Number.isFinite(createdAt.getTime())) return null;
  const providerStatus = normalizeStripeRefundStatus(status);
  const failureCode = providerStatus === "failed" && typeof refund.failure_reason === "string"
    && /^[a-z][a-z0-9_]{0,79}$/.test(refund.failure_reason) ? refund.failure_reason : null;
  return {
    providerRefundId: refund.id,
    providerStatus,
    failureCode,
    failureDetail: failureCode ? `Stripe refund failed: ${failureCode}` : null,
    providerCreatedAt: createdAt.toISOString(),
  };
}
