import Link from "next/link";
import { ArrowLeft, CircleAlert, ShieldCheck } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { LivingShell } from "@/components/living/living-shell";
import { PropertyContactCard } from "@/components/living/property-contact";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { portalHref } from "@/lib/portal-href";
import { maintenanceCopy } from "@/lib/operations/resident-maintenance-copy";
import { getResidentLivingCommunityPresentations } from "@/lib/data/living-community";
import { getResidentMaintenanceWorkspace } from "@/lib/data/maintenance";
import { MaintenanceRequestForm } from "./maintenance-request-form";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("New maintenance request", "Nueva solicitud de mantenimiento");

export const dynamic = "force-dynamic";

export default async function NewMaintenanceRequestPage({ searchParams }: { searchParams: Promise<{ lang?: string }> }) {
  const locale = authEntryLocale((await searchParams).lang);
  const copy = maintenanceCopy[locale];
  const [workspace, communities] = await Promise.all([getResidentMaintenanceWorkspace(), getResidentLivingCommunityPresentations()]);
  const tenancyIds = new Set(workspace.tenancies.map((item) => item.tenancyId));
  const contacts = [...new Map(communities.items
    .filter((item) => item.tenancyId && tenancyIds.has(item.tenancyId))
    .map((item) => [item.subdomain, item])).values()];
  // Only name a number in the emergency notice when it is unambiguous for every home on the form.
  const phones = new Set(contacts.map((item) => item.leasingPhoneE164));
  const propertyPhoneE164 = contacts.length && phones.size === 1 ? [...phones][0] : null;

  return (
    <LivingShell locale={locale} maxWidth="max-w-3xl">
      <div lang={locale} className="space-y-6">
        <PageHeader
          context={
            <Link href={portalHref("/maintenance", locale)} className="inline-flex items-center gap-1.5 hover:text-foreground">
              <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
              {copy.requests}
            </Link>
          }
          title={copy.report}
          description={copy.reportDescription}
        />

        {workspace.mode === "setup" ? (
          <Alert variant="info">
            <ShieldCheck aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.preview}</AlertTitle>
            <AlertDescription>{copy.formPreview}</AlertDescription>
          </Alert>
        ) : null}
        {workspace.mode === "error" ? (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.unavailableForm}</AlertTitle>
            <AlertDescription>{copy.tryAgain} {copy.requestReference} {workspace.requestId}.</AlertDescription>
          </Alert>
        ) : null}

        <section className="overflow-hidden rounded-[1.1rem] border bg-card">
          <div className="border-b bg-[var(--brand-subtle)] px-5 py-4 sm:px-6">
            <p className="text-sm font-semibold">{copy.issueDetails}</p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">{copy.draft}</p>
          </div>
          <div className="p-5 sm:p-6">
            <MaintenanceRequestForm locale={locale} tenancies={workspace.tenancies} disabled={workspace.mode !== "ready"} propertyPhoneE164={propertyPhoneE164} />
          </div>
        </section>

        {contacts.length
          ? contacts.map((contact) => <PropertyContactCard key={contact.subdomain} id={`property-contact-${contact.subdomain}`} contact={contact} locale={locale} />)
          : workspace.tenancies.length ? <PropertyContactCard locale={locale} /> : null}
      </div>
    </LivingShell>
  );
}
