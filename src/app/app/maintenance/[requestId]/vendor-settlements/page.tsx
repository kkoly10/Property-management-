import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getOperatorWorkOrderDetail } from "@/lib/data/maintenance";
import { queueCursorId, queueRecordId } from "@/lib/data/queue-cursor";
import { getVendorSettlementHistory } from "@/lib/data/vendor-settlement-history";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";

export const dynamic = "force-dynamic";

const methods = { check: "Check", bank_transfer: "Bank transfer", cash: "Cash" };

export default async function VendorSettlementHistoryPage({ params, searchParams }: {
  params: Promise<{ requestId: string }>;
  searchParams: Promise<{ after?: string; receipt?: string }>;
}) {
  const preview = !getPublicSupabaseConfig();
  const [organizationId, { requestId }, query] = await Promise.all([preview ? null : getActiveOrganizationId(), params, searchParams]);
  const receiptId = queueRecordId(query.receipt);
  if (!queueRecordId(requestId) || (query.receipt !== undefined && !receiptId)) notFound();
  const requestPath = `/app/maintenance/${requestId}`;

  if (preview) {
    if (query.after !== undefined || query.receipt !== undefined) notFound();
    const detail = await getOperatorWorkOrderDetail(null, requestId);
    if (detail.mode !== "setup" || detail.item?.maintenanceRequestId !== requestId) notFound();
    return <div className="mx-auto max-w-4xl space-y-6">
      <Button asChild variant="ghost" size="sm"><Link href={requestPath}>
        <ArrowLeft aria-hidden="true" className="h-4 w-4" />Maintenance request
      </Link></Button>
      <PageHeader title="Vendor payment history" description={detail.item.title} />
      <Alert variant="info">
        <AlertTitle>No vendor payment receipts in this preview</AlertTitle>
        <AlertDescription>Vendor payments appear here when recorded in a connected workspace.</AlertDescription>
      </Alert>
    </div>;
  }

  if (!organizationId) notFound();

  const detail = await getOperatorWorkOrderDetail(organizationId, requestId);
  const item = detail.mode === "ready" && detail.item?.organizationId === organizationId
    && detail.item.maintenanceRequestId === requestId ? detail.item : null;
  const workOrder = item?.workOrder;
  if (detail.mode !== "error" && !workOrder) notFound();
  const afterId = queueCursorId(query.after, "vendor-payments");
  const invalidPage = query.after !== undefined && (!afterId || receiptId !== null);
  const history = !workOrder ? { mode: "unavailable" as const }
    : invalidPage ? { mode: "cursorUnavailable" as const }
    : await getVendorSettlementHistory(organizationId, workOrder.workOrderId, afterId, receiptId);
  if (history.mode === "missing") notFound();
  const receipt = receiptId && history.mode === "ready" ? history.items.find((item) => item.id === receiptId) : undefined;
  if (receiptId && history.mode === "ready" && !receipt) notFound();

  const historyPath = `${requestPath}/vendor-settlements`;
  const amount = history.mode === "ready" ? new Intl.NumberFormat("en-US", { style: "currency", currency: history.currency })
    .format(Number(history.amountMinor) / 100) : "";

  return <div className="mx-auto max-w-4xl space-y-6">
    <Button asChild variant="ghost" size="sm"><Link href={receiptId ? historyPath : requestPath}>
      <ArrowLeft aria-hidden="true" className="h-4 w-4" />{receiptId ? "Vendor payment history" : "Maintenance request"}
    </Link></Button>
    <PageHeader title={receiptId ? "Vendor payment receipt" : "Vendor payment history"} description={item?.title} />
    {receipt ? <section aria-label="Vendor payment recorded outside Crecy" className="space-y-5 rounded-xl border bg-card p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div><p className="text-sm text-muted-foreground">Recorded as paid outside Crecy</p><p className="mt-1 font-mono text-3xl font-semibold">{amount}</p></div>
        {receipt.reversalReason ? <Badge variant="warning">Corrected</Badge> : null}
      </div>
      <dl className="grid gap-4 border-t pt-5 text-sm sm:grid-cols-2">
        <div><dt className="text-muted-foreground">Paid date</dt><dd className="mt-1 font-medium"><time dateTime={receipt.date}>{receipt.date}</time></dd></div>
        <div><dt className="text-muted-foreground">Method</dt><dd className="mt-1 font-medium">{methods[receipt.method]}</dd></div>
        <div><dt className="text-muted-foreground">External reference</dt><dd className="mt-1 break-words font-medium">{receipt.externalReference}</dd></div>
        {receipt.reversalReason ? <div><dt className="text-muted-foreground">Correction reason</dt><dd className="mt-1 break-words font-medium">{receipt.reversalReason}</dd></div> : null}
      </dl>
    </section> : history.mode === "ready" ? <>
      {history.items.length ? <ul aria-label="Recorded vendor payments" className="divide-y rounded-xl border bg-card">
        {history.items.map((item) => <li key={item.id} className="flex flex-wrap items-start justify-between gap-4 p-4 text-sm">
          <div className="min-w-0">
            <Link className="break-words font-semibold text-primary underline-offset-4 hover:underline"
              href={`${historyPath}?${new URLSearchParams({ receipt: item.id })}`}>{item.externalReference}</Link>
            <p className="mt-1 text-muted-foreground">Paid <time dateTime={item.date}>{item.date}</time> · {methods[item.method]}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-mono font-semibold">{amount}</span>
            <Badge variant={item.reversalReason ? "warning" : "neutral"}>{item.reversalReason ? "Corrected" : "External payment recorded"}</Badge>
          </div>
        </li>)}
      </ul> : <p className="rounded-xl border p-5 text-sm text-muted-foreground">
        {afterId ? "No vendor payments on this page." : "No external vendor payments have been recorded."}
      </p>}
      {afterId || history.nextId ? <nav aria-label="Vendor payment pages" className="flex flex-wrap gap-4 text-sm">
        {afterId ? <Link href={historyPath} className="font-medium underline">First page</Link> : null}
        {history.nextId ? <Link rel="next" href={`${historyPath}?after=vendor-payments.${history.nextId}`} className="font-medium underline">Next page</Link> : null}
      </nav> : null}
    </> : history.mode === "cursorUnavailable" ? <Alert variant="info">
      <AlertTitle>Vendor payment page unavailable</AlertTitle>
      <AlertDescription><Link href={historyPath} className="font-medium underline">Start from the first page</Link></AlertDescription>
    </Alert> : <Alert variant="info">
      <AlertTitle>Vendor payment history unavailable</AlertTitle>
      <AlertDescription>Refresh and try again.</AlertDescription>
    </Alert>}
  </div>;
}
