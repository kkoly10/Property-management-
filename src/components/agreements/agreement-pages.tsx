import Link from "next/link";
import { QueueFilters, QueuePagination } from "@/components/crecy/queue-navigation";
import { Button } from "@/components/ui/button";
import { getAgreementFiling, getAgreementInvitationDelivery, getRentalAgreement, getStandaloneAgreementIssueOptionsPage,
  listOperatorRentalAgreements, listParticipantRentalAgreements, type AgreementSurface, type OperatorAgreementQueueInput } from "@/lib/data/rental-agreements";
import { ResidentMoveInChecklist } from "@/components/living/resident-move-in-checklist";
import { getResidentMoveInChecklist } from "@/lib/data/resident-move-in";
import { resolveEsignConsent } from "@/lib/data/signatures";
import { hostConfig } from "@/lib/runtime/host";
import { authEntryPath, type AuthEntryLocale } from "@/lib/auth/entry-locale";
import { participantAgreementPath, participantAgreementsPath } from "@/lib/auth/participant-agreement-path";
import { AgreementCloseForm, AgreementFilingForm, AgreementInvitationResendForm, AgreementSignatureForm } from "./agreement-forms";
import { StandaloneAgreementIssueForm } from "./standalone-agreement-issue-form";
import {
  resolveStandaloneAgreementSources, standaloneAgreementSourceRequest, type ReadAgreementSourcePage, type StandaloneAgreementSelection,
} from "./standalone-agreement-sources";
import { PARTICIPANT_AGREEMENT_COPY } from "./participant-agreement-copy";
import { LocalDateTime } from "./local-date-time";

const invitationLabels = {
  queued: "Queued",
  accepted: "Accepted by email provider",
  delivered: "Delivered to mail server",
  delayed: "Delayed",
  failed: "Failed",
};
const paths = { operator: "/app/agreements", participant: participantAgreementsPath };

function AgreementUnavailable({ mode, next, locale }: { mode: string; next: string; locale: AuthEntryLocale }) {
  const copy = PARTICIPANT_AGREEMENT_COPY[locale];
  if (mode === "signedOut") return <Button asChild><Link href={authEntryPath("/login", locale, { next })}>{copy.signIn}</Link></Button>;
  const message = mode === "setup" ? copy.setup : mode === "noWorkspace" ? copy.workspace : mode === "missing" ? copy.missing : copy.error;
  return <p role={mode === "error" ? "alert" : undefined} className="rounded-xl border p-4 text-sm">{message}</p>;
}

