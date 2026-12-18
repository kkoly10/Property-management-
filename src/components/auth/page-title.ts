import type { Metadata } from "next";
import { authEntryLocale, type AuthEntryLocale } from "@/lib/auth/entry-locale";

/**
 * A browser-tab title in the page's language (`?lang=es-MX`, the same rule the page copy uses).
 * Only the page's own words: the root layout's template adds "· Crecy" or "· Crecy Living".
 */
export async function localizedTitle(
  titles: Record<AuthEntryLocale, string>,
  searchParams: Promise<{ lang?: string | string[] | undefined }>,
): Promise<Metadata> {
  return { title: titles[authEntryLocale((await searchParams).lang)] };
}
