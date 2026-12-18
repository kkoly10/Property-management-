import type { Metadata } from "next";
import { authEntryLocale } from "@/lib/auth/entry-locale";

type TitleProps = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * A page's browser-tab title in the language the page renders: `?lang=es-MX` gives the Spanish title,
 * anything else the English one. The root layout's template adds " · Crecy" (or " · Crecy Living").
 *
 *   export const generateMetadata = localizedTitle("Payments", "Pagos");
 */
export function localizedTitle(english: string, spanish: string) {
  return async function generateMetadata({ searchParams }: TitleProps): Promise<Metadata> {
    const { lang } = await searchParams;
    const locale = authEntryLocale(Array.isArray(lang) && lang.length === 1 ? lang[0] : lang);
    return { title: locale === "es-MX" ? spanish : english };
  };
}
