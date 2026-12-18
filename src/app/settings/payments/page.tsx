import Link from "next/link";
import { ArrowLeft, Landmark, ShieldCheck } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getPaymentConnectionWorkspace } from "@/lib/data/payment-connections";
import { PaymentConnectionPanel } from "./payment-connection-panel";
import { PAYMENT_SETTINGS_COPY } from "./payment-settings-copy";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { workspaceHomePath } from "@/lib/organization/onboarding-copy";
import { parsePaymentSetupScope, paymentSetupHref } from "@/lib/organization/payment-setup";
import { redirect } from "next/navigation";
import { hasStripeConnectConfiguration } from "@/lib/stripe/connect";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";

async function verifiedActorId() {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.getUser();
    return error ? null : data.user?.id ?? null;
  } catch {
    return null;
  }
}

type QueryValue = string | string[];

export const metadata: Metadata = { title: "Rent payments" };

export default async function PaymentSettingsPage({ searchParams }: {
  searchParams: Promise<{ workspace?: QueryValue; entity?: QueryValue; lang?: QueryValue; stripe?: QueryValue }>;
}) {
  const params = await searchParams;
  const scope = parsePaymentSetupScope(params);
  const locale = scope.mode === "none" ? "en-US" : authEntryLocale(params.lang);
  const copy = PAYMENT_SETTINGS_COPY[locale];
  const dashboardHref = workspaceHomePath(locale);
  const stripeReturn: "return" | "refresh" | undefined = params.stripe === "return" || params.stripe === "refresh" ? params.stripe : undefined;
  const organizationId = scope.mode === "invalid" ? null : await getActiveOrganizationId();
  // These routes sit outside the operator layout, so they carry no switcher and no context notice.
  // Without a selection there is nothing to show and no way to choose from here — send the operator to
  // the shell, which is where the picker lives. (Preview mode has no context and renders sample data.)
  if ((scope.mode === "exact" && organizationId !== scope.organizationId)
    || (scope.mode === "none" && !organizationId && getPublicSupabaseConfig())) redirect(dashboardHref);

  const workspace = scope.mode === "invalid" ? null : await getPaymentConnectionWorkspace(organizationId);
  const exactItem = scope.mode === "exact" && workspace?.mode === "ready" ? workspace.items.find((item) =>
    item.organizationId === scope.organizationId && item.operatingEntityId === scope.operatingEntityId) : undefined;
  const stripeAvailable = exactItem ? hasStripeConnectConfiguration() : false;
  const expectedActorId = stripeAvailable ? await verifiedActorId() : null;
  const guidedReadFailed = scope.mode === "exact" && (workspace?.mode === "error" || (stripeAvailable && !expectedActorId));
  const guidedConnection = scope.mode === "exact" && exactItem && !guidedReadFailed
    ? { ...scope, locale, expectedActorId, stripeReturn } : undefined;

  return (
    <main lang={locale} className="min-h-screen gutter-5 py-5 lg:gutter-8 lg:py-10"><div className="mx-auto max-w-4xl space-y-6">
      <Button variant="ghost" asChild><Link href={dashboardHref}><ArrowLeft aria-hidden="true" className="h-4 w-4" />{copy.back}</Link></Button>
      <div><p className="text-sm font-semibold text-primary">{copy.settings}</p><h1 className="mt-1 text-3xl font-semibold tracking-[-0.035em]">{copy.heading}</h1><p className="mt-2 text-muted-foreground">{copy.lead}</p></div>
      <Alert variant="info"><ShieldCheck aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.directTitle}</AlertTitle><AlertDescription>{copy.directHelp}</AlertDescription></Alert>
      {scope.mode === "exact" && guidedReadFailed ? <Alert variant="destructive"><AlertTitle>{copy.readUnavailable}</AlertTitle><AlertDescription>
        <a className="underline" href={paymentSetupHref(scope, locale, stripeReturn)}>{copy.retry}</a>
      </AlertDescription></Alert> : scope.mode !== "none" && !guidedConnection ? <Alert variant="warning"><AlertTitle>{copy.scopeUnavailable}</AlertTitle><AlertDescription>{copy.scopeHelp}</AlertDescription></Alert> : null}
      {scope.mode === "none" && workspace?.mode === "error" ? <Alert variant="destructive"><AlertTitle>{copy.readUnavailable}</AlertTitle><AlertDescription>Try again shortly. Support reference: {workspace.requestId}</AlertDescription></Alert> : null}
      {guidedConnection && !stripeAvailable ? <Alert variant="warning"><AlertTitle>{copy.providerUnavailable}</AlertTitle><AlertDescription>{copy.providerHelp}</AlertDescription></Alert> : null}
      {workspace && (scope.mode === "none" || (guidedConnection && exactItem)) ? (
        <Card><CardHeader className="flex-row items-start gap-4 border-b"><span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-secondary text-secondary-foreground"><Landmark aria-hidden="true" className="h-6 w-6" /></span><div><CardTitle>Stripe Connect</CardTitle><CardDescription>{copy.stripeHelp}</CardDescription></div></CardHeader><CardContent className="pt-6">
          <PaymentConnectionPanel key={guidedConnection ? `${guidedConnection.organizationId}/${guidedConnection.operatingEntityId}/${expectedActorId}` : "ordinary"}
            items={exactItem ? [exactItem] : workspace.items} authenticatorLevel={workspace.authenticatorLevel} setupMode={workspace.mode === "setup"} guided={guidedConnection} />
        </CardContent></Card>
      ) : null}
      {scope.mode === "none" && organizationId ? <Link href="/settings/organization-closure" className="inline-block text-sm font-medium text-primary hover:underline">Organization closure readiness</Link> : null}
    </div></main>
  );
}