export async function AgreementList(props: { surface: "participant"; afterId: string | null; invalidCursor: boolean; locale?: AuthEntryLocale } | {
  surface: "operator"; input: OperatorAgreementQueueInput; selection?: StandaloneAgreementSelection;
}) {
  const { surface } = props;
  const input = props.surface === "operator" ? props.input : null;
  const result = props.surface === "operator" ? await listOperatorRentalAgreements(props.input)
    : props.invalidCursor ? { mode: "cursorUnavailable" } as const : await listParticipantRentalAgreements(props.afterId);
  const path = paths[surface];
  const locale = props.surface === "participant" ? props.locale ?? "en-US" : "en-US";
  const copy = PARTICIPANT_AGREEMENT_COPY[locale];
  const listPath = surface === "participant" ? participantAgreementPath(locale) : path;
  const queue = result.mode === "ready" && "queue" in result ? result.queue : null;
  const participantPage = result.mode === "ready" && "page" in result ? result.page : null;
  const participantAfterId = props.surface === "participant" ? props.afterId : null;
  const empty = !input ? participantAfterId ? copy.noMoreRequests : copy.noRequests
    : !queue ? "This workspace has no recent signing requests."
    : input.afterId ? "No more signing requests in this view."
      : input.view === "history" ? "This workspace has no signing history." : "This workspace has no open signing requests.";

  const resume = participantAfterId ? `${listPath}${locale === "es-MX" ? "&" : "?"}after=${participantAfterId}` : listPath;
  return <div lang={locale} className="mx-auto max-w-4xl space-y-6">
    <header>
      <h1 className="text-3xl font-semibold tracking-tight">{copy.list}</h1>
      {surface === "operator" ? <p className="mt-2 text-sm text-muted-foreground">Share an agreement PDF for electronic signatures and track each signing request.</p> : null}
    </header>
    {result.mode === "cursorUnavailable" ? <div className="rounded-xl border p-4 text-sm" role={input ? undefined : "status"}>
      <p>{copy.cursorUnavailable}</p>
      <Link className="mt-2 inline-block font-medium underline" href={input ? { pathname: path, query: { view: input.view } } : listPath}>{copy.returnFirstPage}</Link>
    </div> : result.mode !== "ready" ? <AgreementUnavailable mode={result.mode} next={resume} locale={locale} />
      : <>
        {queue && input ? <QueueFilters path={path} view={input.view} filters={[
          { value: "open", label: `Open (${queue.openTotal.toLocaleString("en-US")})` },
          { value: "history", label: `History (${queue.historyTotal.toLocaleString("en-US")})` },
        ]} /> : input ? <p role="status" className="rounded-xl border p-4 text-sm text-muted-foreground">
          The full queue is temporarily unavailable. Showing up to 100 recent signing requests.
        </p> : !participantPage ? <p role="status" className="rounded-xl border p-4 text-sm text-muted-foreground">
          {copy.partialHistory}
        </p> : null}
        {result.agreements.length ? <ul className="divide-y rounded-xl border bg-card">
          {result.agreements.map((item) => <li key={item.agreementId}>
            <Link href={surface === "participant" ? participantAgreementPath(locale, item.agreementId) : path + "/" + item.agreementId} className="flex flex-wrap items-center justify-between gap-3 p-4 hover:bg-muted/40">
              <span className="min-w-0 break-words"><strong>{item.title}</strong><span className="mt-1 block text-sm text-muted-foreground">{item.propertyLabel} · {item.unitLabel}</span></span>
              <span className="text-sm">{copy.statuses[item.status]} · {copy.listCount(item.signedCount, item.requiredCount)}</span>
            </Link>
          </li>)}
        </ul> : <p className="rounded-xl border p-4 text-sm text-muted-foreground">{empty}</p>}
        {queue && input ? <QueuePagination path={path} view={input.view} afterId={input.afterId} nextId={queue.nextId} /> : null}
        {participantPage && (participantAfterId || participantPage.nextId) ? <nav aria-label={copy.pages} className="flex flex-wrap gap-2">
          {participantAfterId && <Button asChild size="sm" variant="outline"><Link href={listPath}>{copy.firstPage}</Link></Button>}
          {participantPage.nextId && <Button asChild size="sm" variant="outline">
            <Link rel="next" href={{ pathname: path, query: { after: participantPage.nextId, ...(locale === "es-MX" ? { lang: locale } : {}) } }}>{copy.nextPage}</Link>
          </Button>}
        </nav> : null}
        {props.surface === "operator" && result.organizationId && "actorId" in result ? <StandaloneAgreementSection
          organizationId={result.organizationId} actorId={result.actorId} input={props.input} selection={props.selection} /> : null}
      </>}
  </div>;
}

async function StandaloneAgreementSection({ organizationId, actorId, input, selection }: {
  organizationId: string; actorId: string; input: OperatorAgreementQueueInput; selection?: StandaloneAgreementSelection;
}) {
  const requested = standaloneAgreementSourceRequest(selection);
  const result = await getStandaloneAgreementIssueOptionsPage(organizationId, { kind: "properties", selectedId: requested.propertyId ?? undefined });
  const read: ReadAgreementSourcePage = async (options) => {
    const page = await getStandaloneAgreementIssueOptionsPage(organizationId, options);
    return page.mode === "ready" ? page : null;
  };
  const initial = result.mode === "ready" ? await resolveStandaloneAgreementSources(result, requested, read) : null;
  const parameters = new URLSearchParams({ view: input.view });
  if (input.afterId) parameters.set("after", `${input.view}.${input.afterId}`);
  for (const [key, id] of Object.entries(requested)) if (id) parameters.set(key, id);
  const returnTo = `/app/agreements?${parameters}`;

  return <section className="grid gap-4 rounded-xl border bg-card p-4 sm:p-6">
    <h2 className="text-xl font-semibold">Create a signing request</h2>
    {initial ? <StandaloneAgreementIssueForm key={[organizationId, actorId, requested.propertyId, requested.unitId, requested.versionId].join("/")}
      initial={initial} organizationId={organizationId} actorId={actorId} agreementId={crypto.randomUUID()} />
      : result.mode === "mfaRequired" ? <Button className="w-fit" asChild variant="outline">
        <Link href={`/settings/security/mfa?returnTo=${encodeURIComponent(returnTo)}`}>Verify with MFA to issue an agreement</Link>
      </Button>
        : result.mode === "forbidden" ? <p className="text-sm text-muted-foreground">A verified workspace owner with rental access can create a standalone signing request.</p>
          : <p role="alert" className="text-sm text-destructive">Rental and PDF options could not be loaded. Reopen the agreement list in the selected workspace.</p>}
  </section>;
}

