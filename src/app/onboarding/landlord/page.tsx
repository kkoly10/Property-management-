import Link from "next/link";
import { redirect } from "next/navigation";
import { House, Plus } from "lucide-react";
import { getOrganizationContext } from "@/lib/organization/context";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { WORKSPACE_SETUP_COPY } from "@/lib/organization/onboarding-copy";
import { getSignupPricingIntent } from "@/lib/organization/setup";
import { portalHref } from "@/lib/portal-href";
import { RentalWorkspaceChooser } from "./workspace-chooser";
import { localizedTitle } from "@/components/auth/page-title";

export const dynamic = "force-dynamic";

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  return localizedTitle({ "en-US": "Your rental workspace", "es-MX": "Tu espacio de trabajo de rentas" }, searchParams);
}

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
    redirect(portalHref("/app/rentals", locale));
  }

  const selfManaged = context.organizations.filter((organization) => organization.customerPath === "self_managing");
  const chooserParams = new URLSearchParams(createParams);
  chooserParams.delete("path");
  const reloadHref = chooserParams.size ? `/onboarding/landlord?${chooserParams}` : "/onboarding/landlord";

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
          <RentalWorkspaceChooser locale={locale} reloadHref={reloadHref}
            workspaces={selfManaged.map(({ organizationId, displayName }) => ({ organizationId, displayName }))} />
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
