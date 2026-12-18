"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { authEntryLocale } from "@/lib/auth/entry-locale";

export type StageText = { en: string; es: string };

function LocalizedStageText({ text }: { text: StageText }) {
  const spanish = authEntryLocale(useSearchParams().get("lang")) === "es-MX";
  return spanish ? <span lang="es-MX">{text.es}</span> : <>{text.en}</>;
}

/**
 * Text for the desktop panel beside the sign-in, sign-up and password pages.
 *
 * That panel lives in the shared `(auth)` layout, and a layout never receives `searchParams`, so it
 * cannot know the page was opened with `?lang=es-MX`. It rendered English on every Spanish page.
 * Reading the same `lang` parameter the pages read (through `authEntryLocale`, so the rule is
 * identical) keeps the panel in the page's language, and it follows client-side language switches.
 */
export function AuthStageText({ text }: { text: StageText }) {
  return <Suspense fallback={text.en}><LocalizedStageText text={text} /></Suspense>;
}
