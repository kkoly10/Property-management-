import { AlertCircle, Building2 } from "lucide-react";
import { PropertyForm } from "@/app/onboarding/property/property-form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getAssistedWorkspaceCase } from "@/lib/data/assisted-implementation";
import { getPropertySetupOptions } from "@/lib/data/portfolio";
import { getInventorySetupDraft, getSetupOrganization } from "@/lib/organization/setup";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import { PORTFOLIO_SETUP_COPY } from "./portfolio-setup-copy";

export const dynamic = "force-dynamic";

type PortfolioSetupCopy = (typeof PORTFOLIO_SETUP_COPY)[keyof typeof PORTFOLIO_SETUP_COPY];

function AssistedImplementationStatus({ state, copy }: {
  state: Awaited<ReturnType<typeof getAssistedWorkspaceCase>>;
  copy: PortfolioSetupCopy;
}) {
  const item = state.mode === "ready" ? state.workspaceCase : null;
  const outcome = {
    ready: item ? item.acceptingValidation ? copy.assistedCurrent : copy.assistedHistorical : copy.assistedUnlinked,
    mfa: copy.assistedMfa,
    forbidden: copy.assistedForbidden,
    error: copy.assistedError,
  }[state.mode];

  return <section className="space-y-2 rounded-md border p-4" aria-labelledby="portfolio-assistance-heading">
    <h2 id="portfolio-assistance-heading" className="font-semibold">{copy.assisted}</h2>
    <p className="text-sm text-muted-foreground">{outcome}</p>
    {item?.latestValidation ? <p className="text-sm text-muted-foreground">
      {item.latestValidation.current ? copy.validationCurrent : copy.validationChanged}
    </p> : null}
    {state.mode !== "forbidden" ? <Button variant="link" className="h-auto whitespace-normal px-0 text-left" asChild>
      <Link href="/settings/assisted-implementation" prefetch={false}>{copy.assistedSettings}</Link>
    </Button> : null}
  </section>;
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
  const professional = active?.customerPath !== "self_managing";
  const assisted = active && professional && setup.books.length ? await getAssistedWorkspaceCase(active.organizationId) : null;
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
                  <Button variant="outline" asChild><Link href="#manual-property-setup">{copy.manual}</Link></Button>
                  <Button variant="outline" asChild><Link href="/app/imports/new">{copy.import}</Link></Button>
                  {active ? <Button variant="ghost" asChild><Link href="/app">{copy.continueLater}</Link></Button> : null}
                </div>
                {active ? <p className="text-sm text-muted-foreground">{copy.laterDescription}</p> : null}
              </div>
            ) : null}
            {assisted ? <AssistedImplementationStatus state={assisted} copy={copy} /> : null}
            <section id="manual-property-setup" tabIndex={-1} className="space-y-2">
              {professional ? <h2 className="font-semibold">{copy.manualHeading}</h2> : null}
              {copy.manualFormLanguage ? <p className="text-sm text-muted-foreground">{copy.manualFormLanguage}</p> : null}
              <div lang="en-US"><PropertyForm key={active?.organizationId} books={setup.books} organizationId={active?.organizationId} workspaceGeography={active ?? undefined}
                draft={draft ?? undefined} operationKey={draft?.operationKey ?? crypto.randomUUID()} /></div>
            </section>
          </>
        ) : (
          <Alert variant="warning">
            <AlertCircle aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{setup.mode === "error" ? copy.bookUnavailable : copy.bookRequired}</AlertTitle>
            <AlertDescription>{setup.mode === "error" ? (
              <><Link href="/app" className="font-semibold underline">{copy.workspace}</Link> {copy.checkWorkspace}</>
            ) : (
              <><Link href={locale === "es-MX" ? "/onboarding/entity?lang=es-MX" : "/onboarding/entity"} className="font-semibold underline">{copy.setUpBook}</Link> {copy.bookPurpose}</>
            )}</AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}
