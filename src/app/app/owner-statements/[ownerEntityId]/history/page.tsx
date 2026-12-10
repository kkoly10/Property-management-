import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Download } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getFinalizedOwnerStatementPage } from "@/lib/data/finalized-owner-statements";
import { getOperatorOwnerStatementWorkspace } from "@/lib/data/owner-statements";
import { queueCursorId, queueRecordId } from "@/lib/data/queue-cursor";
import { finalizedStatementHistoryPath } from "@/lib/owner-statements/finalized-statement-history";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";

export const dynamic = "force-dynamic";

async function getPreviewHistory(ownerEntityId: string, propertyId: string, bookId: string) {
  if (getPublicSupabaseConfig()) notFound();
  const workspace = await getOperatorOwnerStatementWorkspace(null);
  const owner = workspace.mode === "setup" && workspace.owners.find((item) =>
    item.ownerEntityId === ownerEntityId && item.propertyId === propertyId && item.accountingBookId === bookId);
  if (!owner) notFound();
  const items = owner.latestStatement
    ? [{ ...owner.latestStatement, currencyCode: owner.currencyCode, superseded: false }]
    : [];
  return { mode: "ready" as const, ownerName: owner.ownerName, propertyName: owner.propertyName, items, nextId: null };
}

export default async function FinalizedOwnerStatementHistoryPage({ params, searchParams }: {
  params: Promise<{ ownerEntityId: string }>;
  searchParams: Promise<{ propertyId?: string; bookId?: string; after?: string }>;
}) {
  const [organizationId, { ownerEntityId }, query] = await Promise.all([getActiveOrganizationId(), params, searchParams]);
  const propertyId = queueRecordId(query.propertyId);
  const bookId = queueRecordId(query.bookId);
  if (!queueRecordId(ownerEntityId) || !propertyId || !bookId) notFound();

  const afterId = queueCursorId(query.after, "finalized-statements");
  const history = organizationId
    ? await getFinalizedOwnerStatementPage({ organizationId, ownerEntityId, propertyId, accountingBookId: bookId }, afterId)
    : await getPreviewHistory(ownerEntityId, propertyId, bookId);
  if (history.mode === "missing") notFound();
  const invalidPage = history.mode === "cursorUnavailable" || (query.after !== undefined && (!afterId || !organizationId));
  const firstPage = finalizedStatementHistoryPath(ownerEntityId, propertyId, bookId);
  const ownerPath = `/app/owner-statements/${ownerEntityId}?${new URLSearchParams({ propertyId })}`;

  return <div className="mx-auto max-w-4xl space-y-6">
    <Button asChild variant="ghost" size="sm"><Link href={ownerPath}><ArrowLeft aria-hidden="true" className="h-4 w-4" />Owner statement</Link></Button>
    <PageHeader title="Finalized statement history" description={history.mode === "ready" ? `${history.ownerName} · ${history.propertyName}` : undefined} />
    {!organizationId ? <Alert variant="info">
      <AlertTitle>Statement preview</AlertTitle>
      <AlertDescription>CSV downloads require a connected workspace.</AlertDescription>
    </Alert> : null}
    {invalidPage ? <Alert variant="info">
      <AlertTitle>Statement page unavailable</AlertTitle>
      <AlertDescription><Link href={firstPage} className="font-medium underline">Start from the first page</Link></AlertDescription>
    </Alert> : history.mode === "ready" ? <>
      {history.items.length ? <ul aria-label="Finalized statement versions" className="divide-y rounded-xl border bg-card">
        {history.items.map((item) => <li key={item.statementSnapshotId} className="flex flex-wrap items-center justify-between gap-4 p-4 text-sm">
          <div>
            <div className="flex flex-wrap items-center gap-3">
              <p className="font-semibold"><time dateTime={item.periodStart}>{item.periodStart}</time> – <time dateTime={item.periodEnd}>{item.periodEnd}</time></p>
              <span className="text-muted-foreground">Version {item.versionNumber}</span>
              {item.superseded ? <Badge variant="neutral">Superseded</Badge> : null}
            </div>
            <p className="mt-1 text-muted-foreground">Net owner position <span className="font-mono font-medium text-foreground">
              {new Intl.NumberFormat("en-US", { style: "currency", currency: item.currencyCode }).format(item.netOwnerPositionMinor / 100)}
            </span></p>
          </div>
          {organizationId ? <Button asChild size="sm" variant="outline"><a href={`/api/v1/owner-statements/${item.statementSnapshotId}/export`}
            aria-label={`Download statement ${item.periodStart} to ${item.periodEnd}, version ${item.versionNumber}`}>
            <Download aria-hidden="true" className="h-4 w-4" />Download CSV
          </a></Button> : null}
        </li>)}
      </ul> : <p className="rounded-xl border p-5 text-sm text-muted-foreground">
        {afterId ? "No finalized statements on this page." : "No statements have been finalized."}
      </p>}
      {afterId || history.nextId ? <nav aria-label="Finalized statement pages" className="flex flex-wrap gap-4 text-sm">
        {afterId ? <Link href={firstPage} className="font-medium underline">First page</Link> : null}
        {history.nextId ? <Link rel="next" href={finalizedStatementHistoryPath(ownerEntityId, propertyId, bookId, history.nextId)}
          className="font-medium underline">Next page</Link> : null}
      </nav> : null}
    </> : <Alert variant="info"><AlertTitle>Finalized statement history unavailable</AlertTitle>
      <AlertDescription>Refresh and try again.</AlertDescription>
    </Alert>}
  </div>;
}
