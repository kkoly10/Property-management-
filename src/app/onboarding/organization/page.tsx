import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { OrganizationForm } from "@/app/onboarding/organization/organization-form";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { resolveOrganizationConsent, requiresPublishedLegalDocuments } from "@/lib/legal/registry";
import { getSignupPricingIntent, getOrganizationSetupDraft } from "@/lib/organization/setup";
import { setupPricingLabel, WORKSPACE_SETUP_COPY } from "@/lib/organization/onboarding-copy";
import { ClaimedOrganizationForm } from "./claimed-organization-form";

export const dynamic = "force-dynamic";

export default async function OrganizationOnboardingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Resolved here so the form shows the SAME artifacts the action will bind consent to, and so the
  // version travels with the submission.
  const consent = resolveOrganizationConsent({ requirePublished: requiresPublishedLegalDocuments() });
  const params = await searchParams;
  const locale = authEntryLocale(params.lang);
  const copy = WORKSPACE_SETUP_COPY[locale];
  const intent = await getSignupPricingIntent(params.intent);
  const customerPath = intent?.customerPath ?? (params.path === "self_managing" ? "self_managing" : "property_manager");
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
        ) : params.intent ? (
          <p className="text-sm text-muted-foreground">{copy.expiredPreference}</p>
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
          consentDocuments={consent.ok ? consent.binding.documents.map((document) => ({
            code: document.code,
            title: document.title,
            locale: document.locale,
            version: document.version,
            effectiveDate: document.effectiveDate,
            route: document.route,
            state: document.state,
          })) : []}
          consentVersion={consent.ok ? consent.binding.version : null}
          consentBlockedReason={consent.ok ? null : consent.reason}
        />}
      </CardContent>
    </Card>
  );
}
