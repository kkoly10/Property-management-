import Link from "next/link";
import { ArrowLeft, ArrowRight, ReceiptText } from "lucide-react";
import { EmptyState } from "@/components/crecy/empty-state";
import { PageHeader } from "@/components/crecy/page-header";
import { LivingShell } from "@/components/living/living-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { queueCursorId } from "@/lib/data/queue-cursor";
import { getResidentPaymentReceipts } from "@/lib/data/resident-payment-receipts";
import { residentHomePaymentStatus } from "../resident-home-copy";
import { receiptCopy, receiptHistoryPath, receiptLanguageHref } from "./receipt-presentation";
import { localizedTitle } from "@/lib/page-title";
import { homeLabel } from "@/lib/format/home-label";

export const generateMetadata = localizedTitle("Receipts", "Recibos");

export const dynamic = "force-dynamic";

const view = "receipts";

export default async function ResidentReceiptsPage({ searchParams }: {
  searchParams: Promise<{ after?: string | string[]; lang?: string | string[] }>;
}) {
  const { after, lang } = await searchParams;
  const locale = authEntryLocale(lang);
  const copy = receiptCopy[locale];
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const historyHref = receiptLanguageHref(receiptHistoryPath, locale);
  const pageHref = (id?: string) => receiptLanguageHref(receiptHistoryPath, locale,
    id ? { view, after: `${view}.${id}` } : { view });
  const afterId = queueCursorId(after, view);
  const history = after !== undefined && !afterId
    ? { mode: "cursorUnavailable" as const }
    : await getResidentPaymentReceipts(afterId);

  return <LivingShell maxWidth="max-w-3xl" locale={locale}>
    <div lang={locale} className="space-y-6">
      <Button asChild size="sm" variant="ghost"><Link href={receiptLanguageHref("/home", locale)}><ArrowLeft aria-hidden="true" className="h-4 w-4" />{copy.backHome}</Link></Button>
      <PageHeader title={copy.history} description={copy.historyDescription} />
      {history.mode === "cursorUnavailable" ? <Alert variant="info">
        <AlertTitle>{copy.historyUnavailable}</AlertTitle>
        <AlertDescription><Link href={historyHref} className="font-medium underline">{copy.firstPageRecovery}</Link></AlertDescription>
      </Alert> : history.mode === "unavailable" ? <Alert variant="destructive">
        <AlertTitle>{copy.receiptsUnavailable}</AlertTitle>
        <AlertDescription>{copy.retryLead} <Link href={historyHref} className="font-medium underline">{copy.tryAgain}</Link>.</AlertDescription>
      </Alert> : <>
        {history.mode === "setup" ? <Alert variant="info">
          <AlertTitle>{copy.preview}</AlertTitle>
          <AlertDescription>{copy.previewDetail}</AlertDescription>
        </Alert> : null}
        {history.items.length ? <ul aria-label={copy.list} className="divide-y overflow-hidden rounded-xl border bg-card">
          {history.items.map((receipt) => (
            <li key={receipt.paymentId}>
              <Link href={receiptLanguageHref(`/receipts/${receipt.receiptDocumentId}`, locale, { from: "receipt-history" })}
                className="group flex flex-wrap items-center justify-between gap-4 px-5 py-4 hover:bg-[var(--brand-subtle)]">
                <div className="min-w-0 break-words">
                  <p className="font-semibold group-hover:text-primary">{receipt.publicReference}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{homeLabel(receipt.propertyName, receipt.unitCode, locale)}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {receipt.receivedAt ? <time dateTime={receipt.receivedAt}>{date.format(new Date(receipt.receivedAt))} UTC</time> : copy.dateUnavailable}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <p data-financial-value className="font-mono font-medium">{new Intl.NumberFormat(locale, {
                    style: "currency", currency: receipt.currencyCode,
                  }).format(receipt.amountMinor / 100)}</p>
                  <Badge variant={receipt.status === "succeeded" ? "success" : "neutral"}>{residentHomePaymentStatus(locale, receipt.status)}</Badge>
                  <ArrowRight aria-hidden="true" className="h-4 w-4 text-muted-foreground" />
                </div>
              </Link>
            </li>
          ))}
        </ul> : <EmptyState icon={ReceiptText} title={afterId ? copy.noMore : copy.empty} />}
        {(afterId || history.nextId) && <nav aria-label={copy.pages} className="flex flex-wrap gap-2 px-5 py-4">
          {afterId && <Button size="sm" variant="outline" asChild><Link href={pageHref()}>{copy.firstPage}</Link></Button>}
          {history.nextId && <Button size="sm" variant="outline" asChild>
            <Link rel="next" href={pageHref(history.nextId)}>{copy.nextPage}</Link>
          </Button>}
        </nav>}
      </>}
    </div>
  </LivingShell>;
}
