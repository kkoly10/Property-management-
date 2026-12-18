import { AlertCircle, Building2 } from "lucide-react";
import { PropertyForm } from "@/app/onboarding/property/property-form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getAssistedWorkspaceCase } from "@/lib/data/assisted-implementation";
import { getPropertySetupOptions } from "@/lib/data/portfolio";
import { getInventorySetupDraft, getSetupOrganization } from "@/lib/organization/setup";
import { workspaceHomePath } from "@/lib/organization/onboarding-copy";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import { PORTFOLIO_SETUP_COPY } from "./portfolio-setup-copy";
import { localizedTitle } from "@/components/auth/page-title";

export const dynamic = "force-dynamic";

type PortfolioSetupCopy = (typeof PORTFOLIO_SETUP_COPY)[keyof typeof PORTFOLIO_SETUP_COPY];
const manualSetupAnchor = "manual-property-setup";

type AssistedWorkspaceCase = NonNullable<Extract<Awaited<ReturnType<typeof getAssistedWorkspaceCase>>, { mode: "ready" }>["workspaceCase"]>;

/**
 * Shown only when this workspace really has a linked implementation assessment.
 *
 * First-run setup must not ask for an authenticator. The status read needs MFA, and every other
 * outcome (no assessment, MFA not verified yet, not an owner, read failed) used to put a panel here
 * telling a brand-new operator to "verify your authenticator" for a feature most of them never use.
 * Those operators now see nothing; the full status stays in assisted implementation settings.
 */
function AssistedImplementationStatus({ item, copy }: { item: AssistedWorkspaceCase; copy: PortfolioSetupCopy }) {
  return <section className="space-y-2 rounded-md border p-4" aria-labelledby="portfolio-assistance-heading">
    <h2 id="portfolio-assistance-heading" className="font-semibold">{copy.assisted}</h2>
    <p className="text-sm text-muted-foreground">{item.acceptingValidation ? copy.assistedCurrent : copy.assistedHistorical}</p>
    {item.latestValidation ? <p className="text-sm text-muted-foreground">
      {item.latestValidation.current ? copy.validationCurrent : copy.validationChanged}
    </p> : null}
    <Link href="/settings/assisted-implementation" prefetch={false}
      className="inline-block text-sm font-semibold text-primary underline underline-offset-4">{copy.assistedSettings}</Link>
  </section>;
}

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  return localizedTitle({ "en-US": "Add your properties", "es-MX": "Agrega tus propiedades" }, searchParams);
}

export default async function PropertyOnboardingPage({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  const [params, context] = await Promise.all([searchParams, getSetupOrganization()]);
  const locale = authEntryLocale(params.lang);
  const copy = PORTFOLIO_SETUP_COPY[locale];
  const active = context.state === "active" ? context.active : null;
  const [setup, draft] = await Promise.all([
    getPropertySetupOptions(active?.organizationId ?? null),
    active ? getInventorySetupDraft(active.organizationId, "property") : null,
  ]);
  const draftUnavailable = active !== null && setup.mode === "ready" && draft === null;
  const professional = active?.customerPath !== "self_managing";
  const assistedState = active && professional && setup.books.length ? await getAssistedWorkspaceCase(active.organizationId) : null;
  const assisted = assistedState?.mode === "ready" ? assistedState.workspaceCase : null;
  return (
    <Card lang={locale}>
      <CardHeader className="border-b">
        <span className="mb-2 flex h-10 w-10 items-center justify-center rounded-lg bg-secondary text-secondary-foreground"><Building2 aria-hidden="true" className="h-5 w-5" /></span>
        <CardTitle className="text-2xl">{copy.title}</CardTitle>
        <CardDescription>{copy.description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6 pt-6">
        {setup.mode === "setup" ? <Alert variant="info" className="mb-6"><AlertCircle aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.preview}</AlertTitle><AlertDescription>{copy.previewDescription}</AlertDescription></Alert> : null}
        {setup.books.length ? (
          <>
            {professional ? (
              <div className="space-y-3 rounded-md border bg-muted/40 p-4">
                <p className="text-sm">{copy.importDescription}</p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" asChild><Link href={`#${manualSetupAnchor}`}>{copy.manual}</Link></Button>
                  <Button variant="outline" asChild><Link href={locale === "es-MX" ? "/app/imports/new?lang=es-MX" : "/app/imports/new"}>{copy.import}</Link></Button>
                  {active ? (
                    <>
                      <Button variant="outline" asChild className="h-auto min-h-11 whitespace-normal text-left">
                        <a href="/enterprise" hrefLang="en" referrerPolicy="no-referrer">{copy.requestAssessment}</a>
                      </Button>
                      <Button variant="ghost" asChild><Link href={workspaceHomePath(locale)}>{copy.continueLater}</Link></Button>
                    </>
                  ) : null}
                </div>
                {active ? <p className="text-sm text-muted-foreground">{copy.laterDescription}</p> : null}
              </div>
            ) : null}
            {assisted ? <AssistedImplementationStatus item={assisted} copy={copy} /> : null}
            <section id={manualSetupAnchor} tabIndex={-1} className="space-y-2">
              {professional ? <h2 className="font-semibold">{copy.manualHeading}</h2> : null}
              {draftUnavailable ? (
                <>
                  <Alert variant="warning">
                    <AlertCircle aria-hidden="true" className="h-5 w-5" />
                    <AlertTitle>{copy.draftUnavailable}</AlertTitle>
                    <AlertDescription id="property-draft-retry-help">{copy.draftRetryHelp}</AlertDescription>
                  </Alert>
                  <form method="get" action={`/onboarding/property#${manualSetupAnchor}`}>
                    {locale === "es-MX" ? <input type="hidden" name="lang" value={locale} /> : null}
                    <Button type="submit" variant="outline" aria-describedby="property-draft-retry-help">{copy.retryDraft}</Button>
                  </form>
                </>
              ) : (
                <PropertyForm key={active?.organizationId} books={setup.books} organizationId={active?.organizationId} workspaceGeography={active ?? undefined}
                  draft={draft ?? undefined} operationKey={draft?.operationKey ?? crypto.randomUUID()} locale={locale} />
              )}
            </section>
          </>
        ) : (
          <Alert variant="warning">
            <AlertCircle aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{setup.mode === "error" ? copy.bookUnavailable : copy.bookRequired}</AlertTitle>
            <AlertDescription>{setup.mode === "error" ? (
              <><Link href={workspaceHomePath(locale)} className="font-semibold underline">{copy.workspace}</Link> {copy.checkWorkspace}</>
            ) : (
              <><Link href={locale === "es-MX" ? "/onboarding/entity?lang=es-MX" : "/onboarding/entity"} className="font-semibold underline">{copy.setUpBook}</Link> {copy.bookPurpose}</>
            )}</AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}
