import Link from "next/link";
import { ArrowRight, FileCheck2 } from "lucide-react";
import { EmptyState } from "@/components/crecy/empty-state";
import { PageHeader } from "@/components/crecy/page-header";
import { QueueFilters, QueuePagination } from "@/components/crecy/queue-navigation";
import { OwnerShell } from "@/components/owner/owner-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getOwnerApprovalWorkspace } from "@/lib/data/owner-approvals";
import { queueCursorId } from "@/lib/data/queue-cursor";
import { portalHref } from "@/lib/portal-href";
import { ownerApprovalCopy, ownerApprovalStatus } from "./approval-copy";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Approvals", "Aprobaciones");

export const dynamic = "force-dynamic";

const path = "/owner/approvals";

export default async function OwnerApprovalsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const view = params.view === "history" ? "history" : "pending";
  const afterId = queueCursorId(params.after, view);
  const malformedCursor = params.after !== undefined && afterId === null;
  const workspace = malformedCursor ? null : await getOwnerApprovalWorkspace(view, afterId);
  const invalidCursor = malformedCursor || workspace?.invalidCursor === true;
  const locale = authEntryLocale(params.lang);
  const copy = ownerApprovalCopy[locale];
  const spanish = locale === "es-MX";
  const localeQuery = spanish ? { lang: locale } : {};
  const firstPage = { pathname: path, query: { view, ...localeQuery } };
  const filters = [{ value: "pending", label: copy.pending }, { value: "history", label: copy.history }];
  const formatDate = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });

  return (
    <OwnerShell chromeLocale={locale} chromeTitle={copy.chromeTitle} chromeDescription={copy.listChrome}>
      <div lang={locale} className="space-y-6">
        <PageHeader
          title={copy.approvals}
          description={workspace && workspace.mode !== "error"
            ? copy.pendingCount(workspace.summary.pending)
            : copy.listDescription}
        />
        <QueueFilters path={path} view={view} filters={filters} locale={locale} />
        {workspace?.mode === "setup" ? (
          <Alert variant="info">
            <AlertTitle>{copy.preview}</AlertTitle>
            <AlertDescription>{copy.listPreview}</AlertDescription>
          </Alert>
        ) : null}
        {invalidCursor ? (
          <Alert variant="info">
            <AlertTitle>{copy.pageUnavailable}</AlertTitle>
            <AlertDescription><Link className="font-semibold underline" href={firstPage}>{copy.restartPage}</Link></AlertDescription>
          </Alert>
        ) : workspace?.mode === "error" ? (
          <Alert variant="destructive">
            <AlertTitle>{copy.listUnavailable}</AlertTitle>
            <AlertDescription>
              {copy.tryAgain} <Link className="font-semibold underline" href={firstPage}>{copy.firstPage}</Link>. {copy.request(workspace.requestId)}
            </AlertDescription>
          </Alert>
        ) : workspace?.items.length ? (
          <ul aria-label={copy.register} className="divide-y overflow-hidden rounded-xl border bg-card">
            {workspace.items.map((item) => {
              const detailPath = `${path}/${item.approvalRequestId}`;
              const href = spanish && view === "history"
                ? { pathname: detailPath, query: { view, ...localeQuery } }
                : portalHref(detailPath, locale);
              return <li key={item.approvalRequestId}>
                <Link href={href} className="group flex items-center justify-between gap-4 px-5 py-4 hover:bg-[var(--brand-subtle)]">
                  <div className="min-w-0">
                    <p className="font-semibold group-hover:text-primary">{item.scope}</p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {item.ownerName} · {item.propertyName}{item.unitCode ? ` · ${copy.unit} ${item.unitCode}` : ""} · {item.workOrderReference}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <Badge variant={item.status === "pending" ? "warning" : item.status === "approved" ? "success" : "neutral"}>
                        {ownerApprovalStatus(item.status, locale)}
                      </Badge>
                      {item.amountMinor !== null && item.currencyCode ? (
                        <span data-financial-value>{new Intl.NumberFormat(locale, { style: "currency", currency: item.currencyCode }).format(item.amountMinor / 100)}</span>
                      ) : null}
                      <time dateTime={item.requestedAt}>{formatDate.format(new Date(item.requestedAt))}</time>
                    </div>
                  </div>
                  <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>;
            })}
          </ul>
        ) : (
          <EmptyState icon={FileCheck2} title={view === "pending" ? copy.noPending : copy.noHistory} />
        )}
        {workspace && workspace.mode !== "error"
          ? <QueuePagination path={path} view={view} afterId={afterId} nextId={workspace.nextId} locale={locale} /> : null}
      </div>
    </OwnerShell>
  );
}