export async function AgreementDetail({ surface, agreementId, locale = "en-US" }: {
  surface: AgreementSurface; agreementId: string; locale?: AuthEntryLocale;
}) {
  const path = paths[surface];
  const displayLocale = surface === "participant" ? locale : "en-US";
  const spanish = displayLocale === "es-MX";
  const copy = PARTICIPANT_AGREEMENT_COPY[displayLocale];
  const listPath = surface === "participant" ? participantAgreementPath(displayLocale) : path;
  const result = await getRentalAgreement(surface, agreementId);
  if (result.mode !== "ready") return <div lang={displayLocale} className="mx-auto max-w-4xl space-y-4">
    <Button asChild variant="ghost"><Link href={listPath}>{copy.back}</Link></Button>
    <h1 className="text-3xl font-semibold">{copy.detail}</h1>
    <AgreementUnavailable mode={result.mode}
      next={surface === "participant" ? participantAgreementPath(displayLocale, agreementId) : path + "/" + agreementId} locale={displayLocale} />
  </div>;

  const { agreement, organizationId, actorId } = result;
  const consent = resolveEsignConsent();
  const open = agreement.status === "open";
  const executed = agreement.status === "executed";
  const [filing, invitation, moveIns] = await Promise.all([
    executed && organizationId ? getAgreementFiling(organizationId, agreement.agreementId) : null,
    surface === "operator" && organizationId
      ? getAgreementInvitationDelivery(organizationId, agreement.agreementId) : null,
    surface === "participant" && executed && agreement.applicationLinked && agreement.myCapacity === "lessee"
      ? getResidentMoveInChecklist(agreement.agreementId) : [],
  ]);
  const maySign = open && agreement.myCapacity && !agreement.iSigned && consent;
  const artifacts = "/api/v1/rental-agreements/" + agreement.agreementId + "/artifacts?surface=" + surface;
  const participantUrl = "https://" + hostConfig().livingRoot + paths.participant + "/" + agreement.agreementId;
  const mfaHref = "/settings/security/mfa?returnTo=" + encodeURIComponent(path + "/" + agreement.agreementId);
  const receiptStatus = agreement.tenancyStatus === "scheduled" ? copy.tenancy.scheduled
    : agreement.tenancyStatus === "closed" ? copy.tenancy.closed
      : agreement.tenancyStatus === "active" ? copy.tenancy.active
        : agreement.tenancyStatus ? copy.tenancy.recorded : copy.tenancy.pending;
  return <div lang={displayLocale} className="mx-auto max-w-4xl space-y-6">
    <Button asChild variant="ghost"><Link href={listPath}>{copy.back}</Link></Button>
    <header className="space-y-2">
      <h1 className="break-words text-3xl font-semibold tracking-tight">{agreement.title}</h1>
      <p className="text-sm text-muted-foreground">{agreement.propertyLabel} · {agreement.unitLabel}</p>
      <p className="text-sm font-medium">{copy.statuses[agreement.status]} · {copy.signed(agreement.signedCount, agreement.requiredCount)}</p>
      {open ? <p className="text-sm">{copy.signBy} <LocalDateTime iso={agreement.expiresAt} locale={displayLocale} /></p> : null}
    </header>
    {spanish && (open || executed) ? <p className="text-sm text-muted-foreground">
      El arrendador proporcionó este PDF. Revisa la versión original antes de firmar.
    </p> : null}
    {open || executed ? <div className="flex flex-wrap gap-3">
      <Button asChild variant="outline"><a href={artifacts + "&kind=source"}>{copy.pdf}</a></Button>
      {executed ? <Button asChild variant="outline"><a href={artifacts + "&kind=evidence"}>{copy.signatureRecord}</a></Button> : null}
    </div> : null}
    {executed && <section className="space-y-3 rounded-xl border p-4" aria-label={copy.receipt}>
      <h2 className="font-semibold">{copy.receipt}</h2>
      {agreement.applicationLinked && <p className="text-sm">{receiptStatus}</p>}
      <div className="flex flex-wrap gap-3">
        <Button asChild><Link href={surface === "participant"
          ? `${participantAgreementsPath}/${agreement.agreementId}/certificate${displayLocale === "es-MX" ? "?lang=es-MX" : ""}`
          : `/app/agreements/${agreement.agreementId}/certificate`}>{copy.certificate}</Link></Button>
        <Button asChild variant="outline"><a href={artifacts + "&kind=bundle"}>{copy.bundle}</a></Button>
      </div>
    </section>}
    {moveIns.map((moveIn) => <ResidentMoveInChecklist key={moveIn.tenancyId} moveIn={moveIn} locale={displayLocale} />)}
    {surface === "operator" && agreement.applicationLinked && (open || invitation?.state || invitation?.reissue)
      ? <section className="space-y-3 rounded-xl border p-4" aria-label="Renter signing invitation">
      <h2 className="font-semibold">Renter signing invitation</h2>
      <dl className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
        <dt className="text-muted-foreground">{invitation?.additional?.length ? "Primary applicant email delivery" : "Email delivery"}</dt>
        <dd className="font-medium">{invitation?.state ? invitationLabels[invitation.state] : "Status unavailable"}</dd>
      </dl>
      {open && organizationId && (invitation?.resendEligible || invitation?.additional?.some((signer) => signer.resendEligible)) &&
        <p className="text-sm text-muted-foreground">Resending requires <Link className="underline" href={mfaHref}>MFA verification</Link>.</p>
      }
      {open && organizationId && invitation?.resendEligible &&
        <AgreementInvitationResendForm agreementId={agreement.agreementId} organizationId={organizationId} operationId={crypto.randomUUID()} />}
      {invitation?.additional?.map((signer) => <div key={signer.slotId} className="space-y-3 border-t pt-3">
        <dl className="flex flex-wrap items-baseline gap-x-2 gap-y-1 break-all text-sm">
          <dt className="text-muted-foreground">{signer.email}</dt>
          <dd className="font-medium">{signer.state ? invitationLabels[signer.state] : "Status unavailable"}</dd>
        </dl>
        {open && organizationId && signer.resendEligible && <AgreementInvitationResendForm
          agreementId={agreement.agreementId} organizationId={organizationId} operationId={crypto.randomUUID()} signer={signer}
        />}
      </div>)}
      {["expired", "declined", "void"].includes(agreement.status) && invitation?.reissue && <>
        <p className="text-sm text-muted-foreground">Open the linked application to review its signing setup.</p>
        <Button asChild variant="outline"><Link href={`/app/rentals/${invitation.reissue.unitId}/applications/${invitation.reissue.applicationId}/agreement`}>
          Return to application signing
        </Link></Button>
      </>}
    </section> : null}
    {surface === "operator" && open && !agreement.applicationLinked ? <section className="space-y-2 rounded-xl border p-4">
      <h2 className="font-semibold">Link for renters</h2>
      <p className="break-all text-sm"><a className="underline" href={participantUrl}>{participantUrl}</a></p>
      <p className="text-sm text-muted-foreground">Renters who already have a Crecy account are emailed this link and sign in with it. You can also share it with them yourself.</p>
    </section> : null}
    {surface === "operator" && !agreement.applicationLinked && invitation?.additional?.length
      ? <section className="space-y-3 rounded-xl border p-4" aria-label="Renters invited by email">
      <h2 className="font-semibold">Renters invited by email</h2>
      <p className="text-sm text-muted-foreground">These renters had no Crecy account. Each got a private link to create one at that address and sign. The agreement completes once every renter has signed.</p>
      {open && organizationId && invitation.additional.some((signer) => signer.resendEligible) &&
        <p className="text-sm text-muted-foreground">Resending requires <Link className="underline" href={mfaHref}>MFA verification</Link>.</p>}
      {invitation.additional.map((signer) => <div key={signer.slotId} className="space-y-3 border-t pt-3">
        <dl className="flex flex-wrap items-baseline gap-x-2 gap-y-1 break-all text-sm">
          <dt className="text-muted-foreground">{signer.email}</dt>
          <dd className="font-medium">{signer.state ? invitationLabels[signer.state] : "Status unavailable"}</dd>
        </dl>
        {open && organizationId && signer.resendEligible && <AgreementInvitationResendForm
          agreementId={agreement.agreementId} organizationId={organizationId} operationId={crypto.randomUUID()} signer={signer}
        />}
      </div>)}
    </section> : null}
    {filing?.agreementId === agreement.agreementId && organizationId ? <section className="space-y-3 rounded-xl border p-4">
      <h2 className="font-semibold">Tenancy setup</h2>
      {filing.tenancyId ? <Button asChild variant="outline"><Link href={`/app/tenancies/${filing.tenancyId}/move-in`}>Open exact tenancy</Link></Button>
        : filing.documentId ? <>
          <p className="text-sm text-muted-foreground">{filing.applicationId
            ? "Continue the linked setup and review the signed PDF and confirmed terms."
            : "Review this filed agreement in tenancy setup. The renters who signed are filled in for you; add the lease dates and rent."}</p>
          {filing.applicationId ? filing.applicationSetupId ? (
            <Button asChild><Link href={`/app/rentals/${filing.unitId}/setup?setupId=${filing.applicationSetupId}`}>Continue application lease setup</Link></Button>
          ) : <p className="text-sm">The original application lease setup is unavailable to this account.</p>
          : <Button asChild><Link href={{ pathname: "/app/leases/record", query: {
            propertyId: filing.propertyId, unitId: filing.unitId,
            ...(!agreement.applicationLinked ? { versionId: agreement.sourceVersionId, agreementId: agreement.agreementId } : {}),
          } }}>Continue to tenancy setup</Link></Button>}
        </> : <>
          <p className="text-sm text-muted-foreground"><Link className="underline" href={mfaHref}>Verify with MFA</Link> to file the agreement.</p>
          <AgreementFilingForm agreementId={agreement.agreementId} organizationId={organizationId} />
        </>}
    </section> : null}
    {agreement.iSigned && open ? <p role="status" className="rounded-xl border p-4 text-sm">{copy.recorded}</p> : null}
    {surface === "participant" && agreement.status === "expired" ? <p className="text-sm text-muted-foreground">
      {copy.expired}
    </p> : null}
    {maySign ? <section className="grid gap-4 rounded-xl border bg-card p-4 sm:p-6">
      <h2 className="text-xl font-semibold" lang={agreement.myCapacity === "landlord" ? "en" : displayLocale}>{agreement.myCapacity === "landlord" ? "Sign as landlord" : copy.signer}</h2>
      {agreement.myCapacity === "landlord" ? <p className="text-sm text-muted-foreground"><Link className="underline" href={mfaHref}>Verify with MFA</Link> before signing.</p> : null}
      <AgreementSignatureForm key={[agreement.agreementId, agreement.sourceVersionId, agreement.sourceSha256, consent.version, actorId].join(":")}
        agreement={agreement} consent={consent} surface={surface} organizationId={organizationId} actorId={actorId} locale={displayLocale} />
    </section> : null}
    {open && surface === "operator" ? <AgreementCloseForm agreementId={agreement.agreementId} organizationId={organizationId} actionKind="void" /> : null}
    {open && surface === "participant" && agreement.myCapacity === "lessee" && !agreement.iSigned
      ? <div lang="en"><AgreementCloseForm agreementId={agreement.agreementId} organizationId={null} actionKind="declined" /></div> : null}
  </div>;
}
