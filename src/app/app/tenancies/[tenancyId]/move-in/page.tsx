import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { DocumentUploadForm } from "@/app/app/documents/document-upload-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { moveInCopy } from "@/lib/tenancies/move-in-locale";
import { mixedHomeInventoryCopy } from "@/lib/tenancies/rental-inventory";
import { moveInState, reservationReleaseState } from "@/lib/tenancies/move-in-state";
import { HandoverActivityList, handoverHistoryHref } from "./handover-activity-list";
import { MoveInHandoverForm } from "./handover-form";
import { FileImportedAgreementForm } from "./imported-agreement-form";
import { MoveInForm } from "./move-in-form";
import { ReservationReleaseForm } from "./reservation-release-form";
import type { Metadata } from "next";

const agreementChoice = z.object({ versionId: z.uuid(), title: z.string(), filename: z.string(), version: z.number().int().positive() });
const importedAgreement = z.object({
  unitId: z.uuid(),
  versionId: z.uuid().nullable(),
  choices: z.array(agreementChoice).max(25),
  total: z.number().int().min(0),
  nextId: z.uuid().nullable(),
  selected: agreementChoice.nullable(),
});
const reviewVersion = z.object({
  id: z.uuid(),
  document_id: z.uuid(),
  upload_status: z.literal("clean"),
  mime_type: z.literal("application/pdf"),
  storage_bucket: z.literal("private-documents"),
  documents: z.object({
    id: z.uuid(), organization_id: z.uuid(), unit_id: z.uuid(), tenancy_id: z.uuid().nullable(),
    document_type: z.enum(["lease", "signed_lease"]), status: z.literal("active"),
  }),
});

async function importedAgreementReviewLinks(client: Awaited<ReturnType<typeof createClient>>, {
  organizationId, tenancyId, unitId, versionIds,
}: {
  organizationId: string; tenancyId: string; unitId: string; versionIds: string[];
}) {
  const exactIds = new Set(versionIds);
  const links = new Map<string, string>();
  if (!exactIds.size) return links;
  const { data, error } = await client.from("document_versions")
    .select("id,document_id,upload_status,mime_type,storage_bucket,documents!document_versions_document_id_fkey!inner(id,organization_id,unit_id,tenancy_id,document_type,status)")
    .eq("organization_id", organizationId).in("id", [...exactIds])
    .eq("upload_status", "clean").eq("mime_type", "application/pdf").eq("storage_bucket", "private-documents")
    .eq("documents.organization_id", organizationId).eq("documents.unit_id", unitId).eq("documents.status", "active")
    .in("documents.document_type", ["lease", "signed_lease"])
    .or(`tenancy_id.is.null,tenancy_id.eq.${tenancyId}`, { referencedTable: "documents" });
  if (error) return links;
  for (const row of data ?? []) {
    const parsed = reviewVersion.safeParse(row);
    if (!parsed.success) continue;
    const { id, document_id, documents } = parsed.data;
    if (!exactIds.has(id) || document_id !== documents.id || documents.organization_id !== organizationId
      || documents.unit_id !== unitId || (documents.tenancy_id !== null && documents.tenancy_id !== tenancyId)) continue;
    links.set(id, `/api/v1/documents/${document_id}/download?versionId=${id}`);
  }
  return links;
}
const releaseBlockerLabels = {
  charges: "Charge records",
  payments: "Payment records",
  ledger_entries: "Ledger entries",
  deposit_records: "External deposit records",
};

export const metadata: Metadata = { title: "Move-in" };

