import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { safeRedirectPath } from "@/lib/auth/redirect";
import { securitySettingsLocale, SESSION_SETTINGS_PATH } from "@/lib/auth/session-settings-path";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { mfaCopy } from "../security-copy";
import { MfaSetup } from "./mfa-setup";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Two-step verification" };

export default async function MfaSettingsPage({ searchParams }: { searchParams: Promise<{ returnTo?: string; lang?: string | string[] }> }) {
  const query = await searchParams;
  const returnTo = safeRedirectPath(query.returnTo, "/settings");
  const requireChallenge = new URL(returnTo, "https://crecy.invalid").pathname === SESSION_SETTINGS_PATH;
  const configured = Boolean(getPublicSupabaseConfig());
  const locale = securitySettingsLocale(query.lang, returnTo);
  const copy = mfaCopy[locale];
  return <main lang={locale} className="min-h-screen gutter-5 py-5 lg:gutter-8 lg:py-10"><div className="mx-auto max-w-xl space-y-6">
    <Button variant="ghost" asChild><Link href={returnTo}><ArrowLeft aria-hidden="true" className="h-4 w-4" />{copy.back}</Link></Button>
    <Card>
      <CardHeader><CardTitle>{copy.heading}</CardTitle><CardDescription>{copy.description}</CardDescription></CardHeader>
      <CardContent>
        {configured ? <MfaSetup key={returnTo} returnTo={returnTo} requireChallenge={requireChallenge} locale={locale} />
          : <Alert variant="info"><AlertTitle>{copy.setupRequired}</AlertTitle><AlertDescription>{copy.configure}</AlertDescription></Alert>}
      </CardContent>
    </Card>
  </div></main>;
}
