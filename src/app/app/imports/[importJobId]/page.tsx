import { randomUUID } from "node:crypto";
import Link from "next/link";
import { ArrowLeft, CircleAlert, Download, ShieldCheck } from "lucide-react";
import { ImportWorkflow } from "./import-workflow";
import { CancelImportForm } from "./cancel-import-form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { canceledImportStageReceiptHref } from "@/app/settings/assisted-implementation/possession-navigation";
import { authEntryLocale, type AuthEntryLocale } from "@/lib/auth/entry-locale";
import { getImportCancellation, getImportJobDetail } from "@/lib/data/imports";
import { importRowPreview } from "@/lib/imports/money";
import { getOrganizationContext } from "@/lib/organization/context";
import { workspaceHomePath } from "@/lib/organization/onboarding-copy";
import { portalHref } from "@/lib/portal-href";
import { importTypes } from "@/lib/validation/imports";
import { IMPORT_COPY, SPANISH_IMPORT_HEADINGS, SPANISH_IMPORT_STATUS, SPANISH_ROW_ACTION } from "../import-copy";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Import", "Importación");

export const dynamic = "force-dynamic";

function badgeVariant(status: string): "success" | "warning" | "info" | "neutral" {
  if (status === "completed") return "success";
  if (status === "failed") return "warning";
  if (status === "ready") return "info";
  return "neutral";
}


/** Each leg is named for what it does, so a job's own header is never another leg's label. */
const IMPORT_TYPE_HEADINGS: Record<string, string> = {
  portfolio: "Portfolio import",
  combined: "Combined portfolio import",
  leases: "Occupied lease import",
  residents: "Resident roster import",
  opening_balances: "Opening balance import",
};

/**
 * Report whatever the commit actually returned rather than what one leg happens to produce — a
 * combined commit creates properties, units, tenancies AND opening balances, and a summary hard-coded
 * to one leg's shape silently hides the rest.
 */
function summarizeCommitted(committed: Record<string, number> | null | undefined, locale: AuthEntryLocale) {
  const copy = IMPORT_COPY[locale];
  const written = Object.entries(copy.committedLabels).flatMap(([key, [singular, plural]]) => {
    const count = Number(committed?.[key] ?? 0);
    return count > 0 ? [`${count} ${count === 1 ? singular : plural}`] : [];
  });
  return copy.committedSummary(written.join(", "));
}

