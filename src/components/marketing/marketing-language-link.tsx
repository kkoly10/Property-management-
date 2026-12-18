"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { authEntryQueryLocale } from "@/lib/auth/entry-locale";

const LOCALIZED_PAGES = new Set(["/pricing", "/landlords"]);

/**
 * The language switch for the two marketing pages that have Spanish copy. The proxy remembers the
 * last explicit `lang`, so English is chosen with an explicit `lang=en-US`; leaving it off would bring
 * the remembered Spanish choice back. Every other query parameter (country, period, path) is kept.
 */
function ScopedLanguageLink({ className }: { className?: string }) {
  const pathname = usePathname();
  const query = useSearchParams();
  if (!pathname || !LOCALIZED_PAGES.has(pathname)) return null;
  const alternative = query && authEntryQueryLocale(query) === "es-MX" ? "en-US" : "es-MX";
  const next = new URLSearchParams(query ?? undefined);
  next.set("lang", alternative);
  return (
    <Link href={`${pathname}?${next}`} lang={alternative} hrefLang={alternative} className={className}>
      {alternative === "es-MX" ? "Español" : "English"}
    </Link>
  );
}

export function MarketingLanguageLink({ className }: { className?: string }) {
  return (
    <Suspense fallback={null}>
      <ScopedLanguageLink className={className} />
    </Suspense>
  );
}
