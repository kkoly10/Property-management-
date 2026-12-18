import Link from "next/link";
import { authLanguageSwitchPath, type AuthEntryLocale, type AuthEntryRoute } from "@/lib/auth/entry-locale";

export function AuthLanguageLink({ route, locale, options }: {
  route: AuthEntryRoute;
  locale: AuthEntryLocale;
  options?: Parameters<typeof authLanguageSwitchPath>[2];
}) {
  const alternative = locale === "es-MX" ? "en-US" : "es-MX";
  // No prefetch: choosing a language is recorded by the request the click makes (see entry-locale-cookie).
  return <Link href={authLanguageSwitchPath(route, alternative, options)} prefetch={false} lang={alternative} hrefLang={alternative}
    className="inline-flex min-h-10 items-center text-sm font-semibold text-primary underline underline-offset-4">
    {alternative === "es-MX" ? "Español" : "English"}
  </Link>;
}
