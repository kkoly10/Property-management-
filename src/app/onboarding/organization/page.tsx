import Link from "next/link";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { OrganizationForm } from "@/app/onboarding/organization/organization-form";
import { authEntryLocale, onboardingEntryPath, pricingReviewPath } from "@/lib/auth/entry-locale";
import { resolveOrganizationConsent, requiresPublishedLegalDocuments } from "@/lib/legal/registry";
import { customerPathFrom, signupIntentIdFrom } from "@/lib/marketing/acquisition";
import { getSignupPricingIntent, getOrganizationSetupDraft } from "@/lib/organization/setup";
import { setupPricingLabel, workspaceHomePath, WORKSPACE_SETUP_COPY } from "@/lib/organization/onboarding-copy";
import { ClaimedOrganizationForm } from "./claimed-organization-form";
import { organizationConsentReview } from "./consent-review";
import { localizedTitle } from "@/components/auth/page-title";

export const dynamic = "force-dynamic";

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  return localizedTitle({ "en-US": "Create your workspace", "es-MX": "Crea tu espacio de trabajo" }, searchParams);
}

export default async function OrganizationOnboardingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const locale = authEntryLocale(params.lang);
  const copy = WORKSPACE_SETUP_COPY[locale];
  const intentId = signupIntentIdFrom(params.intent);
  const intent = intentId ? await getSignupPricingIntent(intentId).catch(() => null) : null;
  const requestedPath = customerPathFrom(params.path);
  if (params.intent !== undefined && !intent) {
    const unpricedSetup = requestedPath && onboardingEntryPath(`/onboarding/organization?path=${requestedPath}`, locale);
    return (
      <Card lang={locale}>
        <CardHeader className="border-b">
          <CardTitle className="text-2xl">{copy.continueHeading}</CardTitle>
          <CardDescription id="workspace-pricing-unavailable">{unpricedSetup ? copy.expiredPreference : copy.missingPreference}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-3 pt-6">
          <Button asChild><Link href={pricingReviewPath(locale, requestedPath)}>{copy.reviewPricing}</Link></Button>
          {unpricedSetup ? (
            <Button asChild variant="outline">
              <Link href={unpricedSetup} prefetch={false} aria-describedby="workspace-pricing-unavailable">
                {requestedPath === "self_managing" ? copy.createRental : copy.createWorkspace}
              </Link>
            </Button>
          ) : (
            <Button asChild variant="outline"><Link href={workspaceHomePath(locale)}>{copy.openWorkspaces}</Link></Button>
          )}
        </CardContent>
      </Card>
    );
  }

  // Resolve the same artifacts the action will bind consent to before rendering the form.
  const consent = resolveOrganizationConsent({ requirePublished: requiresPublishedLegalDocuments() });
  const customerPath = intent?.customerPath ?? requestedPath ?? "property_manager";
  const selfManaging = customerPath === "self_managing";
  const setup = intent?.organizationId ? null : await getOrganizationSetupDraft(customerPath, intent?.id);
  const draft = setup?.mode === "ready" ? setup.draft : undefined;

  return (
    <Card lang={locale}>
      <CardHeader className="border-b">
        {intent?.organizationId ? <CardTitle className="text-2xl">{copy.claimedPreference}</CardTitle> : <>
          <div className="mb-2"><Badge variant="info">{copy.trialBadge}</Badge></div>
          <CardTitle className="text-2xl">{selfManaging ? copy.createRentalHeading : copy.createWorkspaceHeading}</CardTitle>
          <CardDescription>{selfManaging ? copy.setupLandlordLead : copy.setupProfessionalLead}</CardDescription>
        </>}
      </CardHeader>
      <CardContent className="space-y-6 pt-6">
        {intent ? (
          <p className="text-sm text-muted-foreground">
            {copy.planPreference} {setupPricingLabel(locale, intent.pricing)}. {!intent.organizationId ? copy.trialLead : null}
          </p>
        ) : null}
        {intent?.organizationId ? <ClaimedOrganizationForm intentId={intent.id} locale={locale} /> : setup?.mode === "unavailable" ? (
          <>
            <Alert variant="warning">
              <AlertTitle>{copy.draftUnavailable}</AlertTitle>
              <AlertDescription id="workspace-draft-retry-help">{copy.draftRetryHelp}</AlertDescription>
            </Alert>
            <form method="get" action="/onboarding/organization">
              <input type="hidden" name="path" value={customerPath} />
              {intent ? <input type="hidden" name="intent" value={intent.id} /> : null}
              {locale === "es-MX" ? <input type="hidden" name="lang" value={locale} /> : null}
              <Button type="submit" variant="outline" aria-describedby="workspace-draft-retry-help">{copy.retryDraft}</Button>
            </form>
          </>
        ) : <OrganizationForm
          presentationLocale={locale}
          initialCustomerPath={customerPath}
          initialCountry={intent?.pricing.country}
          signupIntentId={intent?.id}
          idempotencyKey={draft?.operationKey ?? intent?.id ?? crypto.randomUUID()}
          savedDraft={draft}
          consentReview={consent.ok ? organizationConsentReview(consent.binding) : null}
          consentBlockedReason={consent.ok ? null : consent.reason}
        />}
      </CardContent>
    </Card>
  );
}
