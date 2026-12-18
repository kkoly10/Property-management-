import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { getRentalWorkspace } from "@/lib/data/homeowner-rentals";
import { getResidentDirectory } from "@/lib/data/leasing";
import { getSignedAgreementRenters } from "@/lib/data/rental-agreements";
import type { SignedLease } from "@/lib/homeowner/signed-lease-draft";
import { signedLeaseReceiptPdf } from "@/lib/tenancies/signed-lease-receipt";
import { leaseSetupStateSchema, type LeaseSetupState } from "@/lib/homeowner/lease-state";
import { leaseEpisodeSelectorSchema } from "@/lib/validation/homeowner-lease";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { rentalDetailsPath, rentalLeaseHistoryPath, rentalLeaseSetupPath } from "../../existing-renter-path";
import { LeaseSetupForm } from "./lease-setup-form";
import { LEASE_SETUP_COPY, RENTAL_HISTORY_COPY } from "./lease-setup-copy";
import { LeaseSetupComplete } from "@/components/app/lease-setup-complete";
export const dynamic = "force-dynamic";
export default async function HomeownerLeaseSetupPage({ params, searchParams }: {
  params: Promise<{ unitId: string }>;
  searchParams: Promise<{ setupId?: string; applicationId?: string; new?: string; agreementId?: string | string[]; lang?: string | string[] }>;
}) {
  const [{ unitId }, query] = await Promise.all([params, searchParams]);
  const selector = leaseEpisodeSelectorSchema.safeParse(query);
  if (!z.uuid().safeParse(unitId).success || !selector.success) notFound();
  const startAnother = selector.data.new === "1";
  const workspace = await getRentalWorkspace(unitId);
  if (workspace.mode === "unavailable") redirect("/app");
  const professional = workspace.organization?.customerPath === "property_manager";
  const locale = professional ? "en-US" : authEntryLocale(query.lang);
  const copy = LEASE_SETUP_COPY[locale];
  const historyCopy = RENTAL_HISTORY_COPY[locale];
  const retryPath = rentalLeaseSetupPath(unitId, locale, selector.data);
  if (workspace.mode === "error") return <SetupUnavailable message={copy.unavailable} locale={locale} href={retryPath} retry={copy.reload} />;
  const preview = workspace.mode === "setup" && unitId === "80000000-0000-4000-8000-000000000008";
  const unit = workspace.units.find(row => row.id === unitId);
  const historicalDetail = workspace.mode === "ready" && workspace.organization?.customerPath === "self_managing" && Boolean(selector.data.setupId);
  if (!preview && !unit && !historicalDetail) notFound();
  if (professional && (!workspace.canPrepareApplication || (!selector.data.setupId && !selector.data.applicationId))) {
    redirect(`/app/rentals/${unitId}/applications`);
  }
  const organizationId = workspace.organization?.organizationId ?? "20000000-0000-4000-8000-000000000002";
  let initial: LeaseSetupState;
  let signedPdfHref: string | undefined;
  const actorId = workspace.actorId;
  if (preview) initial = { setupId: null, revision: 0, draft: null, result: null, status: "draft", documents: [], currency: "USD",
    localDate: new Date().toISOString().slice(0, 10), propertyId: "10000000-0000-4000-8000-000000000001" };
  else {
    const client = await createClient();
    const { data, error } = await client.rpc("get_homeowner_lease_episode", {
      p_organization_id: organizationId, p_unit_id: unitId,
      p_setup_id: selector.data.setupId ?? null, p_application_id: selector.data.applicationId ?? null, p_new: startAnother,
    });
    const parsed = leaseSetupStateSchema.safeParse(data);
    if (error || !parsed.success) return <SetupUnavailable message={copy.savedUnavailable} locale={locale} href={retryPath} retry={copy.reload} />;
    initial = parsed.data;
    if (workspace.organization?.customerPath === "self_managing" && initial.status === "activated" && initial.result) {
      signedPdfHref = await signedLeaseReceiptPdf(client, { organizationId, propertyId: initial.propertyId, unitId,
        tenancyId: initial.result.tenancyId, versionId: initial.result.documentVersionId });
    }
  }
  if (!preview && !unit && !initial.result) notFound();
  // A lease signed through Lease signing: start this rental's setup from it. Only a self-managing landlord's
  // own rental, only when it was signed for this exact space, and never over a finished setup.
  const agreementId = z.uuid().safeParse(query.agreementId);
  let signedLease: SignedLease | undefined;
  let signedUnavailable = false;
  if (agreementId.success && !preview && !professional && workspace.mode === "ready" && unit && !selector.data.setupId) {
    if (initial.result) {
      const next = new URLSearchParams({ new: "1", agreementId: agreementId.data });
      if (locale === "es-MX") next.set("lang", locale);
      if (!startAnother) redirect(`/app/rentals/${unitId}/setup?${next}`);
    } else {
      const signed = await getSignedAgreementRenters(organizationId, agreementId.data);
      if (signed && signed.unitId === unitId && initial.documents.some((document) => document.versionId === signed.sourceVersionId)) {
        signedLease = { versionId: signed.sourceVersionId, renters: signed.lessees };
      } else signedUnavailable = true;
    }
  }
  const residents = initial.result ? await getResidentDirectory(organizationId, { tenancyId: initial.result.tenancyId }) : null;
  const applicationAgreementHref = professional && workspace.canManageListing && initial.sourceApplicationId
    ? `/app/rentals/${unitId}/applications/${initial.sourceApplicationId}/agreement` : undefined;
  const backHref = professional ? `/app/rentals/${unitId}/applications`
    : !preview && !unit ? rentalLeaseHistoryPath(unitId, locale) : rentalDetailsPath(unitId, locale);
  return <div lang={locale} className="mx-auto max-w-4xl space-y-7">
    <Link href={backHref} className="text-sm font-medium text-primary">
      {professional ? "Back to applications" : !preview && !unit ? historyCopy.backToHistory : copy.back}
    </Link>
    {initial.result ? <LeaseSetupComplete result={initial.result} possessionStatus={initial.possessionStatus} organizationId={organizationId} unitId={unitId} residents={residents?.residents}
      applicationBound={professional} locale={locale} signedPdfHref={signedPdfHref} /> : <>
      <header><h1 className="text-3xl font-semibold tracking-tight">{copy.title}</h1>
        <p className="mt-3 text-muted-foreground">{unit?.unit_code ?? <span lang="en">Sample basement</span>} · {initial.currency}. {copy.draftHelp}</p></header>
      {preview && <p className="rounded-lg border p-4 text-sm">{copy.preview}</p>}
      {signedUnavailable && <p role="status" className="rounded-lg border p-4 text-sm">{copy.signedUnavailable}</p>}
      {!preview && !actorId && <SetupUnavailable message={copy.activationActorUnavailable} locale={locale} href={retryPath} retry={copy.reload} />}
      <LeaseSetupForm key={`${actorId}:${organizationId}:${unitId}:${initial.setupId ?? (startAnother ? "new" : "initial")}:${signedLease?.versionId ?? ""}`}
        organizationId={organizationId} unitId={unitId} actorId={actorId}
        initial={initial} disabled={preview || !actorId} startAnother={startAnother} applicationBound={professional} applicationAgreementHref={applicationAgreementHref} locale={locale} signedLease={signedLease} />
    </>}
    {initial.previousSetups?.length ? <section className="space-y-3 border-t pt-5">
      <h2 className="text-lg font-semibold">{historyCopy.previous}</h2>
      {workspace.organization?.customerPath === "self_managing" ? (
        <Link className="text-sm font-semibold text-primary hover:underline focus-visible:underline"
          href={rentalLeaseHistoryPath(unitId, locale)}>{historyCopy.open}</Link>
      ) : null}
      <ul className="space-y-3">
        {initial.previousSetups.map((previous) => <li key={previous.setupId}>
          <Link className="text-sm text-primary underline-offset-4 hover:underline" href={rentalLeaseSetupPath(unitId, locale, { setupId: previous.setupId })}>
            {previous.householdName} · {previous.startDate} · {historyCopy.possession[previous.possessionStatus]}
          </Link>
        </li>)}
      </ul>
    </section> : null}
  </div>;
}

function SetupUnavailable({ message, href, retry, locale }: { message: string; href: string; retry: string; locale: string }) {
  return <div lang={locale} className="space-y-3">
    <p role="alert">{message}</p>
    <a href={href} className="text-sm font-medium text-primary underline">{retry}</a>
  </div>;
}
