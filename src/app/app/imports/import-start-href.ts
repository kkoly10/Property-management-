import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

export function importStartHref(
  locale: AuthEntryLocale, filters: { afterId?: string; sourceDocumentId?: string } = {},
): string {
  const search = new URLSearchParams();
  if (locale === "es-MX") search.set("lang", locale);
  if (filters.afterId) search.set("after", `eligible.${filters.afterId}`);
  if (filters.sourceDocumentId) search.set("sourceDocumentId", filters.sourceDocumentId);
  return search.size ? `/app/imports/new?${search}` : "/app/imports/new";
}
