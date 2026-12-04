import Link from "next/link";
import { cookies } from "next/headers";
import { AuthLanguageLink } from "@/components/auth/auth-language-link";
import { ResetPasswordForm } from "../forgot-password/forms";
import { AUTH_ENTRY_COPY } from "@/lib/auth/entry-copy";
import { authEntryLocale, authEntryPath } from "@/lib/auth/entry-locale";
import { readPasswordRecovery } from "@/lib/auth/password-recovery";

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ lang?: string }> }) {
  const { lang } = await searchParams;
  const locale = authEntryLocale(lang);
  const copy = AUTH_ENTRY_COPY[locale];
  const challenge = readPasswordRecovery(await cookies());
  return (
    <div lang={locale} className="w-full max-w-md">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <h1 className="text-2xl font-semibold">{copy.chooseNewPassword}</h1>
        <AuthLanguageLink route="/reset-password" locale={locale} />
      </div>
      {challenge ? (
        <ResetPasswordForm flowId={challenge.flowId} locale={locale} />
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">{copy.resetLinkUnavailable}</p>
      )}
      <Link href={authEntryPath("/forgot-password", locale)} className="mt-6 inline-block text-sm font-semibold text-primary hover:underline">{copy.requestNewResetLink}</Link>
    </div>
  );
}
