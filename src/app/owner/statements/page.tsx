import Link from "next/link";
import { ArrowRight, FileCheck2 } from "lucide-react";
import { EmptyState } from "@/components/crecy/empty-state";
import { PageHeader } from "@/components/crecy/page-header";
import { QueuePagination } from "@/components/crecy/queue-navigation";
import { OwnerShell } from "@/components/owner/owner-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getOwnerPortalStatementHistory } from "@/lib/data/owner-statement-history";
import { queueCursorId } from "@/lib/data/queue-cursor";
import { ownerOverviewCopy } from "../owner-overview-copy";
import { ownerStatementCopy } from "./statement-copy";
import { ownerStatementHref, ownerStatementsPath } from "./statement-paths";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Statements", "Estados de cuenta");

export const dynamic = "force-dynamic";

const view = "owner-statements";

export default async function OwnerStatementsPage({ searchParams }: {
  searchParams: Promise<{ after?: string | string[]; lang?: string | string[] }>;
}) {
  const { after, lang } = await searchParams;
  const locale = authEntryLocale(lang);
  const copy = ownerStatementCopy[locale];
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const formatDay = (value: string) => date.format(new Date(`${value}T00:00:00Z`));
  const afterId = queueCursorId(after, view);
  const history = after !== undefined && !afterId
    ? { mode: "cursorUnavailable" as const }
    : await getOwnerPortalStatementHistory(afterId);

  return (
    <OwnerShell chromeTitle={copy.financialRecords} chromeDescription={copy.finalizedOwnerStatements} chromeLocale={locale}>
      <div lang={locale} className="mx-auto max-w-4xl space-y-6">
        <PageHeader title={copy.historyTitle} description={copy.historyDescription} />
        {history.mode === "cursorUnavailable" ? (
          <Alert variant="info">
            <AlertTitle>{copy.pageUnavailable}</AlertTitle>
            <AlertDescription><Link href={ownerStatementHref(locale)} className="font-medium underline">{copy.resetPage}</Link></AlertDescription>
          </Alert>
        ) : history.mode === "unavailable" ? (
          <Alert variant="destructive">
            <AlertTitle>{copy.historyUnavailable}</AlertTitle>
            <AlertDescription>{copy.refresh}</AlertDescription>
          </Alert>
        ) : (
          <>
            {history.mode === "setup" ? <Alert variant="info">
              <AlertTitle>{copy.preview}</AlertTitle>
              <AlertDescription>{copy.historyPreviewDetail}</AlertDescription>
            </Alert> : null}
            {history.items.length ? (
              <ul aria-label={copy.finalizedOwnerStatements} className="divide-y overflow-hidden rounded-xl border bg-card">
                {history.items.map((statement) => (
                  <li key={statement.statementSnapshotId}>
                    <Link href={ownerStatementHref(locale, statement.statementSnapshotId)} className="group flex flex-wrap items-center justify-between gap-4 px-5 py-4 hover:bg-[var(--brand-subtle)]">
                      <div className="min-w-0">
                        <p className="font-semibold group-hover:text-primary">{statement.propertyName}</p>
                        <p className="mt-1 text-sm text-muted-foreground">{statement.ownerName}</p>
                        <p className="mt-2 text-xs text-muted-foreground">
                          <time dateTime={statement.periodStart}>{formatDay(statement.periodStart)}</time>
                          {" – "}
                          <time dateTime={statement.periodEnd}>{formatDay(statement.periodEnd)}</time>
                          {" · "}{copy.version(statement.versionNumber)}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {copy.finalized} <time dateTime={statement.finalizedAt}>{date.format(new Date(statement.finalizedAt))}</time>
                        </p>
                      </div>
                      <div className="flex items-center gap-4">
                        <div>
                          <p className="text-xs text-muted-foreground">{ownerOverviewCopy[locale].netOwnerPosition} · {statement.currencyCode}</p>
                          <p data-financial-value className="mt-1 font-mono font-medium">
                            {new Intl.NumberFormat(locale, { style: "currency", currency: statement.currencyCode }).format(statement.netOwnerPositionMinor / 100)}
                          </p>
                        </div>
                        <ArrowRight aria-hidden="true" className="h-4 w-4 text-muted-foreground group-hover:text-primary" />
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState icon={FileCheck2} title={afterId ? copy.noStatementsOnPage : copy.noStatements} />
            )}
            <QueuePagination path={ownerStatementsPath} view={view} afterId={afterId} nextId={history.nextId} locale={locale} />
          </>
        )}
      </div>
    </OwnerShell>
  );
}
