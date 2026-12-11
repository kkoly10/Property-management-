import Link from "next/link";
import { redirect } from "next/navigation";
import { Building2, House, Plus } from "lucide-react";
import { selectOrganization } from "@/lib/organization/actions";
import { getOrganizationContext } from "@/lib/organization/context";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { WORKSPACE_SETUP_COPY } from "@/lib/organization/onboarding-copy";
import { getSignupPricingIntent } from "@/lib/organization/setup";

export const dynamic = "force-dynamic";

export default async function LandlordEntryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [context, params] = await Promise.all([getOrganizationContext(), searchParams]);
  const locale = authEntryLocale(params.lang);
  const copy = WORKSPACE_SETUP_COPY[locale];
  const intent = await getSignupPricingIntent(params.intent);
  const createParams = new URLSearchParams({ path: "self_managing" });
  if (intent?.customerPath === "self_managing") createParams.set("intent", intent.id);
  if (locale === "es-MX") createParams.set("lang", locale);
  const createPath = `/onboarding/organization?${createParams}`;

  if (context.state === "none") redirect(createPath);
  if (context.state === "active" && context.active.customerPath === "self_managing") {
    redirect(locale === "es-MX" ? "/app/rentals?lang=es-MX" : "/app/rentals");
  }

  const selfManaged = context.organizations.filter((organization) => organization.customerPath === "self_managing");

  return (
    <div lang={locale} className="mx-auto w-full max-w-2xl space-y-8">
      <div>
        <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--brand-subtle)] text-primary">
          <House aria-hidden="true" className="h-5 w-5" />
        </span>
        <p className="mt-5 text-sm font-semibold text-primary">{copy.landlordEyebrow}</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">{copy.landlordHeading}</h1>
        <p className="mt-3 max-w-xl text-sm leading-6 text-muted-foreground">{copy.landlordLead}</p>
      </div>

      {context.state === "error" ? (
        <Alert variant="destructive">
          <AlertTitle>{copy.loadError}</AlertTitle>
          <AlertDescription>{copy.loadRecovery}</AlertDescription>
        </Alert>
      ) : null}

      {context.state === "revoked" ? (
        <Alert variant="destructive">
          <AlertTitle>{copy.revokedTitle}</AlertTitle>
          <AlertDescription>{copy.revokedBody}</AlertDescription>
        </Alert>
      ) : null}

      {context.state === "setup" ? (
        <Alert variant="info">
          <AlertTitle>{copy.landlordPreview}</AlertTitle>
          <AlertDescription>{copy.connectPreview}</AlertDescription>
        </Alert>
      ) : null}

      {selfManaged.length ? (
        <section className="space-y-3">
          <div>
            <h2 className="text-lg font-semibold">{copy.rentalWorkspaces}</h2>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">{copy.selectRental}</p>
          </div>
          <form action={selectOrganization} className="grid gap-3">
            {selfManaged.map((organization) => (
              <Button
                key={organization.organizationId}
                type="submit"
                name="organizationId"
                value={organization.organizationId}
                variant="outline"
                className="h-auto justify-start gap-3 px-4 py-4 text-left"
              >
                <Building2 aria-hidden="true" className="h-5 w-5 shrink-0 text-primary" />
                <span className="min-w-0">
                  <span className="block truncate font-semibold">{organization.displayName}</span>
                  <span className="mt-1 block text-xs font-normal text-muted-foreground">
                    {copy.rentalWorkspace}
                  </span>
                </span>
              </Button>
            ))}
          </form>
        </section>
      ) : null}
      {context.state !== "error" ? (
        <section className="border-t pt-6">
          <h2 className="text-lg font-semibold">
            {selfManaged.length ? copy.separateRental : copy.createRentalHeading}
          </h2>
          <p className="mt-2 max-w-xl text-sm leading-6 text-muted-foreground">{copy.createRentalBody}</p>
          <Button asChild className="mt-4">
            <Link href={createPath}>
              <Plus aria-hidden="true" className="h-4 w-4" />
              {copy.createRental}
            </Link>
          </Button>
        </section>
      ) : null}
    </div>
  );
}
