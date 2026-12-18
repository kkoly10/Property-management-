import Link from "next/link";
import { headers } from "next/headers";
import { AuthLanguageLink } from "@/components/auth/auth-language-link";
import { AUTH_ENTRY_COPY } from "@/lib/auth/entry-copy";
import { authEntryLocale, authEntryPath, recoverySetupPath } from "@/lib/auth/entry-locale";
import { classifyHost } from "@/lib/runtime/host";
import { ForgotPasswordForm } from "./forms";
import { localizedTitle } from "@/components/auth/page-title";

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  return localizedTitle({ "en-US": "Reset your password", "es-MX": "Restablece tu contraseña" }, searchParams);
}

export default async function ForgotPasswordPage({ searchParams }: { searchParams: Promise<{ lang?: string | string[]; next?: string | string[] }> }) {
  const [params, request] = await Promise.all([searchParams, headers()]);
  const locale = authEntryLocale(params.lang);
  const copy = AUTH_ENTRY_COPY[locale];
  const next = typeof params.next === "string" ? params.next : undefined;
  return (
    <div lang={locale} className="w-full max-w-md">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <h1 className="text-2xl font-semibold">{copy.resetPassword}</h1>
        <AuthLanguageLink route="/forgot-password" locale={locale} options={{ next }} />
      </div>
      <p className="mt-2 text-sm text-muted-foreground">{copy.enterRecoveryEmail}</p>
      <ForgotPasswordForm locale={locale} next={recoverySetupPath(next, classifyHost(request.get("host")).kind)} />
      <Link href={authEntryPath("/login", locale, { next })} className="mt-6 inline-block text-sm font-semibold text-primary hover:underline">{copy.backToSignIn}</Link>
    </div>
  );
}
