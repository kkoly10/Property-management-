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

export function pricingIntentFrom(plan: unknown, country: unknown, period: unknown): PricingIntent | null {
  const matchedPlan = PLAN_ORDER.find((candidate) => candidate === plan);
  if (!matchedPlan || (country !== "US" && country !== "CA" && country !== "MX")
    || (period !== "monthly" && period !== "annual")) return null;
  return { plan: matchedPlan, country, period };
}

export function signupPath(path: CustomerPath | null, pricing: PricingIntent | null, checkEmail = false) {
  const params = new URLSearchParams();
  if (checkEmail) params.set("check_email", "1");
  if (path) params.set("path", path);
  if (pricing) {
    params.set("plan", pricing.plan);
    params.set("country", pricing.country);
    params.set("period", pricing.period);
  }
  return params.size ? `/signup?${params}` : "/signup";
}
