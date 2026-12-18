import { randomUUID } from "node:crypto";
import Link from "next/link";
import { z } from "zod";
import { redirect } from "next/navigation";
import { IMPORT_COPY } from "@/app/app/imports/import-copy";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/crecy/page-header";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getOrganizationContext } from "@/lib/organization/context";
import { getAssistedCutoverReview, getAssistedImportStage, getAssistedPossessionPropertyDetail, getAssistedPossessionPropertyPage, getAssistedPossessionReceipt, getAssistedStageActorId, getAssistedWorkspaceCase } from "@/lib/data/assisted-implementation";
import { getImportJobDetail } from "@/lib/data/imports";
import { ImplementationForm } from "./implementation-form";
import { CutoverReviewForm } from "./cutover-review-form";
import { ImportStageCard } from "./import-stage-card";
import { PossessionStageForm } from "./possession-stage-form";
import { assistedImplementationPath as path, canceledImportStageReceiptHref, possessionPropertiesHref, possessionReceiptHref, possessionRecoveryHref } from "./possession-navigation";
import { PossessionRecovery, PossessionStageReceipt } from "./possession-recovery";
import type { Metadata } from "next";

const queryUuid = z.uuid().transform((id) => id.toLowerCase());
type QueryValue = string | string[];

export const metadata: Metadata = { title: "Assisted setup" };

