import Link from "next/link";
import { ArrowLeft, ArrowRight, ReceiptText } from "lucide-react";
import { EmptyState } from "@/components/crecy/empty-state";
import { PageHeader } from "@/components/crecy/page-header";
import { QueuePagination } from "@/components/crecy/queue-navigation";
import { LivingShell } from "@/components/living/living-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { queueCursorId } from "@/lib/data/queue-cursor";
import { getResidentPaymentReceipts } from "@/lib/data/resident-payment-receipts";

export const dynamic = "force-dynamic";

const path = "/home/receipts";
const view = "receipts";
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

export default async function ResidentReceiptsPage({ searchParams }: {
  searchParams: Promise<{ after?: string | string[] }>;
}) {
  const { after } = await searchParams;
  const afterId = queueCursorId(after, view);
  const history = after !== undefined && !afterId
    ? { mode: "cursorUnavailable" as const }
    : await getResidentPaymentReceipts(afterId);

  return <LivingShell maxWidth="max-w-3xl">
    <div className="space-y-6">
      <Button asChild size="sm" variant="ghost"><Link href="/home"><ArrowLeft aria-hidden="true" className="h-4 w-4" />Back to home</Link></Button>
      <PageHeader title="Receipt history" description="Open receipts for payments that have been posted." />
      {history.mode === "cursorUnavailable" ? <Alert variant="info">
        <AlertTitle>Receipt page unavailable</AlertTitle>
        <AlertDescription><Link href={path} className="font-medium underline">Start from the first page</Link></AlertDescription>
      </Alert> : history.mode === "unavailable" ? <Alert variant="destructive">
        <AlertTitle>Receipts unavailable</AlertTitle>
        <AlertDescription>Check your connection and <Link href={path} className="font-medium underline">try again</Link>.</AlertDescription>
      </Alert> : <>
        {history.mode === "setup" ? <Alert variant="info">
          <AlertTitle>Receipt preview</AlertTitle>
          <AlertDescription>Your own receipts appear after you connect to your resident account.</AlertDescription>
        </Alert> : null}
        {history.items.length ? <ul aria-label="Payment receipts" className="divide-y overflow-hidden rounded-xl border bg-card">
          {history.items.map((receipt) => (
            <li key={receipt.paymentId}>
              <Link href={`/receipts/${receipt.receiptDocumentId}?from=receipt-history`}
                className="group flex flex-wrap items-center justify-between gap-4 px-5 py-4 hover:bg-[var(--brand-subtle)]">
                <div className="min-w-0 break-words">
                  <p className="font-semibold group-hover:text-primary">{receipt.publicReference}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{receipt.propertyName} · Unit {receipt.unitCode}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {receipt.receivedAt ? <time dateTime={receipt.receivedAt}>{date.format(new Date(receipt.receivedAt))} UTC</time> : "Received date unavailable"}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <p data-financial-value className="font-mono font-medium">{new Intl.NumberFormat("en-US", {
                    style: "currency", currency: receipt.currencyCode,
                  }).format(receipt.amountMinor / 100)}</p>
                  <Badge variant={receipt.status === "succeeded" ? "success" : "neutral"}>{receipt.status.replaceAll("_", " ")}</Badge>
                  <ArrowRight aria-hidden="true" className="h-4 w-4 text-muted-foreground" />
                </div>
              </Link>
            </li>
          ))}
        </ul> : <EmptyState icon={ReceiptText} title={afterId ? "No receipts on this page" : "No posted receipts yet"} />}
        <QueuePagination path={path} view={view} afterId={afterId} nextId={history.nextId} />
      </>}
    </div>
  </LivingShell>;
}
