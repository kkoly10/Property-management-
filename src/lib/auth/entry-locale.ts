import { safeRedirectPath } from "./redirect";

export type AuthEntryLocale = "en-US" | "es-MX";
export type AuthEntryRoute = "/login" | "/forgot-password" | "/reset-password";

export function authEntryLocale(value: unknown): AuthEntryLocale {
  return value === "es-MX" ? "es-MX" : "en-US";
}

export function authEntryPath(route: AuthEntryRoute, locale: AuthEntryLocale, options: {
  next?: string; auth_error?: string; password_reset?: string; session_notice?: string;
} = {}) {
  const search = new URLSearchParams();
  const next = safeRedirectPath(options.next, "");
  if (next) search.set("next", next);
  for (const flag of ["auth_error", "password_reset", "session_notice"] as const) {
    if (options[flag] === "1") search.set(flag, "1");
  }
  if (locale === "es-MX") search.set("lang", locale);
  return search.size ? `${route}?${search}` : route;
}
