import { Badge } from "@/components/ui/badge";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { OrganizationForm } from "@/app/onboarding/organization/organization-form";
import { resolveOrganizationConsent, requiresPublishedLegalDocuments } from "@/lib/legal/registry";
import { growthTrialLabel } from "@/lib/billing/trial";
import { getSignupPricingIntent, getOrganizationSetupDraft } from "@/lib/organization/setup";
import { PLAN_LABELS, PRICE_BOOKS } from "@/lib/marketing/pricing";

export const dynamic = "force-dynamic";

export default async function OrganizationOnboardingPage({
  searchParams,
}: {
  searchParams: Promise<{ path?: string; intent?: string }>;
}) {
  // Resolved here so the form shows the SAME artifacts the action will bind consent to, and so the
  // version travels with the submission.
  const consent = resolveOrganizationConsent({ requirePublished: requiresPublishedLegalDocuments() });
  const params = await searchParams;
  const intent = await getSignupPricingIntent(params.intent);
  const customerPath = intent?.customerPath ?? (params.path === "self_managing" ? "self_managing" : "property_manager");
  const selfManaging = customerPath === "self_managing";
  const draft = intent?.organizationId ? null : await getOrganizationSetupDraft(customerPath, intent?.id);

  return (
    <Card>
      <CardHeader className="border-b">
        <div className="mb-2"><Badge variant="info">Growth trial · {growthTrialLabel}</Badge></div>
        <CardTitle className="text-2xl">{selfManaging ? "Create your rental workspace" : "Create your workspace"}</CardTitle>
        <CardDescription>
          {selfManaging
            ? "Keep the rental you manage yourself separate from any professional property-management work."
            : "Set the operating defaults your team will see. You can add more countries, entities, and books later."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6 pt-6">
        {intent ? (
          <p className="text-sm text-muted-foreground">
            Plan preference {PLAN_LABELS[intent.pricing.plan]} · {PRICE_BOOKS[intent.pricing.country].label} · {intent.pricing.period}.
            Your new workspace starts on the Growth trial.
          </p>
        ) : params.intent ? (
          <p className="text-sm text-muted-foreground">The selected pricing preference expired or is unavailable. You can choose a plan after creating your workspace.</p>
        ) : null}
        {intent?.organizationId ? (
          <p className="text-sm">
            This signup already created a workspace. <Link href="/app" className="font-semibold text-primary underline underline-offset-4">Open your workspaces</Link> to continue.
          </p>
        ) : <OrganizationForm
          initialCustomerPath={customerPath}
          initialCountry={intent?.pricing.country}
          signupIntentId={intent?.id}
          idempotencyKey={draft?.operationKey ?? intent?.id ?? crypto.randomUUID()}
          savedDraft={draft ?? undefined}
          consentDocuments={consent.ok ? consent.binding.documents.map((document) => ({
            code: document.code,
            title: document.title,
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