export default async function ImportDetailPage({ params, searchParams }: {
  params: Promise<{ importJobId: string }>;
  searchParams: Promise<{ lang?: string | string[] }>;
}) {
  const [context, { importJobId }, query] = await Promise.all([getOrganizationContext(), params, searchParams]);
  const locale = authEntryLocale(query.lang);
  const copy = IMPORT_COPY[locale];
  const spanish = locale === "es-MX";
  const organizationId = context.active?.organizationId ?? null;
  const state = await getImportJobDetail(organizationId, importJobId);
  if (!state.job) return <div lang={locale} className="mx-auto max-w-3xl">
    <Alert variant="destructive"><CircleAlert aria-hidden="true" className="h-5 w-5" />
      <AlertTitle>{copy.notFound}</AlertTitle>
      <AlertDescription>{copy.notFoundHelp}{state.requestId ? ` ${copy.request} ${state.requestId}.` : ""}</AlertDescription>
    </Alert>
  </div>;
  const job = state.job;
  const cancellation = state.mode === "ready" && organizationId && context.active?.roleCode === "org_owner"
    && job.status !== "completed" && job.status !== "committing" ? await getImportCancellation(organizationId, job.id) : null;
  const cancellationReview = cancellation?.mode === "ready" && cancellation.review.status === job.status ? cancellation.review : null;
  const type = importTypes.find((value) => value === job.importType) ?? "portfolio";
  const heading = spanish ? SPANISH_IMPORT_HEADINGS[type] : IMPORT_TYPE_HEADINGS[type];
  const statusLabel = spanish && Object.hasOwn(SPANISH_IMPORT_STATUS, job.status) ? SPANISH_IMPORT_STATUS[job.status] : job.status;
  const totals = job.summary.totals ?? { rows: 0, valid: 0, warnings: 0, errors: 0, creates: 0, updates: 0, skips: 0 };
  const committed = job.summary.commitResponse?.committed;
  const metrics = [
    [totals.rows, copy.rows, ""],
    [totals.valid, copy.valid, "text-success"],
    [totals.creates, copy.creates, "text-primary"],
    [totals.errors, copy.errors, "text-destructive"],
  ] as const;
  return (
    <div lang={locale} className="mx-auto max-w-7xl space-y-6">
      <Button asChild variant="ghost" size="sm"><Link href={portalHref("/app/imports", locale)}><ArrowLeft aria-hidden="true" className="h-4 w-4" />{copy.center}</Link></Button>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold text-primary">{heading}</p>
            <Badge variant={badgeVariant(job.status)}>{statusLabel}</Badge>
          </div>
          <h1 className="mt-1 break-words text-3xl font-semibold tracking-[-0.035em]">{job.sourceTitle}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{copy.originalRetained} · {copy.job} <span className="font-mono">{job.id.slice(0, 8)}</span></p>
        </div>
        {job.sourceDocumentVersionId ? <Button asChild variant="outline" className="w-full sm:w-auto">
          <Link href={`/api/v1/documents/${job.sourceDocumentId}/download?versionId=${encodeURIComponent(job.sourceDocumentVersionId)}`}>
            <Download aria-hidden="true" className="h-4 w-4" />{copy.sourceDocument}
          </Link>
        </Button> : state.mode === "ready" ? <p className="text-sm text-muted-foreground">{copy.originalUnavailable}</p> : null}
      </div>
      {state.mode === "setup" ? <Alert variant="info">
        <CircleAlert aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.detailPreview}</AlertTitle><AlertDescription>{copy.detailPreviewHelp}</AlertDescription>
      </Alert> : null}
      {job.errorMessage ? <Alert variant="destructive">
        <CircleAlert aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.commitFailed}</AlertTitle>
        <AlertDescription><span lang={spanish ? "en-US" : undefined}>{job.errorMessage}</span> {copy.noPartial}</AlertDescription>
      </Alert> : null}
      {state.mode === "ready" && job.status === "ready" && !cancellationReview?.assisted && context.active?.roleCode === "org_owner"
        && context.active.customerPath === "property_manager" ? (
        <Button asChild variant="outline" size="sm">
          <Link href={`/settings/assisted-implementation?importJob=${job.id}`}>{copy.assistedReview}</Link>
        </Button>
      ) : null}
      {job.status === "completed" ? <Alert variant="info">
        <ShieldCheck aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.completed}</AlertTitle>
        <AlertDescription>
          <p>{summarizeCommitted(committed, locale)} {copy.reportRetained}</p>
          {state.mode === "ready" && job.importType === "portfolio" && context.active?.customerPath === "property_manager" ?
            <Link href={workspaceHomePath(locale)} className="mt-2 inline-block font-semibold underline underline-offset-4">{copy.openCommandCenter}</Link> : null}
        </AlertDescription>
      </Alert> : null}
      {job.status === "canceled" ? <Alert variant="info"><AlertTitle>{copy.canceled}</AlertTitle>
        {cancellationReview?.canceledAt ? <AlertDescription>{copy.canceledAt} <time dateTime={cancellationReview.canceledAt}>
          {new Date(cancellationReview.canceledAt).toISOString().slice(0, 10)}
        </time></AlertDescription> : null}
      </Alert> : null}
      {cancellationReview?.assisted ? <Button asChild variant="outline" size="sm">
        {job.status === "canceled"
          ? <Link href={canceledImportStageReceiptHref(job.id, locale)}>{copy.stageReceipt.view}</Link>
          : <Link href={`/settings/assisted-implementation?importJob=${job.id}`}>{copy.manageStage}</Link>}
      </Button> : null}
      {job.status !== "canceled" && cancellation?.mode === "mfa" ? <Button asChild variant="outline" size="sm">
        <Link href={`/settings/security/mfa?returnTo=${encodeURIComponent(`/app/imports/${job.id}`)}`}>{copy.verifyCancel}</Link>
      </Button> : null}
      {organizationId && cancellationReview?.revision ? <details className="space-y-3 rounded-xl border p-4">
        <summary className="cursor-pointer font-medium">{copy.cancel}</summary>
        <div lang="en-US"><CancelImportForm organizationId={organizationId} importJobId={job.id} revision={cancellationReview.revision} operationKey={randomUUID()} /></div>
      </details> : null}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
        {metrics.map(([value, label, color]) => <Card key={label}><CardContent className="p-4 sm:p-5">
          <p className={`font-mono text-2xl font-semibold ${color}`}>{value}</p>
          <p className="text-sm text-muted-foreground">{label}</p>
        </CardContent></Card>)}
      </div>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
        <Card className="overflow-hidden">
          <CardHeader className="flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div><CardTitle>{copy.rowReview}</CardTitle><CardDescription>{copy.rowReviewHelp} {totals.errors ? copy.rowErrorLanguage : ""}</CardDescription></div>
            {state.mode === "ready" && totals.errors ? (
              <Button asChild variant="outline" size="sm" className="w-full sm:w-auto">
                <a href={`/api/v1/imports/${job.id}/errors`}><Download aria-hidden="true" className="h-4 w-4" />{copy.errorCsv}</a>
              </Button>
            ) : null}
          </CardHeader>
          <div className="divide-y border-t">{job.rows.map((row) => (
            <div key={row.row} className="p-5">
              <div className="flex items-start gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-muted font-mono text-xs">{row.row}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{row.source["Property Name"] ?? row.source["property_name"] ?? Object.values(row.source)[0] ?? copy.row}</p>
                  <p className="mt-1 truncate text-sm text-muted-foreground">{importRowPreview(job.importType, job.sourceHeaders, row.source, job.mapping.columns ?? {})}</p>
                  {row.errors.map((error) => <p key={`${error.field}-${error.code}`} lang={spanish ? "en-US" : undefined} className="mt-2 text-sm font-medium text-destructive">
                    {error.field ? `${error.field}: ` : ""}{error.message}
                  </p>)}
                </div>
                {row.action ? <Badge variant={row.action === "error" ? "warning" : row.action === "skip" ? "neutral" : "info"}>
                  {spanish && Object.hasOwn(SPANISH_ROW_ACTION, row.action) ? SPANISH_ROW_ACTION[row.action] : row.action.replaceAll("_", " ")}
                </Badge> : null}
              </div>
            </div>
          ))}</div>
        </Card>
        <Card className="h-fit">
          <CardHeader><CardTitle>{copy.mapping}</CardTitle><CardDescription>{copy.mappingHelp}</CardDescription></CardHeader>
          <CardContent><ImportWorkflow jobId={job.id} importType={job.importType} headers={job.sourceHeaders} currentMapping={job.mapping.columns ?? {}}
            currentOptions={job.mapping.options} status={job.status} validationHash={job.validationHash} disabled={state.mode !== "ready"} locale={locale} /></CardContent>
        </Card>
      </div>
    </div>
  );
}
