import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Camera, CircleAlert, Clock3, ExternalLink, FileCheck2, FileImage, FileText, ShieldCheck } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { OwnerShell } from "@/components/owner/owner-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getOwnerApprovalDetail } from "@/lib/data/owner-approvals";
import { portalHref } from "@/lib/portal-href";
import {
  ownerApprovalCopy, ownerApprovalStatus, ownerApprovalType, ownerApprovalWorkOrderState, ownerEvidenceSize, ownerEvidenceType,
} from "../approval-copy";
import { OwnerApprovalForm } from "./owner-approval-form";
import { localizedTitle } from "@/lib/page-title";
import { formatPropertyDay, formatWorkOrderVisitTime } from "@/lib/operations/work-order-visits";

export const generateMetadata = localizedTitle("Approval request", "Solicitud de aprobación");

export const dynamic = "force-dynamic";

export default async function OwnerApprovalDetailPage({ params, searchParams }: {
  params: Promise<{ approvalId: string }>;
  searchParams: Promise<{ lang?: string | string[]; view?: string | string[] }>;
}) {
  const { approvalId } = await params;
  const detail = await getOwnerApprovalDetail(approvalId);
  if (detail.mode === "ready" && !detail.item) notFound();
  const item = detail.item;
  const query = await searchParams;
  const locale = authEntryLocale(query.lang);
  const copy = ownerApprovalCopy[locale];
  const listPath = "/owner/approvals";
  const listHref = locale === "es-MX" && query.view === "history"
    ? { pathname: listPath, query: { view: "history", lang: locale } }
    : portalHref(listPath, locale);
  // Times read in the property's own zone, with its abbreviation; never the server's UTC unlabeled.
  const zone = item?.propertyTimeZone;
  const when = (value: string) => formatWorkOrderVisitTime(value, zone, locale);
  const evidence = item ? detail.evidence ?? [] : [];
  // Resident photos carry no title, so they are numbered in the order shown.
  const residentNumber = new Map(evidence.filter((file) => file.source === "resident").map((file, index) => [file.documentId, index + 1]));
  const fileLabel = (file: (typeof evidence)[number]) =>
    file.source === "resident" ? copy.residentPhoto(residentNumber.get(file.documentId) ?? 1) : file.title;

  return (
    <OwnerShell chromeLocale={locale} chromeTitle={copy.chromeTitle} chromeDescription={copy.detailChrome}>
      <div lang={locale} className="space-y-7">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href={listHref}><ArrowLeft aria-hidden="true" className="h-4 w-4" />{copy.approvals}</Link>
        </Button>

        {detail.mode === "setup" ? (
          <Alert variant="info">
            <ShieldCheck aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.preview}</AlertTitle>
            <AlertDescription>{copy.detailPreview}</AlertDescription>
          </Alert>
        ) : null}

        {detail.mode === "error" || !item ? (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.detailUnavailable}</AlertTitle>
            <AlertDescription>{copy.refresh} {copy.request(detail.requestId)}</AlertDescription>
          </Alert>
        ) : (
          <>
            <PageHeader
              context={`${item.ownerName} · ${item.propertyName}${item.unitCode ? ` · ${copy.unit} ${item.unitCode}` : ""}`}
              title={copy.detailTitle}
              description={copy.detailDescription}
              meta={`${item.workOrderReference} · ${ownerApprovalType(item.approvalType, locale)}`}
              actions={(
                <Badge variant={item.status === "approved" ? "success" : item.status === "rejected" ? "neutral" : "warning"}>
                  {ownerApprovalStatus(item.status, locale, true)}
                </Badge>
              )}
            />

            <article className="overflow-hidden border-y bg-card sm:rounded-xl sm:border lg:grid lg:grid-cols-[minmax(0,1.35fr)_minmax(330px,.65fr)]">
              <div className="min-w-0">
                <section aria-labelledby="requested-scope-heading" className="px-5 py-6 sm:px-6 sm:py-7">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <FileCheck2 aria-hidden="true" className="h-4 w-4 text-primary" />
                    <span>{ownerApprovalType(item.approvalType, locale)}</span>
                  </div>
                  <h2 id="requested-scope-heading" className="mt-4 text-lg font-semibold tracking-[-0.02em]">{copy.scope}</h2>
                  <p className="mt-3 max-w-3xl text-base leading-7 text-foreground">{item.scope}</p>
                </section>

                <section aria-label={copy.facts} className="grid border-t sm:grid-cols-3">
                  <div className="border-b px-5 py-5 sm:border-r sm:border-b-0 sm:px-6">
                    <p className="text-xs font-medium text-muted-foreground">{copy.amount}</p>
                    {item.amountMinor !== null && item.currencyCode ? (
                      <p data-financial-value className="mt-2 text-2xl font-semibold tracking-[-0.04em] text-[var(--finance-accent)]">{new Intl.NumberFormat(locale, { style: "currency", currency: item.currencyCode }).format(item.amountMinor / 100)}</p>
                    ) : <p className="mt-2 text-sm font-medium">{copy.noAmount}</p>}
                  </div>
                  <div className="border-b px-5 py-5 sm:border-r sm:border-b-0 sm:px-6">
                    <p className="text-xs font-medium text-muted-foreground">{copy.evidence}</p>
                    <p className="mt-2 flex items-center gap-2 text-base font-semibold"><Camera aria-hidden="true" className="h-4 w-4 text-muted-foreground" />{copy.files(item.evidenceCount)}</p>
                    {item.evidenceCount > 0 && evidence.length === 0
                      ? <p className="mt-1 text-xs leading-5 text-muted-foreground">{copy.evidenceAsk}</p> : null}
                  </div>
                  <div className="px-5 py-5 sm:px-6">
                    <p className="text-xs font-medium text-muted-foreground">{copy.workOrderState}</p>
                    <p className="mt-2 text-sm font-semibold">{ownerApprovalWorkOrderState(item.workOrderStatus, locale)}</p>
                  </div>
                </section>

                {evidence.length > 0 ? (
                  <section aria-labelledby="evidence-files-heading" className="border-t px-5 py-6 sm:px-6">
                    <h2 id="evidence-files-heading" className="text-sm font-semibold">{copy.evidenceFiles}</h2>
                    <ul className="mt-4 divide-y rounded-lg border">
                      {evidence.map((file) => {
                        const FileIcon = file.mimeType.startsWith("image/") ? FileImage : FileText;
                        const uploaded = new Date(file.uploadedAt);
                        return (
                          <li key={file.documentId} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                            <div className="flex min-w-0 items-start gap-3">
                              <FileIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                              <div className="min-w-0">
                                <p className="break-words text-sm font-medium">{fileLabel(file)}</p>
                                <p className="mt-0.5 text-xs text-muted-foreground">
                                  {ownerEvidenceType(file.mimeType, locale)} · {ownerEvidenceSize(file.sizeBytes, locale)}
                                  {Number.isNaN(uploaded.getTime()) ? null : (
                                    <> · <time dateTime={file.uploadedAt}>{copy.uploaded(formatPropertyDay(file.uploadedAt, zone, locale))}</time></>
                                  )}
                                </p>
                              </div>
                            </div>
                            <div className="shrink-0 pl-7 sm:pl-4">
                              {file.availability === "available" ? (
                                detail.mode === "ready" ? (
                                  <Button asChild variant="outline" size="sm">
                                    <a
                                      href={`/api/v1/owner-approvals/${encodeURIComponent(item.approvalRequestId)}/evidence/${encodeURIComponent(file.documentId)}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      aria-label={`${copy.open} ${fileLabel(file)} ${copy.newTab}`}
                                    >
                                      <ExternalLink aria-hidden="true" className="h-4 w-4" />
                                      {copy.open}
                                    </a>
                                  </Button>
                                ) : <p className="text-xs text-muted-foreground">{copy.previewFile}</p>
                              ) : file.availability === "checking" ? (
                                <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                                  <Clock3 aria-hidden="true" className="h-4 w-4" />{copy.checking}
                                </p>
                              ) : <p className="max-w-56 text-xs leading-5 text-muted-foreground">{copy.fileUnavailable}</p>}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ) : null}

                <div className="border-t px-5 py-4 lg:hidden">
                  <Button asChild className="w-full">
                    <a href="#owner-decision">{item.status === "pending" ? copy.review : copy.viewRecord}</a>
                  </Button>
                </div>

                <section aria-labelledby="chronology-heading" className="border-t px-5 py-6 sm:px-6">
                  <h2 id="chronology-heading" className="text-sm font-semibold">{copy.chronology}</h2>
                  <ol className="mt-5 border-l pl-5">
                    <li className="relative pb-6">
                      <span aria-hidden="true" className="absolute -left-[1.43rem] top-1 h-2.5 w-2.5 rounded-full border-2 border-card bg-primary" />
                      <p className="text-sm font-medium">{copy.requested}</p>
                      <time dateTime={item.requestedAt} className="mt-1 block text-xs text-muted-foreground">{when(item.requestedAt)}</time>
                    </li>
                    <li className="relative">
                      <span aria-hidden="true" className={`absolute -left-[1.43rem] top-1 h-2.5 w-2.5 rounded-full border-2 border-card ${item.decidedAt ? "bg-[var(--finance-accent)]" : "bg-muted-foreground/35"}`} />
                      <p className="text-sm font-medium">{item.decidedAt ? `${copy.recorded} · ${ownerApprovalStatus(item.status, locale, true)}` : copy.awaiting}</p>
                      {item.decidedAt
                        ? <time dateTime={item.decidedAt} className="mt-1 block text-xs text-muted-foreground">{when(item.decidedAt)}</time>
                        : <p className="mt-1 text-xs text-muted-foreground">{copy.noDecision}</p>}
                      {item.reason ? <p className="mt-3 border-l-2 border-[var(--finance-accent)] pl-3 text-sm leading-6 text-muted-foreground">{item.reason}</p> : null}
                    </li>
                  </ol>
                </section>
              </div>

              <aside id="owner-decision" aria-labelledby="decision-heading" className="scroll-mt-24 border-t bg-[var(--surface-subtle)]/45 lg:border-t-0 lg:border-l">
                <div className="sticky top-28 px-5 py-6 sm:px-6 sm:py-7">
                  <div className="flex items-center gap-2">
                    <Clock3 aria-hidden="true" className="h-4 w-4 text-primary" />
                    <h2 id="decision-heading" className="text-base font-semibold">{item.status === "pending" ? copy.recordDecision : copy.record}</h2>
                  </div>
                  <p className="mt-2 text-sm leading-6 text-muted-foreground">
                    {item.status === "pending"
                      ? copy.authority
                      : copy.final(ownerApprovalStatus(item.status, locale))}
                  </p>
                  <div className="mt-6 border-t pt-6">
                    {item.status === "pending" ? (
                      <OwnerApprovalForm
                        approvalRequestId={item.approvalRequestId}
                        workOrderId={item.workOrderId}
                        actorId={detail.actorId ?? null}
                        version={item.version}
                        disabled={detail.mode !== "ready"}
                        locale={locale}
                      />
                    ) : (
                      <Alert variant={item.status === "approved" ? "success" : "warning"}>
                        <AlertTitle>{ownerApprovalStatus(item.status, locale, true)}</AlertTitle>
                        <AlertDescription>{copy.noFurther}</AlertDescription>
                      </Alert>
                    )}
                  </div>
                </div>
              </aside>
            </article>
          </>
        )}
      </div>
    </OwnerShell>
  );
}
