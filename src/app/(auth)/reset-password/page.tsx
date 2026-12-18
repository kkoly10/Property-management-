import Link from "next/link";
import { cookies, headers } from "next/headers";
import { AuthLanguageLink } from "@/components/auth/auth-language-link";
import { ResetPasswordForm } from "../forgot-password/forms";
import { AUTH_ENTRY_COPY } from "@/lib/auth/entry-copy";
import { authEntryLocale, authEntryPath, recoverySetupPath } from "@/lib/auth/entry-locale";
import { readPasswordRecovery } from "@/lib/auth/password-recovery";
import { classifyHost } from "@/lib/runtime/host";
import { localizedTitle } from "@/components/auth/page-title";

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  return localizedTitle({ "en-US": "Choose a new password", "es-MX": "Elige una nueva contraseña" }, searchParams);
}

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ lang?: string | string[]; next?: string | string[] }> }) {
  const [params, request, store] = await Promise.all([searchParams, headers(), cookies()]);
  const locale = authEntryLocale(params.lang);
  const copy = AUTH_ENTRY_COPY[locale];
  const challenge = readPasswordRecovery(store);
  const next = recoverySetupPath(params.next, classifyHost(request.get("host")).kind);
  return (
    <div lang={locale} className="w-full max-w-md">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <h1 className="text-2xl font-semibold">{copy.chooseNewPassword}</h1>
        <AuthLanguageLink route="/reset-password" locale={locale} options={{ next }} />
      </div>
      {challenge ? (
        <ResetPasswordForm flowId={challenge.flowId} locale={locale} next={next} />
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">{copy.resetLinkUnavailable}</p>
      )}
      <Link href={authEntryPath("/forgot-password", locale, { next })} className="mt-6 inline-block text-sm font-semibold text-primary hover:underline">{copy.requestNewResetLink}</Link>
    </div>
  );
}
