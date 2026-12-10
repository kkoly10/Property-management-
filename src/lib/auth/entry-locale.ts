import { safeRedirectPath } from "./redirect";
import { customerPathFrom, signupIntentIdFrom, signupPath, signupResumePath, type CustomerPath, type PricingIntent } from "@/lib/marketing/acquisition";
import type { HostKind } from "@/lib/runtime/host";

export type AuthEntryLocale = "en-US" | "es-MX";
export type AuthEntryRoute = "/login" | "/forgot-password" | "/reset-password" | "/signup";
export const professionalSignupSignInPath = "/onboarding/continue?path=property_manager&entry=sign-in";

export function signupSignInNext(path: CustomerPath | null, pricing: PricingIntent | null, intent?: string | null) {
  const intentId = signupIntentIdFrom(intent);
  if (path && pricing && intentId) return signupResumePath(intentId, path);
  if (path === "self_managing") return "/onboarding/landlord";
  return path === "property_manager" && !pricing ? professionalSignupSignInPath : undefined;
}

export function authEntryLocale(value: unknown): AuthEntryLocale {
  return value === "es-MX" ? "es-MX" : "en-US";
}

export function pricingReviewPath(locale: AuthEntryLocale, path: CustomerPath | null, pricing?: Pick<PricingIntent, "country" | "period">) {
  const search = new URLSearchParams(pricing && { country: pricing.country, period: pricing.period });
  if (path) search.set("path", path);
  if (locale === "es-MX") search.set("lang", locale);
  return search.size ? `/pricing?${search}` : "/pricing";
}

function singleQueryValue(search: URLSearchParams, name: string) {
  const values = search.getAll(name);
  return values.length === 1 ? values[0] : undefined;
}

export function authEntryQueryLocale(search: URLSearchParams) {
  return authEntryLocale(singleQueryValue(search, "lang"));
}

export function onboardingEntryPath(next: string, locale: AuthEntryLocale): string | null {
  const safe = safeRedirectPath(next, "");
  const pathname = safe.split(/[?#]/, 1)[0];
  if (pathname === "/onboarding/entity" || pathname === "/onboarding/property" || pathname === "/app/rentals/new") {
    return locale === "es-MX" ? `${pathname}?lang=es-MX` : pathname;
  }
  if (pathname !== "/onboarding/continue" && pathname !== "/onboarding/landlord" && pathname !== "/onboarding/organization") return null;

  const input = new URL(safe, "https://crecy.invalid").searchParams;
  const intent = signupIntentIdFrom(singleQueryValue(input, "intent"));
  const path = customerPathFrom(singleQueryValue(input, "path"));
  const search = new URLSearchParams();
  // Keep canonical parameter order for existing resume links and bookmarks.
  if (pathname === "/onboarding/continue" && intent) search.set("intent", intent);
  if (path && pathname !== "/onboarding/landlord") search.set("path", path);
  if (pathname !== "/onboarding/continue" && intent) search.set("intent", intent);
  if (pathname === "/onboarding/continue" && path === "property_manager" && !input.has("intent")
    && singleQueryValue(input, "entry") === "sign-in") search.set("entry", "sign-in");
  if (locale === "es-MX") search.set("lang", locale);
  return search.size ? `${pathname}?${search}` : pathname;
}

export function recoverySetupPath(input: unknown, host: HostKind): string | undefined {
  // The reset proof and the setup claim are verified separately from this return path.
  if (host !== "app" && host !== "development") return undefined;
  const next = Array.isArray(input) && input.length === 1 ? input[0] : input;
  return typeof next === "string" ? onboardingEntryPath(next, "en-US") ?? undefined : undefined;
}

export function isDirectSignupRetryPath(next: unknown): boolean {
  return next === "/onboarding/landlord" || next === "/onboarding/organization";
}

export function authEntryPath(route: AuthEntryRoute, locale: AuthEntryLocale, options: {
  next?: string; auth_error?: string; password_reset?: string; session_notice?: string; signup_retry?: string;
  signup?: { path: CustomerPath | null; pricing: PricingIntent | null; checkEmail?: boolean; intent?: string | null };
} = {}) {
  if (route === "/signup") {
    const signup = options.signup;
    const path = signupPath(signup?.path ?? null, signup?.pricing ?? null, signup?.checkEmail, signupIntentIdFrom(signup?.intent));
    const search = new URLSearchParams(path.slice(route.length));
    if (options.auth_error === "1") search.set("auth_error", "1");
    if (locale === "es-MX") search.set("lang", locale);
    return search.size ? `${route}?${search}` : route;
  }
  const search = new URLSearchParams();
  const next = safeRedirectPath(options.next, "");
  if (next) search.set("next", next);
  for (const flag of ["auth_error", "password_reset", "session_notice"] as const) {
    if (options[flag] === "1") search.set(flag, "1");
  }
  if (route === "/login" && options.auth_error === "1" && options.signup_retry === "1" && isDirectSignupRetryPath(next)) {
    search.set("signup_retry", "1");
  }
  if (locale === "es-MX") search.set("lang", locale);
  return search.size ? `${route}?${search}` : route;
}
