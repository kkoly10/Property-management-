import Link from "next/link";
import { AuthLanguageLink } from "@/components/auth/auth-language-link";
import { AUTH_ENTRY_COPY } from "@/lib/auth/entry-copy";
import { authEntryLocale, authEntryPath } from "@/lib/auth/entry-locale";
import { ForgotPasswordForm } from "./forms";

export default async function ForgotPasswordPage({ searchParams }: { searchParams: Promise<{ lang?: string; next?: string }> }) {
  const { lang, next } = await searchParams;
  const locale = authEntryLocale(lang);
  const copy = AUTH_ENTRY_COPY[locale];
  return (
    <div lang={locale} className="w-full max-w-md">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <h1 className="text-2xl font-semibold">{copy.resetPassword}</h1>
        <AuthLanguageLink route="/forgot-password" locale={locale} options={{ next }} />
      </div>
      <p className="mt-2 text-sm text-muted-foreground">{copy.enterRecoveryEmail}</p>
      <ForgotPasswordForm locale={locale} />
      <Link href={authEntryPath("/login", locale, { next })} className="mt-6 inline-block text-sm font-semibold text-primary hover:underline">{copy.backToSignIn}</Link>
    </div>
  );
}
