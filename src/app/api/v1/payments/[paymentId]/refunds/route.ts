import { NextResponse } from "next/server";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  createDirectChargeRefund,
  StripeConnectConfigurationError,
  StripeRefundDefinitiveError,
} from "@/lib/stripe/connect";
import { providerRefundReceiptSchema, refundPaymentSchema } from "@/lib/validation/finance";
import type { z } from "zod";

const errorResponse = (code: string, message: string, status: number) =>
  NextResponse.json({ error: message, code }, { status });

type RefundResult = z.infer<typeof providerRefundReceiptSchema>;

function confirmedRefund(result: RefundResult, message = "Stripe could not complete this refund.", fallbackCode = "PROVIDER_REFUND_FAILED") {
  if (result.refundStatus === "failed" || result.refundStatus === "canceled") {
    return NextResponse.json({ code: result.failureCode ?? fallbackCode, error: message,
      paymentId: result.paymentId, refundId: result.refundId, refundStatus: result.refundStatus }, { status: 422 });
  }
  return NextResponse.json(result, { status: result.refundStatus === "pending" ? 202 : 200 });
}

const unconfirmedRefund = () => errorResponse("REFUND_CONFIRMATION_PENDING", "Crecy has not confirmed the refund outcome. Retry with the same request.", 503);
const providerKeyWindowMs = 24 * 60 * 60 * 1000;

type RefundContext = {
  refundId: string;
  paymentId: string;
  organizationId: string;
  amountMinor: number;
  providerAccountId: string;
  providerChargeId: string;
  providerRefundId: string | null;
  idempotencyKey: string;
};

function requestDatabaseError(message: string) {
  if (message.includes("PROPERTY_SCOPE_DENIED")) return errorResponse("FORBIDDEN", "You do not have finance access for this property.", 403);
  if (message.includes("PAYMENT_NOT_FOUND")) return errorResponse("PAYMENT_NOT_FOUND", "The payment was not found.", 404);
  if (message.includes("IDEMPOTENCY_CONFLICT")) return errorResponse("IDEMPOTENCY_CONFLICT", "This retry no longer matches the original refund.", 409);
  if (message.includes("PAYMENT_STATUS_CONFLICT") || message.includes("PAYMENT_VERSION_CONFLICT")) return errorResponse("PAYMENT_CHANGED", "This payment changed after you opened it. Refresh before refunding it.", 409);
  if (message.includes("PAYMENT_OVERREFUNDED")) return errorResponse("REFUND_EXCEEDS_AVAILABLE", "The refund exceeds the remaining refundable amount.", 422);
  if (message.includes("MANUAL_PAYMENT_REQUIRES_CORRECTION")) return errorResponse("MANUAL_PAYMENT", "Manual payments must use the correction workflow.", 422);
  if (message.includes("PAYMENT_NOT_REFUNDABLE") || message.includes("PROVIDER_PAYMENT_REFERENCE_MISSING")) return errorResponse("PAYMENT_NOT_REFUNDABLE", "This provider payment cannot be refunded from Crecy.", 422);
  return errorResponse("REFUND_UNAVAILABLE", "The refund could not be reserved safely.", 503);
}

