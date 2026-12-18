import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { redirect } from "next/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { authEntryPath } from "@/lib/auth/entry-locale";
import { safeRedirectPath } from "@/lib/auth/redirect";
import { getSessionSettings } from "@/lib/auth/session-revocation";
import { securitySettingsLocale, SESSION_SETTINGS_PATH } from "@/lib/auth/session-settings-path";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { sessionCopy } from "../security-copy";
import { RevokeSessionsForm } from "./revoke-sessions-form";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Signed-in devices" };

export default async function AccountSessionsPage({ searchParams }: { searchParams: Promise<{ returnTo?: string; lang?: string | string[] }> }) {
  const query = await searchParams;
  const returnTo = safeRedirectPath(query.returnTo, "/");
  const locale = securitySettingsLocale(query.lang, returnTo);
  const copy = sessionCopy[locale];
  const params = new URLSearchParams({ returnTo });
  if (locale === "es-MX") params.set("lang", locale);
  const sessionPage = `${SESSION_SETTINGS_PATH}?${params}`;
  const verificationHref = `/settings/security/mfa?${new URLSearchParams({ returnTo: sessionPage })}`;
  const session = getPublicSupabaseConfig() ? await getSessionSettings() : { state: "unavailable" } as const;
  if (session.state === "signed_out") redirect(authEntryPath("/login", locale, { next: sessionPage }));

  return <main lang={locale} className="min-h-screen gutter-5 py-5 lg:gutter-8 lg:py-10">
    <div className="mx-auto max-w-xl space-y-6">
      <Button variant="ghost" asChild><Link href={returnTo}><ArrowLeft aria-hidden="true" className="h-4 w-4" />{copy.back}</Link></Button>
      <Card>
        <CardHeader>
          <h1 className="text-xl font-semibold">{copy.heading}</h1>
          <CardDescription>{copy.description}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {session.state === "unavailable" && <Alert variant="destructive">
            <AlertTitle>{copy.unavailable}</AlertTitle>
            <AlertDescription>{copy.refresh}</AlertDescription>
          </Alert>}
          {session.state === "ready" && <>
            {session.email && <p className="text-sm">{copy.account} <strong className="break-all">{session.email}</strong></p>}
            <p className="text-sm text-muted-foreground">{copy.renewal}</p>
            {session.verifiedRecently
              ? <RevokeSessionsForm sessionId={session.sessionId} verificationHref={verificationHref} locale={locale} />
              : <Button asChild><Link href={verificationHref}>{copy.verify}</Link></Button>}
          </>}
        </CardContent>
      </Card>
    </div>
  </main>;
}
