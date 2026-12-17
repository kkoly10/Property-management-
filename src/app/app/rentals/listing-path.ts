import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

export function rentalListingPath(unitId: string, locale: AuthEntryLocale) {
  return `/app/rentals/${unitId}/listing${locale === "es-MX" ? "?lang=es-MX" : ""}`;
}