export default async function AssistedImplementationPage({
  searchParams,
}: { searchParams: Promise<{
  importJob?: QueryValue;
  possessionProperty?: QueryValue;
  possessionAfter?: QueryValue;
  possessionPropertyAfter?: QueryValue;
  possessionReceipt?: QueryValue;
  stageReceipt?: QueryValue;
  lang?: QueryValue;
}> }) {
  const context = await getOrganizationContext();
  if (context.state !== "active") redirect("/app");
  const workspace = context.active;
  const query = await searchParams;
  const locale = authEntryLocale(query.lang);
  const receiptCopy = IMPORT_COPY[locale].stageReceipt;
  const requestsStageReceipt = query.stageReceipt !== undefined;
  const receiptJob = queryUuid.safeParse(query.stageReceipt).data;
  const importJob = queryUuid.safeParse(query.importJob).data;
  const propertyId = queryUuid.safeParse(query.possessionProperty).data;
  const after = queryUuid.safeParse(query.possessionAfter).data;
  const propertyAfter = queryUuid.safeParse(query.possessionPropertyAfter).data;
  const requestsTenancies = query.possessionProperty !== undefined || query.possessionAfter !== undefined;
  const requestsPropertyPage = query.possessionPropertyAfter !== undefined;
  const requestsPossession = requestsTenancies || requestsPropertyPage;
  const requestsPossessionReceipt = query.possessionReceipt !== undefined;
  const receiptProperty = queryUuid.safeParse(query.possessionReceipt).data;
  // Keep invalid scope invalid through MFA, without echoing its supplied value.
  const recoveryHref = requestsStageReceipt
    ? canceledImportStageReceiptHref(receiptJob ?? "", locale)
    : requestsPossessionReceipt ? possessionReceiptHref(requestsPossession ? "" : receiptProperty ?? "", importJob ?? "")
      : requestsTenancies ? possessionRecoveryHref(requestsPropertyPage ? "" : propertyId ?? "", query.importJob === undefined ? undefined : importJob ?? "",
      query.possessionAfter === undefined ? undefined : after ?? "")
    : requestsPropertyPage ? possessionPropertiesHref(importJob ?? "", propertyAfter ?? "")
      : path + (importJob ? `?importJob=${importJob}` : "");
  const state = await getAssistedWorkspaceCase(workspace.organizationId);
  const item = state.mode === "ready" ? state.workspaceCase : null;
  const accessNotice = state.mode === "mfa" ? (
    <Alert variant="info"><AlertTitle>Verify your authenticator</AlertTitle>
      <AlertDescription>
        <Link className="underline" href={`/settings/security/mfa?returnTo=${encodeURIComponent(recoveryHref)}`}>
          Continue to security check
        </Link>
      </AlertDescription>
    </Alert>
  ) : state.mode === "forbidden"
    ? <Alert variant="destructive"><AlertTitle>Workspace ownership required</AlertTitle></Alert>
    : state.mode === "error"
      ? <Alert variant="destructive"><AlertTitle>Implementation settings unavailable</AlertTitle></Alert>
      : null;

  if (requestsStageReceipt) {
    const stage = item && receiptJob ? await getAssistedImportStage(workspace.organizationId, receiptJob) : null;
    const receipt = stage?.importStatus === "canceled" && stage.latest?.state === "canceled" ? stage.latest : null;
    const importsHref = locale === "es-MX" ? "/app/imports?lang=es-MX" : "/app/imports";
    return <main lang={locale} className="mx-auto max-w-4xl space-y-6 gutter-5 py-8">
      <PageHeader title={receiptCopy.title} description={workspace.displayName}
        actions={<Button asChild variant="outline"><Link href={importsHref}>{IMPORT_COPY[locale].center}</Link></Button>} />
      {accessNotice ? <div lang="en-US">{accessNotice}</div> : null}
      {receipt ? (
        <Card><CardContent className="space-y-4 pt-6">
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div><dt>{receiptCopy.receiptId}</dt><dd className="break-all font-mono text-xs">{receipt.actionId}</dd></div>
            <div><dt>{receiptCopy.version}</dt><dd>{receipt.version}</dd></div>
            <div><dt>{receiptCopy.proof}</dt><dd className="break-all font-mono text-xs">{receipt.proofHash}</dd></div>
            <div><dt>{receiptCopy.recordedAt}</dt><dd><time dateTime={receipt.recordedAt}>{new Date(receipt.recordedAt).toISOString()}</time></dd></div>
          </dl>
          <Link className="block text-sm underline" href={`/app/imports/${receiptJob}${locale === "es-MX" ? "?lang=es-MX" : ""}`}>{receiptCopy.openImport}</Link>
        </CardContent></Card>
      ) : state.mode === "ready" ? (
        <Alert variant="info"><AlertTitle>{receiptCopy.unavailable}</AlertTitle></Alert>
      ) : null}
    </main>;
  }

  if (requestsPossessionReceipt) {
    const receipt = item && importJob && receiptProperty && !requestsPossession
      ? await getAssistedPossessionReceipt(workspace.organizationId, importJob, receiptProperty) : null;
    return <main className="mx-auto max-w-4xl space-y-6 gutter-5 py-8">
      <PageHeader title="Recorded possession receipt" description={workspace.displayName}
        actions={<Button asChild variant="outline"><Link href={path}>Assisted implementation</Link></Button>} />
      {accessNotice}
      {receipt ? <PossessionStageReceipt receipt={receipt} /> : state.mode === "ready" ? (
        <Alert variant="info"><AlertTitle>This possession receipt is unavailable</AlertTitle></Alert>
      ) : null}
    </main>;
  }

  const latestValidation = item?.latestValidation;
  const currentJobId = latestValidation?.importJobId;
  const currentPossessionHref = currentJobId ? possessionPropertiesHref(currentJobId) : path;
  const header = <PageHeader title="Assisted implementation" description={workspace.displayName}
    actions={<Button asChild variant="outline"><Link href="/app/imports">Import center</Link></Button>} />;

  const mismatchedJob = (query.importJob !== undefined || requestsPropertyPage) && importJob !== currentJobId;
  const invalidPossessionScope = !currentJobId || mismatchedJob || (requestsTenancies && (!propertyId || requestsPropertyPage));
  if (item && requestsPossession && invalidPossessionScope) {
    const next = currentJobId && propertyId ? possessionRecoveryHref(propertyId, currentJobId) : currentPossessionHref;
    const savedReceipt = importJob && propertyId && !requestsPropertyPage
      ? await getAssistedPossessionReceipt(workspace.organizationId, importJob, propertyId) : null;
    return <main className="mx-auto max-w-4xl space-y-6 gutter-5 py-8">
      {header}
      <Alert id="scheduled-possession" variant="info">
        <AlertTitle>This scheduled possession link is unavailable</AlertTitle>
        <AlertDescription className="space-y-2">
          {savedReceipt ? <Link className="block underline" href={possessionReceiptHref(savedReceipt.propertyId, savedReceipt.importJobId)} prefetch={false}>
            View recorded possession receipt
          </Link> : null}
          <Link className="block underline" href={next} prefetch={false}>
            {currentJobId ? "Review the current import" : "Return to assisted implementation"}
          </Link>
        </AlertDescription>
      </Alert>
    </main>;
  }

  const invalidAfter = query.possessionAfter !== undefined && !after;
  const invalidPropertyAfter = requestsPropertyPage && !propertyAfter;
  const requestedValidationJob = requestsPossession ? undefined : importJob;
  const stageJobId = importJob ?? currentJobId;
  const [cutover, stagePage, selectedImport, importStage, possessionDetail, actorId] = await Promise.all([
    currentJobId ? getAssistedCutoverReview(workspace.organizationId) : null,
    currentJobId && !invalidPropertyAfter
      ? getAssistedPossessionPropertyPage(workspace.organizationId, currentJobId, latestValidation.receiptId, propertyAfter, propertyId) : null,
    item?.acceptingValidation && requestedValidationJob ? getImportJobDetail(workspace.organizationId, requestedValidationJob) : null,
    item && stageJobId ? getAssistedImportStage(workspace.organizationId, stageJobId) : null,
    currentJobId && propertyId && !invalidAfter ? getAssistedPossessionPropertyDetail(workspace.organizationId, currentJobId, propertyId, after) : null,
    item && stageJobId ? getAssistedStageActorId() : null,
  ]);
  const currentPage = stagePage?.mode === "ready" ? stagePage : null;
  const stages = currentPage?.selected && !currentPage.items.some((stage) => stage.propertyId === currentPage.selected?.propertyId)
    ? [currentPage.selected, ...currentPage.items] : currentPage?.items ?? [];
  const propertyCursorUnavailable = invalidPropertyAfter || stagePage?.mode === "invalid_cursor";
  const readProof = cutover?.proof;
  const proof = readProof && readProof.importJobId === currentJobId && readProof.validationReceiptId === latestValidation?.receiptId
    ? readProof : null;
  const latestReview = readProof && !proof ? null : cutover?.latestReview;
  const currentReview = proof && latestReview?.current ? latestReview : null;
  const selectedProperty = currentPage?.selected;
  const cutoverContinuation = proof && selectedProperty ? {
    returnImportJobId: proof.importJobId, returnPropertyId: selectedProperty.propertyId,
    returnTenancyAfter: possessionDetail?.mode === "ready" ? after : undefined,
  } : proof && currentPage && propertyAfter ? { returnImportJobId: proof.importJobId, returnPropertyAfter: propertyAfter } : undefined;
  const readyImport = selectedImport?.mode === "ready" && selectedImport.job?.status === "ready"
    && selectedImport.job.validationHash ? { ...selectedImport.job, validationHash: selectedImport.job.validationHash } : null;
  return (
    <main className="mx-auto max-w-4xl space-y-6 gutter-5 py-8">
      {header}
      {accessNotice}
      {item && stageJobId && !actorId ? <Alert variant="info"><AlertDescription>
        Sign in again to record import or possession stages.
      </AlertDescription></Alert> : null}
      {state.mode === "ready" && !item ? (
        <Card><CardHeader><CardTitle>Link the accepted assessment</CardTitle></CardHeader><CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Use the reference from your assessment receipt after the validation handoff. Sign in with the verified work email on the request.
          </p>
          <ImplementationForm key={`claim-${workspace.organizationId}-${importJob ?? ""}`}
            organizationId={workspace.organizationId} operationKey={randomUUID()}
            requestedImport={importJob} />
        </CardContent></Card>
      ) : null}
      {item ? (
        <Card><CardHeader><CardTitle>Import validation</CardTitle></CardHeader><CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">Assessment <span className="break-all font-mono">{item.assessmentId}</span></p>
          {item.latestValidation ? (
            <p className="text-sm">
              {item.latestValidation.current ? "Current validation recorded" : "Recorded validation has changed"}
              {" · "}<Link className="underline" href={`/app/imports/${item.latestValidation.importJobId}`}>View import</Link>
            </p>
          ) : null}
          {item.acceptingValidation ? (
            <p className="text-sm text-muted-foreground">
              Validate your source rows in the import center and leave the job ready for review pending authorized cutover.
            </p>
          ) : <p className="text-sm text-muted-foreground">This assessment is available for historical review.</p>}
          {readyImport && !(item.latestValidation?.current && item.latestValidation.importJobId === readyImport.id) ? (
            <>
              <p className="text-sm font-medium">{readyImport.sourceTitle}</p>
              <p className="break-all font-mono text-xs">{readyImport.validationHash}</p>
              <ImplementationForm key={`validation-${workspace.organizationId}-${item.assessmentId}-${readyImport.id}-${item.revision}-${readyImport.validationHash}`}
                organizationId={workspace.organizationId} operationKey={randomUUID()}
                validation={{ assessmentId: item.assessmentId, importJobId: readyImport.id,
                  validationHash: readyImport.validationHash, revision: item.revision }} />
            </>
          ) : null}
          {item.acceptingValidation && requestedValidationJob && !readyImport && !importStage?.latest
            && proof?.importJobId !== requestedValidationJob ? (
            <Alert variant="destructive"><AlertTitle>Import validation unavailable</AlertTitle>
              <AlertDescription>Open the exact ready job in this workspace to continue.</AlertDescription></Alert>
          ) : null}
        </CardContent></Card>
      ) : null}
      {item && stageJobId && importStage && (importStage.proof || importStage.latest) ? (
        <ImportStageCard organizationId={workspace.organizationId} actorId={actorId} assessmentId={item.assessmentId}
          importJobId={stageJobId} stage={importStage} />
      ) : null}
      {item && (proof || latestReview) ? (
        <Card><CardHeader><CardTitle>Completed import review</CardTitle></CardHeader><CardContent className="space-y-4">
          {latestReview ? (
            <p className="text-sm">
              {latestReview.current ? "Current cutover review recorded" : "Historical cutover review"}
              {" · "}<time dateTime={latestReview.recordedAt}>{new Date(latestReview.recordedAt).toLocaleDateString()}</time>
            </p>
          ) : null}
          {latestReview && !latestReview.current ? (
            <details className="space-y-2 rounded-md border p-3 text-sm">
              <summary className="cursor-pointer font-medium">Recorded cutover receipt</summary>
              <dl className="space-y-2">
                <div><dt>Review receipt ID</dt><dd className="break-all font-mono text-xs">{latestReview.reviewId}</dd></div>
                <div><dt>Reviewed proof SHA-256</dt><dd className="break-all font-mono text-xs">{latestReview.proofHash}</dd></div>
              </dl>
            </details>
          ) : null}
          {proof ? <>
            <p className="text-sm text-muted-foreground">
              <Link className="underline" href={`/app/imports/${proof.importJobId}`}>Completed combined import</Link>
              {" · "}<time dateTime={proof.committedAt}>{new Date(proof.committedAt).toLocaleDateString()}</time>
            </p>
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div><dt>Linked properties and units</dt><dd className="font-semibold">{proof.properties} properties · {proof.units} units</dd></div>
              <div><dt>Linked tenancies</dt><dd className="font-semibold">{proof.tenancies} total · {proof.scheduledTenancies} scheduled</dd></div>
              <div><dt>Clean filed agreements</dt><dd className="font-semibold">{proof.cleanAgreements} of {proof.tenancies}</dd></div>
              <div><dt>Imported opening balances</dt><dd className="font-semibold">{proof.openingBalances} original postings verified · {proof.reversedOpeningBalances} later reversed</dd></div>
            </dl>
            <details className="space-y-2 rounded-md border p-3 text-sm">
              <summary className="cursor-pointer font-medium">Exact import evidence</summary>
              <dl className="space-y-2">
                <div><dt>Validation SHA-256</dt><dd className="break-all font-mono text-xs">{proof.validationHash}</dd></div>
                <div><dt>Source version</dt><dd className="break-all font-mono text-xs">{proof.sourceVersionId}</dd></div>
                <div><dt>Source SHA-256</dt><dd className="break-all font-mono text-xs">{proof.sourceSha256}</dd></div>
                <div><dt>Current cutover proof SHA-256</dt><dd className="break-all font-mono text-xs">{proof.proofHash}</dd></div>
                <div><dt>Import report reference</dt><dd className="break-all font-mono text-xs">{proof.reportDocumentId}</dd></div>
              </dl>
              {proof.sourceDocumentId ? <a className="underline" href={`/api/v1/documents/${proof.sourceDocumentId}/download?versionId=${proof.sourceVersionId}`}>
                Download exact source file
              </a> : null}
            </details>
            {currentReview ? null : (
              <CutoverReviewForm key={`${workspace.organizationId}-${item.assessmentId}-${proof.validationReceiptId}-${proof.proofHash}`}
                organizationId={workspace.organizationId} assessmentId={item.assessmentId}
                validationReceiptId={proof.validationReceiptId} proofHash={proof.proofHash} operationKey={randomUUID()} continuation={cutoverContinuation} />
            )}
          </> : null}
        </CardContent></Card>
      ) : null}
      {currentJobId && (stages.length || propertyId || requestsPropertyPage || stagePage?.mode === "unavailable") ? <Card id="scheduled-possession"><CardHeader><CardTitle>Scheduled possession</CardTitle></CardHeader><CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">Hold a property’s imported tenancies while all are scheduled. Before releasing a hold, file each signed agreement and record a current cutover review.</p>
        {propertyCursorUnavailable ? <p role="status" className="text-sm">
          This page of properties is no longer available. {" "}<Link className="underline" href={currentPossessionHref}>Return to first properties</Link>
        </p> : null}
        {stagePage?.mode === "unavailable" ? <p role="status" className="text-sm">
          Scheduled possession properties are unavailable. {" "}<Link className="underline" href={currentPossessionHref}>Reload current properties</Link>
        </p> : null}
        {propertyId && currentPage && !currentPage.selected ? <p role="status" className="text-sm">
          This property is unavailable in the current import. {" "}<Link className="underline" href={currentPossessionHref}>View current imported properties</Link>
        </p> : null}
        <ul className="divide-y">
          {stages.map(stage => {
            const allScheduled = stage.scheduled === stage.tenancies && stage.tenancies <= 100;
            const ready = allScheduled && (stage.state !== "held" || stage.cleanAgreements === stage.tenancies);
            const detail = stage.propertyId === propertyId
              ? invalidAfter ? { mode: "invalid_cursor" } as const : possessionDetail : null;
            return <li className="space-y-2 py-3" key={stage.propertyId}>
              <h3 className="font-medium">{stage.propertyName}</h3>
              <p className="text-sm">
                {stage.state === "held" ? "Hold recorded" : stage.state === "released" ? "Hold released" : "No hold recorded"}
                {" · "}{stage.scheduled} of {stage.tenancies} scheduled · {stage.cleanAgreements} signed agreements filed
              </p>
              {stage.recordedAt ? <time className="block text-xs text-muted-foreground" dateTime={stage.recordedAt}>
                {new Date(stage.recordedAt).toLocaleDateString()}
              </time> : null}
              {detail ? (
                <PossessionRecovery detail={detail} propertyId={stage.propertyId} importJobId={currentJobId} after={after} />
              ) : <Link className="inline-block text-sm underline" href={possessionRecoveryHref(stage.propertyId, currentJobId)}>Review imported tenancies</Link>}
              {stage.propertyId === propertyId && stage.state ? (
                <Link className="block text-sm underline" href={possessionReceiptHref(stage.propertyId, currentJobId)} prefetch={false}>
                  View recorded possession receipt
                </Link>
              ) : null}
              {actorId && ready && proof && currentReview ? <PossessionStageForm
                key={`${workspace.organizationId}-${actorId}-${currentJobId}-${stage.propertyId}-${stage.version}-${currentReview.reviewId}-${proof.proofHash}`}
                organizationId={workspace.organizationId} actorId={actorId} importJobId={currentJobId} propertyId={stage.propertyId}
                possessionAfter={detail?.mode === "ready" ? after : undefined}
                reviewId={currentReview.reviewId} proofHash={proof.proofHash} version={stage.version}
                state={stage.state === "held" ? "released" : "held"} operationKey={randomUUID()} /> : null}
            </li>;
          })}
        </ul>
        {currentPage && (currentPage.nextId || propertyAfter) ? <nav aria-label="Scheduled possession property pages" className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
          {propertyAfter ? <Link className="underline" href={currentPossessionHref}>First properties</Link> : null}
          {currentPage.nextId ? <Link className="underline" rel="next" href={possessionPropertiesHref(currentJobId, currentPage.nextId)}>Next properties</Link> : null}
        </nav> : null}
      </CardContent></Card> : null}
    </main>
  );
}
