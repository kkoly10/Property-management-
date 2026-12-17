import "server-only";

import Stripe from "stripe";
import { buildDirectChargeCheckoutRequest, type DirectChargeCheckoutInput } from "@/lib/stripe/checkout";
import { buildDirectChargeRefundRequest, hasExactDirectChargeRefundScope, inspectStripeRefund,
  isStripeRefundReference, normalizeStripeRefundStatus, type DirectChargeRefundInput,
  type DirectChargeRefundInspectionInput, type StripeRefundInspection } from "@/lib/stripe/refund";
import { listStripePayoutBalanceTransactions, sanitizeStripePayout } from "@/lib/stripe/settlement";
import { snapshotStripeAccount } from "@/lib/stripe/snapshot";

let client: Stripe | null = null;

export class StripeConnectConfigurationError extends Error {}
export class StripeRefundDefinitiveError extends Error {
  constructor(public readonly code: string, message: string) { super(message); }
}

function stripeConnectSecretKey() {
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
  return secretKey && !secretKey.includes("replace_me") ? secretKey : null;
}

export function hasStripeConnectConfiguration() {
  return stripeConnectSecretKey() !== null;
}

function getStripeClient() {
  const secretKey = stripeConnectSecretKey();
  if (!secretKey) {
    throw new StripeConnectConfigurationError("STRIPE_SECRET_KEY is not configured.");
  }
  client ??= new Stripe(secretKey, { appInfo: { name: "Crecy", version: "0.1.0" } });
  return client;
}

export async function getOrCreateStandardAccount(input: {
  organizationId: string;
  operatingEntityId: string;
  entityDisplayName: string;
  countryCode: string;
  existingProviderAccountId?: string | null;
}) {
  const stripe = getStripeClient();
  const account = input.existingProviderAccountId
    ? await stripe.accounts.retrieve(input.existingProviderAccountId)
    : await stripe.accounts.create({
        type: "standard",
        country: input.countryCode,
        business_profile: { name: input.entityDisplayName },
        metadata: {
          crecy_organization_id: input.organizationId,
          crecy_operating_entity_id: input.operatingEntityId,
        },
      }, { idempotencyKey: `crecy-connect-account:${input.organizationId}:${input.operatingEntityId}` });

  if ("deleted" in account && account.deleted) throw new Error("The connected Stripe account is unavailable.");
  if (account.type !== "standard") throw new Error("The Stripe account does not use the required Standard configuration.");
  return snapshotStripeAccount(account);
}

export async function retrieveStandardAccountSnapshot(providerAccountId: string) {
  const account = await getStripeClient().accounts.retrieve(providerAccountId);
  if (("deleted" in account && account.deleted) || account.id !== providerAccountId || account.type !== "standard") {
    throw new Error("The registered Standard Stripe account is unavailable.");
  }
  return snapshotStripeAccount(account);
}

export async function createStandardAccountOnboardingLink(input: {
  providerAccountId: string;
  returnUrl: string;
  refreshUrl: string;
  idempotencyKey: string;
}) {
  const link = await getStripeClient().accountLinks.create({
    account: input.providerAccountId,
    type: "account_onboarding",
    return_url: input.returnUrl,
    refresh_url: input.refreshUrl,
    collection_options: { fields: "currently_due" },
  }, { idempotencyKey: `crecy-connect-link:${input.idempotencyKey}` });

  return { url: link.url, expiresAt: new Date(link.expires_at * 1000).toISOString() };
}

export async function createDirectChargeCheckoutSession(input: DirectChargeCheckoutInput) {
  const { params, options } = buildDirectChargeCheckoutRequest(input);
  const session = await getStripeClient().checkout.sessions.create(params, options);

  if (!session.url) throw new Error("Stripe did not return a hosted Checkout URL.");
  const paymentIntentId = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null;
  return {
    providerCheckoutSessionId: session.id,
    providerPaymentIntentId: paymentIntentId,
    providerStatus: session.status ?? "open",
    checkoutUrl: session.url,
    expiresAt: new Date(session.expires_at * 1000).toISOString(),
  };
}

export async function createDirectChargeRefund(input: DirectChargeRefundInput) {
  const { params, options } = buildDirectChargeRefundRequest(input);
  try {
    const refund = await getStripeClient().refunds.create(params, options);
    return {
      providerRefundId: refund.id,
      providerStatus: normalizeStripeRefundStatus(refund.status),
      failureCode: refund.failure_reason ?? null,
      failureDetail: refund.failure_reason ? `Stripe refund failed: ${refund.failure_reason}` : null,
      providerCreatedAt: new Date(refund.created * 1000).toISOString(),
    };
  } catch (error) {
    const stripeError = error as Stripe.errors.StripeError;
    if (stripeError?.type === "StripeCardError" || stripeError?.type === "StripeInvalidRequestError") {
      throw new StripeRefundDefinitiveError(stripeError.code ?? stripeError.type, stripeError.message);
    }
    throw error;
  }
}

export async function inspectExistingDirectChargeRefund(input: DirectChargeRefundInspectionInput): Promise<StripeRefundInspection | null> {
  if (!/^acct_[A-Za-z0-9_]{1,250}$/.test(input.providerAccountId) || !input.providerChargeId.trim()) return null;
  const { refunds } = getStripeClient();
  const options: Stripe.RequestOptions = { stripeAccount: input.providerAccountId, timeout: 5_000, maxNetworkRetries: 0 };
  if (input.providerRefundId !== null) {
    const refund = await refunds.retrieve(input.providerRefundId, {}, options).catch((error: unknown) => {
      const stripeError = error as Stripe.errors.StripeError | null;
      if (stripeError?.type === "StripeInvalidRequestError" && stripeError.statusCode === 404 && stripeError.code === "resource_missing") return null;
      throw error;
    });
    return refund?.id === input.providerRefundId && hasExactDirectChargeRefundScope(refund, input) ? inspectStripeRefund(refund) : null;
  }

  const limit = 100;
  const seen = new Set<string>();
  let startingAfter: string | undefined;
  let match: StripeRefundInspection | null = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const page = await refunds.list({ charge: input.providerChargeId, limit, starting_after: startingAfter }, options);
    if (page?.object !== "list" || typeof page.has_more !== "boolean" || !Array.isArray(page.data) || page.data.length > limit) return null;
    if (!page.data.length && (page.has_more || startingAfter)) return null;
    for (const refund of page.data) {
      if (!isStripeRefundReference(refund) || seen.has(refund.id)) return null;
      seen.add(refund.id);
      if (!hasExactDirectChargeRefundScope(refund, input)) continue;
      if (match) return null;
      match = inspectStripeRefund(refund);
      if (!match) return null;
    }
    if (!page.has_more) return match;
    startingAfter = page.data.at(-1)?.id;
  }
  return null;
}

export async function importStripeSettlementEvent(
  payout: Stripe.Payout,
  providerAccountId: string,
  includeItems: boolean,
) {
  const items = includeItems && payout.automatic
    ? await listStripePayoutBalanceTransactions(getStripeClient(), providerAccountId, payout.id)
    : [];
  return sanitizeStripePayout(payout, items);
}
