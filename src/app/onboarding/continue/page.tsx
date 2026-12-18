import Link from "next/link";
import { redirect } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { authEntryLocale, onboardingEntryPath, pricingReviewPath } from "@/lib/auth/entry-locale";
import { customerPathFrom, signupIntentIdFrom } from "@/lib/marketing/acquisition";
import { setupPricingLabel, WORKSPACE_SETUP_COPY, workspaceHomePath } from "@/lib/organization/onboarding-copy";
import { getSetupOrganization, getSignupPricingIntent } from "@/lib/organization/setup";
import { localizedTitle } from "@/components/auth/page-title";

export const dynamic = "force-dynamic";

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  return localizedTitle({ "en-US": "Continue setting up", "es-MX": "Continúa la configuración" }, searchParams);
}

export default async function ContinueSignupPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [params, context] = await Promise.all([searchParams, getSetupOrganization()]);
  const locale = authEntryLocale(params.lang);
  const copy = WORKSPACE_SETUP_COPY[locale];
  const professionalSignIn = params.path === "property_manager" && params.entry === "sign-in" && params.intent === undefined;
  const intentId = signupIntentIdFrom(params.intent);
  const intent = intentId ? await getSignupPricingIntent(intentId) : null;
  const requestedPath = customerPathFrom(params.path);
  const path = intent?.customerPath ?? requestedPath ?? "property_manager";
  const selfManaging = path === "self_managing";
  const createParams = new URLSearchParams({ path });
  if (intent) createParams.set("intent", intent.id);
  if (locale === "es-MX") createParams.set("lang", locale);
  const createPath = `/onboarding/organization?${createParams}`;
  const workspacesPath = selfManaging ? onboardingEntryPath("/onboarding/landlord", locale) ?? "/onboarding/landlord" : workspaceHomePath(locale);

  if (intent?.organizationId || ((intent || professionalSignIn) && context.state === "none")) redirect(createPath);
  if (professionalSignIn && context.state !== "error") redirect(workspaceHomePath(locale));

  return (
    <Card lang={locale}>
      <CardHeader>
        <CardTitle className="text-2xl">{professionalSignIn ? copy.loadError : copy.continueHeading}</CardTitle>
        <CardDescription>
          {intent
            ? `${copy.planPreference} ${setupPricingLabel(locale, intent.pricing)}. ${copy.trialLead}`
            : professionalSignIn ? copy.loadRecovery : copy.missingPreference}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-3">
        {context.state === "active" || context.state === "unselected" || context.state === "revoked" ? (
          <>
            <Button asChild><Link href={workspacesPath}>{copy.openWorkspaces}</Link></Button>
            {intent ? <Button variant="outline" asChild><Link href={createPath}>{copy.separateWorkspace}</Link></Button> : null}
          </>
        ) : context.state === "none" ? (
          <Button asChild><Link href={createPath}>{copy.createWorkspace}</Link></Button>
        ) : null}
        {!intent && !professionalSignIn ? (
          <Button variant="outline" asChild><Link href={pricingReviewPath(locale, requestedPath)}>{copy.reviewPricing}</Link></Button>
        ) : null}
      </CardContent>
    </Card>
  );
}
