import Link from "next/link";
import { ArrowLeft, CircleAlert, ReceiptText, ShieldCheck } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getPaymentReceipt } from "@/lib/data/finance";

export const dynamic = "force-dynamic";
const money = (amount: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount / 100);
const effectiveDate = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const adjustmentLabel = {
  refund: "Refund",
  bank_return: "Bank return",
  bank_return_recovery: "Bank return recovered",
  manual_payment_return: "Recorded external return",
  manual_payment_reversal: "Manual payment reversed",
} as const;

export default async function ReceiptPage({ params, searchParams }: {
  params: Promise<{ documentId: string }>;
  searchParams: Promise<{ from?: string | string[] }>;
}) {
  const [{ documentId }, { from }] = await Promise.all([params, searchParams]);
  const state = await getPaymentReceipt(documentId);
  if (!state.receipt) return <main className="mx-auto max-w-2xl p-6"><Alert variant="destructive"><CircleAlert className="h-5 w-5" /><AlertTitle>Receipt unavailable</AlertTitle><AlertDescription>This receipt does not exist or is outside your access scope. {state.requestId ? `Request ${state.requestId}.` : ""}</AlertDescription></Alert></main>;
  const receipt = state.receipt;
  const backHref = from === "receipt-history" ? "/home/receipts" : "/app/payments";
  return <main className="min-h-screen bg-[#f6f8fb] gutter-5 py-5 sm:py-10 print:bg-white print:p-0"><article className="mx-auto max-w-2xl overflow-hidden rounded-2xl border bg-white shadow-sm print:border-0 print:shadow-none">
    <header className="border-b p-6 sm:p-8"><div className="flex items-start justify-between gap-4"><div><Button asChild variant="ghost" size="sm" className="-ml-3 mb-5 print:hidden"><Link href={backHref}><ArrowLeft className="h-4 w-4" />Back</Link></Button><div className="flex items-center gap-3"><span className="flex h-11 w-11 items-center justify-center rounded-xl bg-secondary text-primary"><ReceiptText className="h-5 w-5" /></span><div><p className="text-sm text-muted-foreground">{receipt.organizationName}</p><h1 className="text-2xl font-semibold">Payment receipt</h1></div></div></div><Badge variant={receipt.status === "succeeded" ? "success" : "warning"}>{receipt.status.replaceAll("_", " ")}</Badge></div></header>
    <div className="space-y-7 p-6 sm:p-8"><div><p className="text-sm text-muted-foreground">Amount received</p><p className="mt-2 font-mono text-4xl font-semibold tracking-tight">{money(receipt.amountMinor, receipt.currencyCode)}</p><p className="mt-2 text-sm text-muted-foreground">{new Date(receipt.receivedAt).toLocaleString()} · {receipt.source.replaceAll("_", " ")}</p></div>
      <dl className="grid gap-4 rounded-xl bg-muted/40 p-5 text-sm sm:grid-cols-2"><div><dt className="text-muted-foreground">Receipt</dt><dd className="mt-1 font-mono font-medium">{receipt.publicReference}</dd></div><div><dt className="text-muted-foreground">Resident</dt><dd className="mt-1 font-medium">{receipt.householdName}</dd></div><div><dt className="text-muted-foreground">Home</dt><dd className="mt-1 font-medium">{receipt.propertyName} · Unit {receipt.unitCode}</dd></div><div><dt className="text-muted-foreground">External reference</dt><dd className="mt-1 font-medium">{receipt.externalReference ?? "Not provided"}</dd></div></dl>
      <section><h2 className="font-semibold">Current allocations</h2>{receipt.allocations.length ? <div className="mt-3 divide-y rounded-xl border">{receipt.allocations.map((allocation) => <div key={allocation.chargeId} className="flex items-center justify-between gap-4 p-4"><div><p className="font-medium">{allocation.description}</p><p className="mt-1 text-xs text-muted-foreground">Due {allocation.dueDate}</p></div><p className="font-mono font-semibold">{money(allocation.amountMinor, receipt.currencyCode)}</p></div>)}</div> : null}
      {(receipt.unappliedMinor ?? 0) > 0 ? <p className="mt-3 text-sm">Unapplied payment · {money(receipt.unappliedMinor ?? 0, receipt.currencyCode)}</p> : null}
      </section>
      {receipt.postedAdjustments.length ? (
        <section aria-labelledby="receipt-adjustments-heading">
          <h2 id="receipt-adjustments-heading" className="font-semibold">Posted payment adjustments</h2>
          <ul className="mt-3 divide-y rounded-xl border">
            {receipt.postedAdjustments.map((adjustment, index) => (
              <li key={`${adjustment.kind}-${adjustment.effectiveOn}-${index}`} className="flex flex-wrap items-center justify-between gap-4 p-4">
                <div>
                  <p className="font-medium">{adjustmentLabel[adjustment.kind]}</p>
                  <p className="mt-1 text-xs text-muted-foreground">Effective <time dateTime={adjustment.effectiveOn}>{effectiveDate.format(new Date(`${adjustment.effectiveOn}T00:00:00Z`))}</time></p>
                </div>
                <p className="font-mono font-semibold">{money(adjustment.amountMinor, adjustment.currencyCode)}</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <Alert variant="info"><ShieldCheck className="h-5 w-5" /><AlertTitle>System-generated record</AlertTitle><AlertDescription>Generated {new Date(receipt.generatedAt).toLocaleString()}. The original amount received remains on record. Current allocations reflect later ledger activity.</AlertDescription></Alert>
    </div>
  </article></main>;
}