export async function POST(request: Request, { params }: { params: Promise<{ paymentId: string }> }) {
  const { paymentId } = await params;
  const parsed = refundPaymentSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Check the refund details.", 400);

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return errorResponse("AUTHENTICATION_REQUIRED", "Sign in to refund a payment.", 401);

  const refund = parsed.data;
  if (refund.expectedActorId && refund.organizationId) {
    if (refund.expectedActorId !== auth.user.id || refund.organizationId !== await getActiveOrganizationId()) {
      return errorResponse("REVIEW_SCOPE_CHANGED", "The signed-in account or workspace changed. Reopen this payment before continuing.", 409);
    }
    const detail = await supabase.rpc("get_payment_detail", { p_organization_id: refund.organizationId, p_payment_id: paymentId });
    if (detail.error || !detail.data) {
      if (detail.error && ["42501", "P0002"].includes(detail.error.code)) return requestDatabaseError("PAYMENT_NOT_FOUND");
      return unconfirmedRefund();
    }
    const viewedPayment = detail.data as { paymentId?: string; organizationId?: string };
    if (viewedPayment.paymentId !== paymentId || viewedPayment.organizationId !== refund.organizationId) {
      return requestDatabaseError("PAYMENT_NOT_FOUND");
    }
  }
  const requested = await supabase.rpc("request_provider_refund", {
    p_payment_id: paymentId,
    p_amount_minor: refund.amountMinor,
    p_reason: refund.reason,
    p_expected_status: refund.expectedStatus,
    p_expected_version: refund.expectedVersion,
    p_idempotency_key: refund.idempotencyKey,
  });
  if (requested.error || !requested.data) return requestDatabaseError(requested.error?.message ?? "REFUND_UNAVAILABLE");

  const reservedReceipt = providerRefundReceiptSchema.safeParse(requested.data);
  if (!reservedReceipt.success || reservedReceipt.data.paymentId !== paymentId) return unconfirmedRefund();
  const reserved = reservedReceipt.data;
  if (reserved.refundStatus !== "requested") return confirmedRefund(reserved);

  const admin = createAdminClient();
  const contextResult = await admin.rpc("get_provider_refund_context", {
    p_refund_id: reserved.refundId,
    p_actor_user_id: auth.user.id,
  });
  if (contextResult.error || !contextResult.data) {
    return errorResponse("REFUND_UNAVAILABLE", "The reserved refund could not be sent to Stripe.", 503);
  }
  const context = contextResult.data as RefundContext;
  if (context.refundId !== reserved.refundId || context.paymentId !== paymentId || context.amountMinor !== refund.amountMinor
    || (refund.organizationId && context.organizationId !== refund.organizationId)) return unconfirmedRefund();
  // A concurrent completion already attached a Stripe refund to this request.
  if (context.providerRefundId) return unconfirmedRefund();

  const reservation = await supabase.from("payment_refunds").select("requested_at")
    .eq("organization_id", context.organizationId).eq("payment_id", paymentId)
    .eq("id", context.refundId).eq("created_by", auth.user.id).maybeSingle();
  const requestedAt = Date.parse(reservation.data?.requested_at ?? "");
  const age = Date.now() - requestedAt;
  // An unresolved request may already exist at Stripe. Its key might no longer be retained.
  if (reservation.error || !Number.isFinite(age) || age < 0 || age >= providerKeyWindowMs) {
    return NextResponse.json({ code: "REFUND_RECONCILIATION_REQUIRED", paymentId, refundId: context.refundId,
      error: "Review the recorded refund and reconcile its Stripe status before taking further action." }, { status: 409 });
  }

  const matchingCompletion = (data: unknown) => {
    const result = providerRefundReceiptSchema.safeParse(data);
    return result.success && result.data.paymentId === paymentId && result.data.refundId === context.refundId
      && result.data.refundStatus !== "requested" ? result.data : null;
  };

  try {
    const provider = await createDirectChargeRefund({
      providerAccountId: context.providerAccountId,
      providerChargeId: context.providerChargeId,
      organizationId: context.organizationId,
      paymentId: context.paymentId,
      refundId: context.refundId,
      amountMinor: context.amountMinor,
      idempotencyKey: context.idempotencyKey,
    });
    const completed = await admin.rpc("complete_provider_refund", {
      p_refund_id: context.refundId,
      p_provider_refund_id: provider.providerRefundId,
      p_provider_status: provider.providerStatus,
      p_failure_code: provider.failureCode,
      p_failure_detail: provider.failureDetail,
      p_provider_created_at: provider.providerCreatedAt,
    });
    const result = completed.error ? null : matchingCompletion(completed.data);
    return result ? confirmedRefund(result) : unconfirmedRefund();
  } catch (error) {
    if (error instanceof StripeRefundDefinitiveError) {
      const failed = await admin.rpc("complete_provider_refund", {
        p_refund_id: context.refundId,
        p_provider_refund_id: null,
        p_provider_status: "failed",
        p_failure_code: error.code,
        p_failure_detail: error.message,
        p_provider_created_at: new Date().toISOString(),
      }).then((response) => response, () => null);
      const result = failed && !failed.error ? matchingCompletion(failed.data) : null;
      return result ? confirmedRefund(result, "Stripe rejected this refund.", error.code) : unconfirmedRefund();
    }
    const message = error instanceof StripeConnectConfigurationError
      ? "Stripe is not configured for this environment."
      : "Stripe did not confirm whether the refund was created. Retry with the same request.";
    return errorResponse("PROVIDER_UNAVAILABLE", message, 503);
  }
}
