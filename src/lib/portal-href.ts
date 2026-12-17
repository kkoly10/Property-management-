import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

/** A portal link to an application route without existing search parameters. */
export function portalHref(pathname: string, locale: AuthEntryLocale) {
  return locale === "es-MX" ? `${pathname}?lang=es-MX` : pathname;
}