export default async function MoveInPage({ params, searchParams }: {
  params: Promise<{ tenancyId: string }>;
  searchParams?: Promise<{ agreementQuery?: string; agreementAfter?: string; agreementVersion?: string; lang?: string | string[] }>;
}) {
  const [route, query] = await Promise.all([params, searchParams]);
  const tenancyId = z.uuid().safeParse(route.tenancyId);
  if (!tenancyId.success) notFound();
  const locale = authEntryLocale(query?.lang);
  const copy = moveInCopy[locale];
  const context = await getOrganizationContext();
  const back = "/app/tenancies/" + tenancyId.data;
  const closeout = back + "/closeout";
  const title = <h1 className="text-3xl font-semibold tracking-tight">{copy.title}</h1>;
  const backButton = <Button asChild variant="ghost"><Link lang="en" href={back}>Back to tenancy</Link></Button>;
  if (context.state !== "active") return <div lang={locale} className="space-y-4">{backButton}{title}<p>{copy.workspace}</p></div>;

  const organizationId = context.active.organizationId;
  const supabase = await createClient();
  const scope = { p_organization_id: organizationId, p_tenancy_id: tenancyId.data };
  const agreementSearch = typeof query?.agreementQuery === "string" ? query.agreementQuery.trim().slice(0, 100) : "";
  const agreementAfter = queueRecordId(query?.agreementAfter);
  const agreementVersion = queueRecordId(query?.agreementVersion)?.toLowerCase() ?? null;
  const moveInPath = `/app/tenancies/${tenancyId.data}/move-in`;
  const [{ data, error }, imported, release] = await Promise.all([
    supabase.rpc("get_tenancy_move_in", scope),
    supabase.rpc("get_imported_tenancy_agreement_page", {
      ...scope, p_query: agreementSearch, p_after_version_id: agreementAfter,
      p_focus_version_id: agreementVersion, p_limit: 25,
    }),
    supabase.rpc("get_tenancy_reservation_release", scope),
  ]);
  const importedFile = importedAgreement.safeParse(imported.error ? null : imported.data);
  const selectedAgreement = importedFile.success && importedFile.data.selected?.versionId === agreementVersion
    ? importedFile.data.selected : null;
  const agreementChoices = importedFile.success && selectedAgreement
    && !importedFile.data.choices.some((choice) => choice.versionId === selectedAgreement.versionId)
    ? [selectedAgreement, ...importedFile.data.choices] : importedFile.success ? importedFile.data.choices : [];
  if (error?.code === "P0002" || error?.code === "42501") notFound();
  const parsed = moveInState.safeParse(data);
  if (error || !parsed.success || parsed.data.tenancyId !== tenancyId.data) return <div lang={locale} className="space-y-4">{backButton}{title}<p role="alert">{copy.unavailable}</p></div>;
  const moveIn = parsed.data;
  const oldestEvent = moveIn.events.at(-1);
  const filedVersionId = importedFile.success ? importedFile.data.versionId : null;
  const filedVersion = filedVersionId && importedFile.success ? await supabase.from("document_versions")
    .select("document_id,documents!document_versions_document_id_fkey!inner(id)")
    .eq("organization_id", organizationId).eq("id", filedVersionId)
    .eq("upload_status", "clean").eq("mime_type", "application/pdf").eq("storage_bucket", "private-documents")
    .eq("documents.organization_id", organizationId).eq("documents.tenancy_id", tenancyId.data).eq("documents.unit_id", importedFile.data.unitId)
    .maybeSingle() : null;
  const filedDocumentId = z.uuid().safeParse(filedVersion?.error ? null : filedVersion?.data?.document_id);
  const reviewLinks = importedFile.success && !filedVersionId && agreementChoices.length
    ? await importedAgreementReviewLinks(supabase, { organizationId, tenancyId: tenancyId.data, unitId: importedFile.data.unitId,
      versionIds: agreementChoices.map((choice) => choice.versionId) }) : null;
  const agreementQueryParams = {
    agreementQuery: agreementSearch,
    ...(selectedAgreement ? { agreementVersion: selectedAgreement.versionId } : {}),
    ...(locale === "es-MX" ? { lang: locale } : {}),
  };
  const reviewQuery = new URLSearchParams();
  for (const [name, value] of Object.entries(agreementQueryParams)) {
    if (value !== undefined) reviewQuery.set(name, value);
  }
  if (agreementAfter) reviewQuery.set("agreementAfter", agreementAfter);
  const scheduledWindowEnded = moveIn.status === "scheduled" && moveIn.endOn !== null && moveIn.endOn < moveIn.localToday;
  const mayEdit = moveIn.canManage && moveIn.state !== "handed_over";
  const references = moveIn.state === "handed_over" && moveIn.conditionReference;
  const planned = mayEdit && moveIn.status === "scheduled" && !scheduledWindowEnded;
  const noShow = mayEdit && moveIn.status === "scheduled" && moveIn.state === "planned" && moveIn.plannedOn && moveIn.plannedOn <= moveIn.localToday;
  const canHandover = !moveIn.inventoryBlocked && mayEdit && (moveIn.status === "scheduled" || moveIn.status === "active")
    && moveIn.startOn <= moveIn.localToday;
  const parsedRelease = reservationReleaseState.safeParse(release.data);
  const reservation = parsedRelease.success ? parsedRelease.data : null;
  const financialBlockers = reservation?.financialBlockers ?? [];
  const canRelease = reservation?.canRelease && !financialBlockers.length;
  const [assurance, moveInAuth] = await Promise.all([
    canRelease ? supabase.auth.mfa.getAuthenticatorAssuranceLevel() : null,
    planned || noShow || canHandover || canRelease ? supabase.auth.getUser() : null,
  ]);
  const actorId = moveInAuth?.error ? null : moveInAuth?.data.user?.id;
  const missingMoveInActor = (planned || noShow || canHandover) && !actorId;
  const mfaLink = `/settings/security/mfa?returnTo=${encodeURIComponent(`/app/tenancies/${tenancyId.data}/move-in`)}`;

  return <div lang={locale} className="mx-auto max-w-3xl space-y-5">
    {backButton}
    {title}
    <Button asChild variant="outline"><Link lang="en" href={`/app/tenancies/${tenancyId.data}/inspections`}>Condition inspections</Link></Button>
    <section id="physical-handover" className="scroll-mt-24 space-y-2 rounded-xl border p-4">
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div><dt className="text-muted-foreground">{copy.tenancy}</dt><dd>{scheduledWindowEnded ? copy.windowEnded : copy.tenancyStatus[moveIn.status]}</dd></div>
        <div><dt className="text-muted-foreground">{copy.start}</dt><dd>{moveIn.startOn}</dd></div>
      </dl>
      {scheduledWindowEnded && moveIn.endOn ? <p className="text-sm text-muted-foreground">
        {copy.window(moveIn.endOn)}
      </p> : null}
      {moveIn.inventoryBlocked && (moveIn.status === "scheduled" || (moveIn.status === "active" && moveIn.state !== "handed_over"))
        ? <p role="alert" className="text-sm">{mixedHomeInventoryCopy[locale]}</p> : null}
      <h2 className="text-sm text-muted-foreground">{copy.physical}</h2>
      <p className="font-semibold">{copy.state[moveIn.state]}</p>
      {moveIn.plannedOn ? <p className="text-sm">{copy.appointment} {moveIn.plannedOn}</p> : null}
      {references ? <>
        <p className="text-sm">{copy.actual} {moveIn.handedOverOn}</p>
        <p className="text-sm">{copy.keys} {moveIn.keysTransferred}</p>
        <p className="break-words text-sm">{moveIn.conditionReference}</p>
        {moveIn.status === "scheduled" && !scheduledWindowEnded && !moveIn.inventoryBlocked ? <p className="text-sm text-muted-foreground">
          {copy.eligible}
        </p> : null}
      </> : null}
    </section>
    {imported.error ? <p lang="en" role="alert">The signed agreement choices are unavailable. Reload to try again.</p> : null}
    {importedFile.success ? <section lang="en" className="rounded-xl border bg-card p-4 sm:p-5">
      <h2 className="text-lg font-semibold">Signed agreement for this import</h2>
      {filedVersionId ? <div className="mt-2 space-y-2 text-sm">
        <p>The exact signed PDF version is filed on this tenancy.</p>
        {filedDocumentId.success ? <a className="font-medium underline"
          href={`/api/v1/documents/${filedDocumentId.data}/download?versionId=${filedVersionId}`}>Download filed signed PDF</a>
          : <p role="status" className="text-muted-foreground">The filed copy is currently unavailable to download.</p>}
      </div>
        : <div className="mt-3 space-y-4">
          <p className="text-sm text-muted-foreground">{moveIn.status === "scheduled" && !scheduledWindowEnded
            ? "File the signed lease for the recorded household before this tenancy can start."
            : "File the signed lease for the recorded household."}</p>
          <form action={moveInPath} method="get" className="space-y-2">
            {selectedAgreement ? <input type="hidden" name="agreementVersion" value={selectedAgreement.versionId} /> : null}
            {locale === "es-MX" ? <input type="hidden" name="lang" value={locale} /> : null}
            <Label htmlFor="imported-agreement-search">Find an uploaded signed PDF</Label>
            <div className="flex flex-wrap gap-2">
              <Input className="min-w-0 flex-1" id="imported-agreement-search" name="agreementQuery" type="search" maxLength={100} defaultValue={agreementSearch} />
              <Button type="submit" variant="outline">Search agreements</Button>
            </div>
          </form>
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-muted-foreground">{importedFile.data.total} matching scanned PDFs</p>
            {agreementAfter ? <Button asChild variant="ghost" size="sm"><Link href={{ pathname: moveInPath, query: agreementQueryParams }}>First agreements</Link></Button> : null}
            {importedFile.data.nextId ? <Button asChild variant="outline" size="sm"><Link rel="next" href={{ pathname: moveInPath,
              query: { ...agreementQueryParams, agreementAfter: importedFile.data.nextId } }}>Next agreements</Link></Button> : null}
          </div>
          {query?.agreementVersion !== undefined && !selectedAgreement ? <p role="status" className="text-sm">The requested version is no longer eligible to file on this tenancy.</p> : null}
          {agreementChoices.length ? <FileImportedAgreementForm key={JSON.stringify([organizationId, tenancyId.data, agreementSearch, agreementAfter, selectedAgreement?.versionId])}
            organizationId={organizationId} tenancyId={tenancyId.data}
            choices={agreementChoices.map((choice) => ({ ...choice, reviewHref: reviewLinks?.get(choice.versionId) }))}
            selectedVersionId={selectedAgreement?.versionId} reloadSearch={reviewQuery.toString()} /> : null}
          <details className="rounded-lg border p-3">
            <summary className="cursor-pointer">Upload a signed lease PDF</summary>
            <div className="mt-3"><DocumentUploadForm organizationId={organizationId} properties={[]} signedLeaseUnitId={importedFile.data.unitId} disabled={false} /></div>
          </details>
        </div>}
    </section> : null}
    {missingMoveInActor ? <p role="alert">{copy.session}</p> : null}
    {planned && actorId ? <div lang="en">
      <MoveInForm key={`plan/${organizationId}/${actorId}/${tenancyId.data}/${moveIn.version}`} mode="plan" moveIn={moveIn}
        organizationId={organizationId} actorId={actorId} operationId={crypto.randomUUID()} locale={locale} />
    </div> : null}
    {noShow && actorId ? <div lang="en">
      <MoveInForm key={`no-show/${organizationId}/${actorId}/${tenancyId.data}/${moveIn.version}`} mode="no_show" moveIn={moveIn}
        organizationId={organizationId} actorId={actorId} operationId={crypto.randomUUID()} locale={locale} />
    </div> : null}
    {canHandover && actorId ? <MoveInHandoverForm key={`${organizationId}/${actorId}/${tenancyId.data}/${moveIn.version}`}
      moveIn={moveIn} organizationId={organizationId} actorId={actorId} operationId={crypto.randomUUID()} locale={locale} /> : null}
    {reservation?.releasedAt ? <section lang="en" id="reservation-release" className="scroll-mt-24 space-y-2 rounded-xl border p-4">
      <h2 className="font-semibold">Reservation released</h2>
      <p className="break-words text-sm">Cancellation record {reservation.evidenceReference}</p>
    </section> : null}
    {financialBlockers.length ? <section lang="en" className="space-y-3 rounded-xl border p-4" aria-labelledby="reservation-review-heading">
      <h2 id="reservation-review-heading" className="font-semibold">Financial review required</h2>
      <p className="text-sm text-muted-foreground">These records block this release. Review the tenancy’s financial history, including settled activity.</p>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        {financialBlockers.map((blocker) => <li key={blocker}>{releaseBlockerLabels[blocker]}</li>)}
      </ul>
      <div className="flex flex-wrap gap-2">
        {financialBlockers.some((blocker) => blocker !== "deposit_records") && <Button asChild variant="outline">
          <Link href={closeout + "#tenancy-accounting"}>Review tenancy accounting</Link>
        </Button>}
        {financialBlockers.includes("deposit_records") && <Button asChild variant="outline">
          <Link href={closeout + "#tenancy-deposit"}>Review security deposit</Link>
        </Button>}
      </div>
    </section> : null}
    {canRelease ? <section lang="en" className="space-y-2 rounded-xl border p-4">
      <h2 className="font-semibold">Release this reservation</h2>
      <p className="text-sm text-muted-foreground">Record an authorized cancellation before handover. Releasing the reservation stops future rent schedules and keeps the recorded agreement on file.</p>
      {assurance?.data?.currentLevel !== "aal2" ? <Button asChild variant="outline"><Link href={mfaLink}>Verify with MFA</Link></Button>
        : actorId ? <ReservationReleaseForm key={`${organizationId}/${actorId}/${tenancyId.data}/${moveIn.version}`}
          organizationId={organizationId} actorId={actorId} tenancyId={moveIn.tenancyId} version={moveIn.version} operationId={crypto.randomUUID()} />
          : !missingMoveInActor && <p role="alert">The signed-in account could not be verified. Reopen this move-in record to continue.</p>}
    </section> : null}
    {oldestEvent ? <section lang="en" id="handover-activity" className="space-y-3 rounded-xl border p-4">
      <h2 className="font-semibold">Recent handover activity</h2>
      <HandoverActivityList events={moveIn.events} />
      {oldestEvent.version > 1 && <Button asChild variant="outline" size="sm">
        <Link href={handoverHistoryHref(tenancyId.data, oldestEvent.version)}>Older handover activity</Link>
      </Button>}
    </section> : null}
  </div>;
}
