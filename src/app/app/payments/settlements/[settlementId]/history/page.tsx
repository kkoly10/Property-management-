import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { QueuePagination } from "@/components/crecy/queue-navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { queueCursorId, queueRecordId } from "@/lib/data/queue-cursor";
import { getSettlementResolutionHistory } from "@/lib/data/settlement-resolution-history";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Settlement history", "Historial de liquidación");

export const dynamic = "force-dynamic";

const view = "settlement-resolutions";
const label = (value: string) => value.replaceAll("_", " ");
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
const money = (amount: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount / 100);

export default async function SettlementResolutionHistoryPage({ params, searchParams }: {
  params: Promise<{ settlementId: string }>;
  searchParams: Promise<{ after?: string | string[] }>;
}) {
  const [organizationId, { settlementId }, { after }] = await Promise.all([getActiveOrganizationId(), params, searchParams]);
  if (!organizationId || !queueRecordId(settlementId)) notFound();
  const path = `/app/payments/settlements/${settlementId}/history`;
  const afterId = queueCursorId(after, view);
  const history = await getSettlementResolutionHistory(organizationId, settlementId, afterId);
  if (history.mode === "missing") notFound();
  const cursorUnavailable = history.mode === "cursorUnavailable" || (after !== undefined && !afterId);

  return <div className="mx-auto max-w-4xl space-y-6">
    <Button asChild variant="ghost" size="sm"><Link href="/app/payments#settlement-reconciliation">
      <ArrowLeft aria-hidden="true" className="h-4 w-4" />Settlement reconciliation
    </Link></Button>
    <PageHeader title="Resolution history" description={history.mode === "ready" ? history.reference : undefined} />
    {cursorUnavailable ? <Alert variant="info">
      <AlertTitle>Resolution page unavailable</AlertTitle>
      <AlertDescription><Link href={path} className="font-medium underline">Start from the first page</Link></AlertDescription>
    </Alert> : history.mode === "ready" ? <>
      <div className="flex items-center gap-2 text-sm"><span>Batch reconciliation</span>
        <Badge variant={history.reconciliationStatus === "reconciled" ? "success" : "neutral"}>{label(history.reconciliationStatus)}</Badge>
      </div>
      {history.items.length ? <ul aria-label="Recorded exception resolutions" className="divide-y overflow-hidden rounded-xl border bg-card">
        {history.items.map((item) => <li key={item.exceptionId} className="flex flex-wrap items-start justify-between gap-4 p-5">
          <div>
            <p className="font-semibold capitalize">{label(item.exceptionType)}</p>
            <p className="mt-1 text-sm text-muted-foreground"><time dateTime={item.resolvedAt}>{date.format(new Date(item.resolvedAt))}</time> UTC</p>
            <div className="mt-2 flex flex-wrap gap-x-4 text-sm">
              {item.expectedMinor !== null ? <span>Expected {money(item.expectedMinor, item.currencyCode)}</span> : null}
              {item.actualMinor !== null ? <span>Recorded {money(item.actualMinor, item.currencyCode)}</span> : null}
            </div>
          </div>
          <Badge variant="neutral">{item.status === "waived" ? "Waived" : "Resolved"}</Badge>
        </li>)}
      </ul> : <p className="rounded-xl border p-5 text-sm text-muted-foreground">No resolved or waived exceptions on this page.</p>}
      <QueuePagination path={path} view={view} afterId={afterId} nextId={history.nextId} />
    </> : <Alert variant="info">
      <AlertTitle>Resolution history unavailable</AlertTitle>
      <AlertDescription>Refresh and try again.</AlertDescription>
    </Alert>}
  </div>;
}
