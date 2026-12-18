import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, CircleAlert, Download, FileLock2, ReceiptText, ShieldCheck } from "lucide-react";
import { Wordmark } from "@/components/brand/wordmark";
import { PageHeader } from "@/components/crecy/page-header";
import { OwnerShell } from "@/components/owner/owner-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getOwnerStatementDetail } from "@/lib/data/owner-statements";
import { ownerOverviewCopy } from "../../owner-overview-copy";
import { ownerStatementCategory, ownerStatementCopy } from "../statement-copy";
import { ownerStatementHref } from "../statement-paths";
import { PrintButton } from "./print-button";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Statement", "Estado de cuenta");

export const dynamic = "force-dynamic";

export default async function OwnerStatementDetailPage({ params, searchParams }: {
  params: Promise<{ statementId: string }>;
  searchParams: Promise<{ lang?: string | string[] }>;
}) {
  const [{ statementId }, { lang }] = await Promise.all([params, searchParams]);
  const locale = authEntryLocale(lang);
  const copy = ownerStatementCopy[locale];
  const finance = ownerOverviewCopy[locale];
  const detail = await getOwnerStatementDetail(statementId);
  if (detail.mode === "ready" && !detail.item) notFound();
  const item = detail.item;
  const latest = item?.versionHistory?.latest;
  const previous = item?.versionHistory?.previous;
  const money = (amountMinor: number, currency: string) => new Intl.NumberFormat(locale, { style: "currency", currency }).format(amountMinor / 100);
  const dateFormat = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const finalizedFormat = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  const date = (value: string) => dateFormat.format(new Date(`${value}T12:00:00.000Z`));

  return (
    <OwnerShell
      chromeTitle={copy.financialRecords}
      chromeDescription={copy.detailChrome}
      chromeLocale={locale}
      mainClassName="print:w-full"
    >
      <article lang={locale} className="space-y-7 print:space-y-5">
        <div className="hidden items-center justify-between border-b-2 pb-4 print:flex">
          <Wordmark product="Owner" className="max-w-[9rem]" />
          <p className="text-xs text-muted-foreground">{copy.printHeading}</p>
        </div>

        <Button asChild variant="ghost" size="sm" className="-ml-2 print:hidden">
          <Link href={ownerStatementHref(locale)}><ArrowLeft aria-hidden="true" className="h-4 w-4" />{copy.back}</Link>
        </Button>

        {detail.mode === "setup" ? (
          <Alert variant="info" className="print:hidden">
            <ShieldCheck aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.preview}</AlertTitle>
            <AlertDescription>{copy.detailPreview}</AlertDescription>
          </Alert>
        ) : null}

        {detail.mode === "error" || !item ? (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.detailUnavailable}</AlertTitle>
            <AlertDescription>{copy.refresh}{detail.requestId ? ` ${copy.request(detail.requestId)}` : null}</AlertDescription>
          </Alert>
        ) : (
          <>
            <PageHeader
              context={`${item.snapshot.ownerName} · ${item.snapshot.currencyCode}`}
              title={copy.detailTitle(item.snapshot.propertyName)}
              description={`${date(item.snapshot.periodStart)} – ${date(item.snapshot.periodEnd)}. ${copy.scope}`}
              meta={`${copy.series} ${item.statementSeriesId.slice(0, 8)} · ${copy.version(item.versionNumber)}`}
              actions={detail.mode === "ready" ? (
                <div className="flex flex-wrap gap-2 print:hidden">
                  <Button asChild variant="outline" size="sm">
                    <a href={`/api/v1/owner-statements/${statementId}/export`}><Download aria-hidden="true" className="h-4 w-4" />{copy.download}</a>
                  </Button>
                  <PrintButton label={copy.print} />
                </div>
              ) : undefined}
            />

            {latest ? (
              <Alert variant="warning">
                <AlertTitle>{copy.supersededTitle}</AlertTitle>
                <AlertDescription>
                  <Link href={ownerStatementHref(locale, latest.statementSnapshotId)} className="font-semibold underline underline-offset-4">
                    {copy.latestVersion(latest.versionNumber)}
                  </Link>
                </AlertDescription>
              </Alert>
            ) : null}

            {item.correctionReason ? (
              <Alert variant="warning">
                <AlertTitle>{copy.correctedTitle}</AlertTitle>
                <AlertDescription>{item.correctionReason}</AlertDescription>
              </Alert>
            ) : null}
            {previous ? (
              <Button asChild variant="outline" size="sm" className="print:hidden">
                <Link href={ownerStatementHref(locale, previous.statementSnapshotId)}>{copy.previousVersion(previous.versionNumber)}</Link>
              </Button>
            ) : null}

            <section aria-label={copy.financialSummary} className="overflow-hidden border-y bg-card sm:rounded-[1rem] sm:border">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3 text-xs text-muted-foreground sm:px-6">
                <span>{copy.finalizedPosition}</span>
                <Badge variant={latest || item.correctionReason ? "warning" : "success"}>{latest ? copy.superseded : copy.finalized} · v{item.versionNumber}</Badge>
              </div>
              <div className="grid lg:grid-cols-[minmax(250px,1.15fr)_repeat(2,minmax(0,1fr))]">
                <div className="border-b px-5 py-7 sm:px-6 lg:row-span-2 lg:border-r lg:border-b-0 lg:py-8">
                  <p className="text-sm font-medium text-muted-foreground">{finance.netOwnerPosition}</p>
                  <p data-financial-value className="mt-3 text-[2.35rem] font-semibold leading-none tracking-[-0.05em] text-[var(--finance-accent)] sm:text-[2.8rem]">
                    {money(item.snapshot.netOwnerPositionMinor, item.snapshot.currencyCode)}
                  </p>
                  <p className="mt-4 max-w-xs text-xs leading-5 text-muted-foreground">{copy.positionDetail}</p>
                </div>
                <div className="border-b px-5 py-5 sm:px-6 lg:border-r">
                  <p className="text-xs font-medium text-muted-foreground">{finance.periodIncome}</p>
                  <p data-financial-value className="mt-2 text-xl font-semibold tracking-[-0.03em]">{money(item.snapshot.incomeMinor, item.snapshot.currencyCode)}</p>
                </div>
                <div className="border-b px-5 py-5 sm:px-6">
                  <p className="text-xs font-medium text-muted-foreground">{finance.operatingExpenses}</p>
                  <p data-financial-value className="mt-2 text-xl font-semibold tracking-[-0.03em]">{money(item.snapshot.expenseMinor, item.snapshot.currencyCode)}</p>
                </div>
                <div className="border-b px-5 py-5 sm:px-6 lg:border-r lg:border-b-0">
                  <p className="text-xs font-medium text-muted-foreground">{copy.managementFees}</p>
                  <p data-financial-value className="mt-2 text-xl font-semibold tracking-[-0.03em]">{money(item.snapshot.managementFeeMinor, item.snapshot.currencyCode)}</p>
                </div>
                <div className="px-5 py-5 sm:px-6">
                  <p className="text-xs font-medium text-muted-foreground">{finance.currentOwnerPayable}</p>
                  <p data-financial-value className="mt-2 text-xl font-semibold tracking-[-0.03em] text-[var(--finance-accent)]">{money(item.ownerPayableMinor, item.snapshot.currencyCode)}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{copy.afterRemittances}</p>
                </div>
              </div>
            </section>

            <div className="overflow-hidden border-y bg-card sm:rounded-xl sm:border xl:grid xl:grid-cols-[minmax(0,1.45fr)_minmax(280px,.55fr)]">
              <section aria-labelledby="account-summary-heading" className="min-w-0">
                <header className="border-b px-5 py-5 sm:px-6">
                  <h2 id="account-summary-heading" className="text-base font-semibold tracking-[-0.015em]">{copy.accountSummary}</h2>
                  <p className="mt-1 text-sm leading-6 text-muted-foreground">{copy.summaryDetail(item.snapshot.sourceTransactionCount)}</p>
                </header>

                <div className="divide-y md:hidden">
                  {item.snapshot.lines.map((line) => (
                    <div key={line.accountCode} className="grid grid-cols-[minmax(0,1fr)_auto] gap-4 px-5 py-4">
                      <div className="min-w-0">
                        <p className="text-xs text-muted-foreground">{line.accountCode} · {ownerStatementCategory(line.category, locale)}</p>
                        <p className="mt-1 font-medium">{line.accountName}</p>
                        <p className="mt-1 text-xs text-muted-foreground">{copy.entries(line.transactionCount)}</p>
                      </div>
                      <p data-financial-value className="font-semibold">{money(line.amountMinor, item.snapshot.currencyCode)}</p>
                    </div>
                  ))}
                </div>

                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full min-w-[620px] border-collapse text-left text-sm">
                    <thead className="border-b bg-[var(--surface-subtle)]/70 text-xs font-medium text-muted-foreground">
                      <tr>
                        <th className="px-6 py-3">{copy.account}</th>
                        <th className="px-4 py-3">{copy.description}</th>
                        <th className="px-4 py-3">{copy.accountEntries}</th>
                        <th className="px-6 py-3 text-right">{copy.ownerAmount}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {item.snapshot.lines.map((line) => (
                        <tr key={line.accountCode}>
                          <td className="px-6 py-4"><span className="font-mono text-xs">{line.accountCode}</span><span className="mt-1 block text-xs text-muted-foreground">{ownerStatementCategory(line.category, locale)}</span></td>
                          <td className="px-4 py-4 font-medium">{line.accountName}</td>
                          <td className="px-4 py-4 text-muted-foreground">{line.transactionCount}</td>
                          <td data-financial-value className="px-6 py-4 text-right font-semibold">{money(line.amountMinor, item.snapshot.currencyCode)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <aside aria-labelledby="record-integrity-heading" className="border-t bg-[var(--surface-subtle)]/45 px-5 py-5 sm:px-6 xl:border-t-0 xl:border-l">
                <div className="flex items-center gap-2"><FileLock2 aria-hidden="true" className="h-4 w-4 text-primary" /><h2 id="record-integrity-heading" className="text-sm font-semibold">{copy.integrity}</h2></div>
                <dl className="mt-5 divide-y border-y text-sm">
                  <div className="py-3"><dt className="text-xs text-muted-foreground">{copy.finalized}</dt><dd className="mt-1 font-medium">{finalizedFormat.format(new Date(item.finalizedAt))}</dd></div>
                  <div className="py-3"><dt className="text-xs text-muted-foreground">{copy.statementVersion}</dt><dd className="mt-1 font-medium">{copy.version(item.versionNumber)}</dd></div>
                  <div className="py-3"><dt className="text-xs text-muted-foreground">{copy.sourceEntries}</dt><dd data-financial-value className="mt-1 font-medium">{item.snapshot.sourceEntryCount}</dd></div>
                  <div className="py-3"><dt className="text-xs text-muted-foreground">{copy.sourceTransactions}</dt><dd data-financial-value className="mt-1 font-medium">{item.snapshot.sourceTransactionCount}</dd></div>
                </dl>
                <div className="mt-5"><p className="text-xs text-muted-foreground">{copy.integrityHash}</p><p className="mt-2 break-all font-mono text-[0.7rem] leading-5 text-foreground">{item.sha256Hex}</p></div>
              </aside>
            </div>

            <section aria-labelledby="remittances-heading" className="border-y bg-card sm:rounded-xl sm:border">
              <header className="border-b px-5 py-5 sm:flex sm:items-end sm:justify-between sm:gap-5 sm:px-6">
                <div><h2 id="remittances-heading" className="text-base font-semibold tracking-[-0.015em]">{copy.remittances}</h2><p className="mt-1 text-sm leading-6 text-muted-foreground">{copy.remittanceDetail}</p></div>
                <p className="mt-3 text-xs text-muted-foreground sm:mt-0">{copy.recordCount(item.remittances.length)}</p>
              </header>
              {item.remittances.length ? (
                <div className="divide-y">
                  {item.remittances.map((remittance) => (
                    <div key={remittance.remittanceId} className="grid gap-3 px-5 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:px-6">
                      <div className="min-w-0"><p className="flex items-center gap-2 text-sm font-semibold"><ReceiptText aria-hidden="true" className="h-4 w-4 text-muted-foreground" />{remittance.publicReference}</p><p className="mt-1 text-xs text-muted-foreground">{finance.paid(date(remittance.paidOn))}{remittance.externalReference ? ` · ${remittance.externalReference}` : ""}</p></div>
                      <p data-financial-value className="text-lg font-semibold tracking-[-0.02em] text-[var(--finance-accent)]">{money(remittance.amountMinor, remittance.currencyCode)}</p>
                    </div>
                  ))}
                </div>
              ) : <p className="px-5 py-8 text-sm text-muted-foreground sm:px-6">{copy.noRemittances}</p>}
            </section>
          </>
        )}
      </article>
    </OwnerShell>
  );
}
