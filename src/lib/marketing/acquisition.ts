import { PLAN_ORDER, type BillingPeriod, type PlanCode, type PriceBook } from "@/lib/marketing/pricing";

export type CustomerPath = "self_managing" | "property_manager";

export type PricingIntent = {
  plan: PlanCode;
  country: PriceBook;
  period: BillingPeriod;
};

export function customerPathFrom(value: unknown): CustomerPath | null {
  return value === "self_managing" || value === "property_manager" ? value : null;
}

export function priceBookFrom(value: unknown): PriceBook | null {
  return value === "US" || value === "CA" || value === "MX" ? value : null;
}

export function billingPeriodFrom(value: unknown): BillingPeriod | null {
  return value === "monthly" || value === "annual" ? value : null;
}

export function pricingIntentFrom(plan: unknown, country: unknown, period: unknown): PricingIntent | null {
  const matchedPlan = PLAN_ORDER.find((candidate) => candidate === plan);
  const priceBook = priceBookFrom(country);
  const billingPeriod = billingPeriodFrom(period);
  return matchedPlan && priceBook && billingPeriod ? { plan: matchedPlan, country: priceBook, period: billingPeriod } : null;
}

export function signupIntentIdFrom(value: unknown): string | null {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value : null;
}

export function signupResumePath(intentId: string, path: CustomerPath) {
  return `/onboarding/continue?${new URLSearchParams({ intent: intentId, path })}`;
}

export function signupResumeFrom(next: string) {
  const origin = "https://crecy.invalid";
  let destination: URL;
  try {
    destination = new URL(next, origin);
  } catch {
    return null;
  }
  if (destination.origin !== origin || destination.pathname !== "/onboarding/continue") return null;
  const intent = signupIntentIdFrom(destination.searchParams.get("intent"));
  const path = customerPathFrom(destination.searchParams.get("path"));
  return intent && path ? signupResumePath(intent, path) : null;
}

export function signupPath(path: CustomerPath | null, pricing: PricingIntent | null, checkEmail = false, intent?: string | null) {
  const params = new URLSearchParams();
  if (checkEmail) params.set("check_email", "1");
  if (path) params.set("path", path);
  if (pricing) {
    params.set("plan", pricing.plan);
    params.set("country", pricing.country);
    params.set("period", pricing.period);
    if (checkEmail && intent) params.set("intent", intent);
  }
  return params.size ? `/signup?${params}` : "/signup";
}
