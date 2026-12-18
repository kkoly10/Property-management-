import { EntityBookForm } from "@/app/onboarding/entity/entity-book-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getSetupOrganization, getWorkspaceBookDraft, getWorkspaceSetup } from "@/lib/organization/setup";
import { Button } from "@/components/ui/button";
import { authEntryLocale, onboardingEntryPath } from "@/lib/auth/entry-locale";
import { workspaceHomePath } from "@/lib/organization/onboarding-copy";
import Link from "next/link";
import { ENTITY_SETUP_COPY } from "./entity-setup-copy";
import { localizedTitle } from "@/components/auth/page-title";

export const dynamic = "force-dynamic";

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  return localizedTitle({ "en-US": "Business and books", "es-MX": "Negocio y libro contable" }, searchParams);
}

export default async function EntityOnboardingPage({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  const [params, context] = await Promise.all([searchParams, getSetupOrganization()]);
  const locale = authEntryLocale(params.lang);
  const copy = ENTITY_SETUP_COPY[locale];
  const active = context.state === "active" ? context.active : null;
  const setup = active ? await getWorkspaceSetup(active.organizationId, active.customerPath === "self_managing") : null;
  const hasBook = setup?.mode === "ready" && setup.hasBook;
  const draft = active && active.customerPath !== "self_managing" && setup?.mode === "ready" && !setup.hasBook
    ? await getWorkspaceBookDraft(active.organizationId) : null;
  return (
    <Card lang={locale}>
      <CardHeader className="border-b">
        <CardTitle className="text-2xl">{copy.title}</CardTitle>
        <CardDescription>{copy.description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6 pt-6">
        {active?.customerPath === "self_managing" ? (
          <Button asChild>
            <Link href={onboardingEntryPath("/app/rentals/new", locale) ?? "/app/rentals/new"}>{copy.setUpRental}</Link>
          </Button>
        ) : hasBook ? (
          <>
            <p className="text-sm text-muted-foreground">{copy.bookExists}</p>
            <Button asChild><Link href={locale === "es-MX" ? "/onboarding/property?lang=es-MX" : "/onboarding/property"}>{copy.continuePortfolio}</Link></Button>
          </>
        ) : draft || context.state === "setup" ? (
          <EntityBookForm key={active?.organizationId} organizationId={active?.organizationId} presentationLocale={locale}
            country={active?.headquartersCountryCode} draft={draft ?? undefined} idempotencyKey={crypto.randomUUID()} />
        ) : active ? (
          <div className="space-y-3">
            <p id="entity-setup-unavailable" role="alert" className="text-sm">
              {setup?.mode === "unavailable" ? copy.bookProgressUnavailable : copy.draftUnavailable}
            </p>
            <Button variant="outline" asChild>
              <a href={onboardingEntryPath("/onboarding/entity", locale) ?? "/onboarding/entity"} aria-describedby="entity-setup-unavailable">
                {copy.retryDraft}
              </a>
            </Button>
          </div>
        ) : (
          <p className="text-sm">{copy.selectWorkspace} <Link href={workspaceHomePath(locale)} className="font-semibold text-primary underline">{copy.openWorkspaces}</Link></p>
        )}
      </CardContent>
    </Card>
  );
}
