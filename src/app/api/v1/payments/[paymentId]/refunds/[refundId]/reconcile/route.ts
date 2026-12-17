import { NextResponse } from "next/server";
import { z } from "zod";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { originForRequestHost } from "@/lib/runtime/host";
import { inspectExistingDirectChargeRefund } from "@/lib/stripe/connect";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { providerRefundReceiptSchema } from "@/lib/validation/finance";

const id = z.uuid().transform((value) => value.toLowerCase());
const routeParams = z.object({ paymentId: id, refundId: id });
const requestScope = z.object({ organizationId: id, expectedActorId: id }).strict();
const refundContextScope = z.object({
  organizationId: z.uuid(), actorUserId: z.uuid(), paymentId: z.uuid(), refundId: z.uuid(),
  refundStatus: z.enum(["requested", "pending", "succeeded", "failed", "canceled"]),
});
const providerReference = z.string().regex(/^re_[A-Za-z0-9]+$/);
const unresolvedContext = refundContextScope.extend({
  refundStatus: z.enum(["requested", "pending"]),
  amountMinor: z.int().positive(),
  currencyCode: z.enum(["USD", "CAD", "MXN"]),
  providerAccountId: z.string().regex(/^acct_[A-Za-z0-9]+$/),
  providerChargeId: z.string().regex(/^ch_[A-Za-z0-9]+$/),
  providerRefundId: providerReference.nullable(),
});

const json = (body: unknown, status: number) => NextResponse.json(body, {
  status, headers: { "Cache-Control": "private, no-store" },
});
const reject = (code: string, error: string, status: number) => json({ code, error }, status);
const unavailable = () => reject("REFUND_STATUS_UNAVAILABLE", "The refund status could not be checked. Try again from the recorded refund.", 503);
const unconfirmed = () => reject("REFUND_PROVIDER_OUTCOME_UNCONFIRMED", "The outcome of this refund is still unconfirmed at Stripe.", 409);

function databaseRejection(error: { code?: string }) {
  if (error.code === "P0002") return reject("REFUND_NOT_FOUND", "This recorded refund is unavailable.", 404);
  if (error.code === "42501") return reject("REFUND_SCOPE_DENIED", "You do not have access to check this recorded refund.", 403);
  if (error.code === "23505" || error.code === "23514" || error.code === "40001") return unconfirmed();
  return unavailable();
}

function receipt(data: unknown, paymentId: string, refundId: string) {
  const parsed = providerRefundReceiptSchema.safeParse(data);
  if (!parsed.success || parsed.data.paymentId !== paymentId || parsed.data.refundId !== refundId
    || parsed.data.refundStatus === "requested") return unavailable();
  const { refundStatus, paymentStatus, correctiveJournalTransactionId, failureCode } = parsed.data;
  return json({ paymentId, refundId, refundStatus, paymentStatus, correctiveJournalTransactionId, failureCode },
    refundStatus === "pending" ? 202 : 200);
}

export async function POST(request: Request, { params }: { params: Promise<{ paymentId: string; refundId: string }> }) {
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  const requestOrigin = originForRequestHost(request.headers.get("host"), url.protocol) ?? url.origin;
  if (origin && origin !== requestOrigin) return reject("INVALID_ORIGIN", "Open the refund in this workspace before checking it.", 403);

  const path = routeParams.safeParse(await params);
  if (!path.success) return reject("REFUND_NOT_FOUND", "This recorded refund is unavailable.", 404);
  const reviewed = requestScope.safeParse(await request.json().catch(() => null));
  if (!reviewed.success) return reject("INVALID_REQUEST", "Open the refund in this workspace before checking it.", 400);
  const { paymentId, refundId } = path.data;
  const { organizationId, expectedActorId } = reviewed.data;

  try {
    const supabase = await createClient();
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError || !auth.user) return reject("AUTHENTICATION_REQUIRED", "Sign in to check this recorded refund.", 401);
    if (auth.user.id !== expectedActorId || await getActiveOrganizationId() !== organizationId) {
      return reject("REVIEW_SCOPE_CHANGED", "The signed-in account or workspace changed. Reopen the payment before continuing.", 409);
    }

    const admin = createAdminClient();
    const scope = {
      p_organization_id: organizationId, p_payment_id: paymentId, p_refund_id: refundId, p_actor_user_id: auth.user.id,
    };
    const { data, error } = await admin.rpc("get_provider_refund_reconciliation_context", scope);
    if (error) return databaseRejection(error);
    const context = refundContextScope.safeParse(data);
    if (!context.success || context.data.organizationId !== organizationId || context.data.actorUserId !== auth.user.id
      || context.data.paymentId !== paymentId || context.data.refundId !== refundId) return unavailable();
    if (context.data.refundStatus !== "requested" && context.data.refundStatus !== "pending") {
      return receipt(data, paymentId, refundId);
    }

    const lookup = unresolvedContext.safeParse(data);
    if (!lookup.success) return unavailable();
    const { amountMinor, currencyCode, providerAccountId, providerChargeId, providerRefundId } = lookup.data;
    const provider = await inspectExistingDirectChargeRefund({
      organizationId, paymentId, refundId, amountMinor, currencyCode, providerAccountId, providerChargeId, providerRefundId,
    });
    if (!provider || !providerReference.safeParse(provider.providerRefundId).success
      || (providerRefundId && provider.providerRefundId !== providerRefundId)) return unconfirmed();

    const { data: confirmed, error: confirmationError } = await admin.rpc("reconcile_existing_provider_refund", {
      ...scope,
      p_provider_account_id: providerAccountId,
      p_provider_charge_id: providerChargeId,
      p_provider_refund_id: provider.providerRefundId,
      p_provider_status: provider.providerStatus,
      p_failure_code: provider.providerStatus === "failed" ? provider.failureCode ?? "provider_refund_failed" : null,
      p_failure_detail: provider.failureDetail,
      p_provider_created_at: provider.providerCreatedAt,
    });
    return confirmationError ? databaseRejection(confirmationError) : receipt(confirmed, paymentId, refundId);
  } catch {
    return unavailable();
  }
}
