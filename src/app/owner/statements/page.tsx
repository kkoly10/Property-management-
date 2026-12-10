import Link from "next/link";
import { ArrowRight, FileCheck2 } from "lucide-react";
import { EmptyState } from "@/components/crecy/empty-state";
import { PageHeader } from "@/components/crecy/page-header";
import { QueuePagination } from "@/components/crecy/queue-navigation";
import { OwnerShell } from "@/components/owner/owner-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { getOwnerPortalStatementHistory } from "@/lib/data/owner-statement-history";
import { queueCursorId } from "@/lib/data/queue-cursor";

export const dynamic = "force-dynamic";

const path = "/owner/statements";
const view = "owner-statements";
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const formatDay = (value: string) => date.format(new Date(`${value}T00:00:00Z`));

export default async function OwnerStatementsPage({ searchParams }: {
  searchParams: Promise<{ after?: string | string[] }>;
}) {
  const { after } = await searchParams;
  const afterId = queueCursorId(after, view);
  const history = after !== undefined && !afterId
    ? { mode: "cursorUnavailable" as const }
    : await getOwnerPortalStatementHistory(afterId);

  return (
    <OwnerShell chromeTitle="Financial records" chromeDescription="Finalized owner statements">
      <div className="mx-auto max-w-4xl space-y-6">
        <PageHeader title="Statement history" description="Review finalized statements by property and period." />
        {history.mode === "cursorUnavailable" ? (
          <Alert variant="info">
            <AlertTitle>Statement page unavailable</AlertTitle>
            <AlertDescription><Link href={path} className="font-medium underline">Start from the first page</Link></AlertDescription>
          </Alert>
        ) : history.mode === "unavailable" ? (
          <Alert variant="destructive">
            <AlertTitle>Statement history unavailable</AlertTitle>
            <AlertDescription>Refresh and try again.</AlertDescription>
          </Alert>
        ) : (
          <>
            {history.mode === "setup" ? <Alert variant="info">
              <AlertTitle>Statement preview</AlertTitle>
              <AlertDescription>Connect your owner account to see your finalized statements.</AlertDescription>
            </Alert> : null}
            {history.items.length ? (
              <ul aria-label="Finalized owner statements" className="divide-y overflow-hidden rounded-xl border bg-card">
                {history.items.map((statement) => (
                  <li key={statement.statementSnapshotId}>
                    <Link href={`${path}/${statement.statementSnapshotId}`} className="group flex flex-wrap items-center justify-between gap-4 px-5 py-4 hover:bg-[var(--brand-subtle)]">
                      <div className="min-w-0">
                        <p className="font-semibold group-hover:text-primary">{statement.propertyName}</p>
                        <p className="mt-1 text-sm text-muted-foreground">{statement.ownerName}</p>
                        <p className="mt-2 text-xs text-muted-foreground">
                          <time dateTime={statement.periodStart}>{formatDay(statement.periodStart)}</time>
                          {" – "}
                          <time dateTime={statement.periodEnd}>{formatDay(statement.periodEnd)}</time>
                          {" · Version "}{statement.versionNumber}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Finalized <time dateTime={statement.finalizedAt}>{date.format(new Date(statement.finalizedAt))}</time>
                        </p>
                      </div>
                      <div className="flex items-center gap-4">
                        <div>
                          <p className="text-xs text-muted-foreground">Net owner position · {statement.currencyCode}</p>
                          <p data-financial-value className="mt-1 font-mono font-medium">
                            {new Intl.NumberFormat("en-US", { style: "currency", currency: statement.currencyCode }).format(statement.netOwnerPositionMinor / 100)}
                          </p>
                        </div>
                        <ArrowRight aria-hidden="true" className="h-4 w-4 text-muted-foreground group-hover:text-primary" />
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState icon={FileCheck2} title={afterId ? "No finalized statements on this page" : "No finalized statements"} />
            )}
            <QueuePagination path={path} view={view} afterId={afterId} nextId={history.nextId} />
          </>
        )}
      </div>
    </OwnerShell>
  );
}
