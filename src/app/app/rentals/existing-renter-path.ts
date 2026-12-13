import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

type LeaseSelector = { setupId?: string; applicationId?: string; new?: "1" };

export function rentalDetailsPath(unitId: string, locale: AuthEntryLocale) {
  return `/app/rentals/${unitId}${locale === "es-MX" ? "?lang=es-MX" : ""}`;
}

export function rentalLeaseSetupPath(unitId: string, locale: AuthEntryLocale, selector: LeaseSelector = {}) {
  const search = new URLSearchParams();
  if (selector.setupId) search.set("setupId", selector.setupId);
  if (selector.applicationId) search.set("applicationId", selector.applicationId);
  if (selector.new) search.set("new", selector.new);
  if (locale === "es-MX") search.set("lang", locale);
  return `/app/rentals/${unitId}/setup${search.size ? `?${search}` : ""}`;
}

export function rentalLeaseHistoryPath(unitId: string, locale: AuthEntryLocale, afterId?: string) {
  const search = new URLSearchParams();
  if (afterId) {
    search.set("view", "history");
    search.set("after", `history.${afterId}`);
  }
  if (locale === "es-MX") search.set("lang", locale);
  return `/app/rentals/${unitId}/setup/history${search.size ? `?${search}` : ""}`;
}
