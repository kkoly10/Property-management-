import Link from "next/link";
import { ArrowLeft, CircleAlert, ReceiptText, ShieldCheck } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getPaymentReceipt } from "@/lib/data/finance";
import { residentHomeCopy, residentHomePaymentStatus } from "@/app/home/resident-home-copy";
import { receiptCopy, receiptHistoryPath, receiptLanguageHref, receiptSource } from "@/app/home/receipts/receipt-presentation";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Receipt", "Recibo");

export const dynamic = "force-dynamic";

export default async function ReceiptPage({ params, searchParams }: {
  params: Promise<{ documentId: string }>;
  searchParams: Promise<{ from?: string | string[]; lang?: string | string[] }>;
}) {
  const [{ documentId }, { from, lang }] = await Promise.all([params, searchParams]);
  const locale = authEntryLocale(lang);
  const copy = receiptCopy[locale];
  const money = (amount: number, currency: string) => new Intl.NumberFormat(locale, { style: "currency", currency }).format(amount / 100);
  const effectiveDate = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium", timeZone: "UTC" });
  const timestamp = (value: string) => {
    const instant = new Date(value);
    return locale === "es-MX" && Number.isFinite(instant.getTime()) ? `${dateTime.format(instant)} UTC` : instant.toLocaleString(locale);
  };
  // Residents are the default audience: only an operator link (which says so) returns to the
  // operator payments register. Anyone else lands on their own receipt history.
  const backHref = from === "operator" ? "/app/payments"
    : receiptLanguageHref(from === "resident-home" ? "/home" : receiptHistoryPath, locale);
  const state = await getPaymentReceipt(documentId);
  if (!state.receipt) return <main lang={locale} className="mx-auto max-w-2xl space-y-4 p-6">
    <Button asChild variant="ghost" size="sm" className="-ml-3"><Link href={backHref}><ArrowLeft className="h-4 w-4" />{copy.back}</Link></Button>
    <Alert variant="destructive"><CircleAlert className="h-5 w-5" /><AlertTitle>{copy.receiptUnavailable}</AlertTitle>
      <AlertDescription>{copy.receiptUnavailableDetail}{state.requestId ? ` ${copy.request(state.requestId)}` : null}</AlertDescription>
    </Alert>
  </main>;
  const receipt = state.receipt;
  return <main lang={locale} className="min-h-screen bg-[#f6f8fb] gutter-5 py-5 sm:py-10 print:bg-white print:p-0"><article className="mx-auto max-w-2xl overflow-hidden rounded-2xl border bg-white shadow-sm print:border-0 print:shadow-none">
    <header className="border-b p-6 sm:p-8"><div className="flex items-start justify-between gap-4"><div><Button asChild variant="ghost" size="sm" className="-ml-3 mb-5 print:hidden"><Link href={backHref}><ArrowLeft className="h-4 w-4" />{copy.back}</Link></Button><div className="flex items-center gap-3"><span className="flex h-11 w-11 items-center justify-center rounded-xl bg-secondary text-primary"><ReceiptText className="h-5 w-5" /></span><div><p className="text-sm text-muted-foreground">{receipt.organizationName}</p><h1 className="text-2xl font-semibold">{copy.receiptHeading}</h1></div></div></div><Badge variant={receipt.status === "succeeded" ? "success" : "warning"}>{residentHomePaymentStatus(locale, receipt.status)}</Badge></div></header>
    <div className="space-y-7 p-6 sm:p-8"><div><p className="text-sm text-muted-foreground">{copy.amount}</p><p className="mt-2 font-mono text-4xl font-semibold tracking-tight">{money(receipt.amountMinor, receipt.currencyCode)}</p><p className="mt-2 text-sm text-muted-foreground"><time dateTime={receipt.receivedAt}>{timestamp(receipt.receivedAt)}</time> · {receiptSource(locale, receipt.source)}</p></div>
      <dl className="grid gap-4 rounded-xl bg-muted/40 p-5 text-sm sm:grid-cols-2"><div><dt className="text-muted-foreground">{copy.receipt}</dt><dd className="mt-1 font-mono font-medium">{receipt.publicReference}</dd></div><div><dt className="text-muted-foreground">{copy.resident}</dt><dd className="mt-1 font-medium">{receipt.householdName}</dd></div><div><dt className="text-muted-foreground">{copy.home}</dt><dd className="mt-1 font-medium">{receipt.propertyName} · {residentHomeCopy[locale].unit(receipt.unitCode)}</dd></div><div><dt className="text-muted-foreground">{copy.externalReference}</dt><dd className="mt-1 font-medium">{receipt.externalReference ?? copy.notProvided}</dd></div></dl>
      <section><h2 className="font-semibold">{copy.currentAllocations}</h2>{receipt.allocations.length ? <div className="mt-3 divide-y rounded-xl border">{receipt.allocations.map((allocation) => <div key={allocation.chargeId} className="flex items-center justify-between gap-4 p-4"><div><p className="font-medium">{allocation.description}</p><p className="mt-1 text-xs text-muted-foreground">{copy.due(locale === "es-MX" ? new Date(`${allocation.dueDate}T00:00:00Z`).toLocaleDateString(locale, { dateStyle: "medium", timeZone: "UTC" }) : allocation.dueDate)}</p></div><p className="font-mono font-semibold">{money(allocation.amountMinor, receipt.currencyCode)}</p></div>)}</div> : null}
      {(receipt.unappliedMinor ?? 0) > 0 ? <p className="mt-3 text-sm">{copy.unapplied} · {money(receipt.unappliedMinor ?? 0, receipt.currencyCode)}</p> : null}
      </section>
      {receipt.postedAdjustments.length ? (
        <section aria-labelledby="receipt-adjustments-heading">
          <h2 id="receipt-adjustments-heading" className="font-semibold">{copy.postedAdjustments}</h2>
          <ul className="mt-3 divide-y rounded-xl border">
            {receipt.postedAdjustments.map((adjustment, index) => (
              <li key={`${adjustment.kind}-${adjustment.effectiveOn}-${index}`} className="flex flex-wrap items-center justify-between gap-4 p-4">
                <div>
                  <p className="font-medium">{copy.adjustments[adjustment.kind]}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{copy.effective} <time dateTime={adjustment.effectiveOn}>{effectiveDate.format(new Date(`${adjustment.effectiveOn}T00:00:00Z`))}</time></p>
                </div>
                <p className="font-mono font-semibold">{money(adjustment.amountMinor, adjustment.currencyCode)}</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <Alert variant="info"><ShieldCheck className="h-5 w-5" /><AlertTitle>{copy.systemGenerated}</AlertTitle><AlertDescription>{copy.generated(timestamp(receipt.generatedAt))}</AlertDescription></Alert>
    </div>
  </article></main>;
}
