import Link from "next/link";
import {
  ArrowRight,
  CircleAlert,
  CircleCheckBig,
  Plus,
  WalletCards,
} from "lucide-react";
import { EmptyState } from "@/components/crecy/empty-state";
import { MetricStrip, type MetricStripItem } from "@/components/crecy/metric-strip";
import { PageHeader } from "@/components/crecy/page-header";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getOperatorPaymentWorkspace, getOperatorReceivableRegister, getOperatorWriteOffOptions } from "@/lib/data/finance";
import { getPaymentExportProperties } from "@/lib/data/payment-exports";
import { paymentReferenceLimit, paymentRegisterHref, type PaymentRegisterQuery } from "@/lib/data/operator-payment-register";
import { receivableRegisterInput, receivableRegisterSearch, type ReceivableRegisterQuery } from "@/lib/data/operator-receivable-register";
import { getOperatorSettlementReconciliation, reconciliationHref, reconciliationSearch, type ReconciliationLane,
  type ReconciliationPage, type SettlementReconciliationQuery } from "@/lib/data/operator-settlement-reconciliation";
import { writeOffSearch, writeOffSelection, type WriteOffQuery } from "@/lib/data/operator-write-off-query";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { PaymentExportForm } from "./payment-export-form";
import { ResolveExceptionControl } from "./resolve-exception-control";
import { WriteOffPanel } from "./write-off-panel";
import { ResidentBalancesPanel } from "./resident-balances-panel";
import type { Metadata } from "next";
import { homeLabel } from "@/lib/format/home-label";

export const dynamic = "force-dynamic";

const money = (amount: number, currency: string) => new Intl.NumberFormat("en-US", {
  style: "currency",
  currency,
}).format(amount / 100);

const sourceLabel = (source: string) => ({
  cash: "Cash",
  check: "Check",
  external_bank_transfer: "Bank transfer",
  other_manual: "Other",
  provider: "Online payment",
}[source] ?? source);

const label = (value: string) => value.replaceAll("_", " ");
const reconciliationBadge = (status: string) => status === "reconciled"
  ? "success" as const
  : status === "exception"
    ? "warning" as const
    : "neutral" as const;

const describeCurrencyTotals = (entries: [string, number][]) =>
  entries.map(([currency, amount]) => `${currency} ${money(amount, currency)}`).join(" · ");

function ReceivedDate({ value }: { value: string | null }) {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? <time dateTime={value ?? undefined}>{date.toLocaleDateString()}</time> : "No received date";
}

const reconciliationPageNames = {
  settlements: { single: "settlement", plural: "settlement batches" },
  exceptions: { single: "exception", plural: "open exceptions" },
  conflicts: { single: "allocation", plural: "allocation conflicts" },
} as const;

function ReconciliationPages({ lane, page, search }: {
  lane: ReconciliationLane; page: ReconciliationPage<unknown>; search: URLSearchParams;
}) {
  const { single, plural } = reconciliationPageNames[lane];
  if (page.total === null || (!page.total && !page.invalidCursor && !page.after)) return null;
  return <div className="space-y-2 border-t px-5 py-4 text-sm sm:px-6">
    {page.invalidCursor ? <p>This {single} page is unavailable.</p> :
      <p className="text-muted-foreground">Showing {page.items.length} of {page.total} {plural}</p>}
    {(page.invalidCursor || page.after || page.next) ? <nav aria-label={`${plural} pages`} className="flex flex-wrap gap-3">
      {page.invalidCursor || page.after ? <Button asChild size="sm" variant="outline">
        <Link href={reconciliationHref(search, lane, null)}>First {single} page</Link>
      </Button> : null}
      {page.next ? <Button asChild size="sm" variant="outline">
        <Link rel="next" href={reconciliationHref(search, lane, page.next)}>Next {single} page</Link>
      </Button> : null}
    </nav> : null}
  </div>;
}

export const metadata: Metadata = { title: "Payments" };

export default async function PaymentsPage({ searchParams }: {
  searchParams: Promise<PaymentRegisterQuery & ReceivableRegisterQuery & SettlementReconciliationQuery & WriteOffQuery>;
}) {
  const [organizationId, query] = await Promise.all([getActiveOrganizationId(), searchParams]);
  const writeOff = writeOffSelection(query);
  const [workspace, receivables, exportProperties, reconciliation, writeOffPage] = await Promise.all([
    getOperatorPaymentWorkspace(organizationId, query),
    getOperatorReceivableRegister(organizationId, query),
    getPaymentExportProperties(organizationId),
    getOperatorSettlementReconciliation(organizationId, query),
    getOperatorWriteOffOptions(organizationId, writeOff.invalid ? null : writeOff.tenancyId, writeOff.invalid ? null : writeOff.afterId),
  ]);
  const { register, collected, review } = workspace;
  const { settlements, exceptions, conflicts } = reconciliation;
  const readableSettlementHistories = new Set(settlements.items.filter((batch) => batch.canReadResolutionHistory).map((batch) => batch.settlementId));
  const canReviewResolution = workspace.mode === "ready" && exceptions.items.length > 0;
  const canReviewWriteOff = Boolean(organizationId && organizationId === writeOffPage.organizationId
    && writeOffPage.mode === "ready" && writeOffPage.selected && !writeOffPage.unavailable && !writeOff.invalid);
  const reviewAuth = canReviewResolution || canReviewWriteOff
    ? await createClient().then((client) => client.auth.getUser()).catch(() => null) : null;
  const reviewActorId = reviewAuth?.error ? null : reviewAuth?.data.user?.id ?? null;
  const resolutionActorId = canReviewResolution ? reviewActorId : null;
  const balanceInput = receivableRegisterInput(query);
  const balanceSearch = balanceInput.invalid || receivables.unavailable ? new URLSearchParams() : receivableRegisterSearch(balanceInput);
  const paymentSearch = new URLSearchParams();
  if (register.reference) paymentSearch.set("paymentReference", register.reference);
  if (register.after && !register.invalidPage && typeof query.paymentAfter === "string") paymentSearch.set("paymentAfter", query.paymentAfter);
  const writeOffParams = writeOff.invalid || writeOffPage.unavailable ? new URLSearchParams() : writeOffSearch(writeOff);
  const reconciliationState = reconciliationSearch(reconciliation);
  const paymentPageState = new URLSearchParams([...balanceSearch, ...reconciliationState, ...writeOffParams]);
  const balancePageState = new URLSearchParams([...paymentSearch, ...reconciliationState, ...writeOffParams]);
  const reconciliationPageState = new URLSearchParams([...paymentSearch, ...balanceSearch, ...reconciliationState, ...writeOffParams]);
  const outstanding = receivables.totals.flatMap(({ currencyCode, outstandingMinor }): [string, number][] =>
    outstandingMinor > 0 ? [[currencyCode, outstandingMinor]] : []);
  const credits = receivables.totals.flatMap(({ currencyCode, creditMinor }): [string, number][] =>
    creditMinor > 0 ? [[currencyCode, creditMinor]] : []);
  const queueUnavailable = workspace.mode === "error";
  const needsReconciliation = (settlements.pendingTotal ?? 0) > 0;

  const outstandingValue = outstanding.length === 0
    ? "—"
    : outstanding.length === 1
      ? money(outstanding[0][1], outstanding[0][0])
      : `${outstanding.length} currencies`;

  const metrics: MetricStripItem[] = [
    {
      label: "Outstanding",
      value: outstandingValue,
      detail: receivables.mode === "error" ? "Current balances unavailable" : <>
        <p>{describeCurrencyTotals(outstanding) || "No outstanding receivables"}</p>
        {credits.length ? <p className="mt-1"><span className="font-medium text-foreground">Resident credits</span>{" · "}{describeCurrencyTotals(credits)}</p> : null}
      </>,
      emphasis: outstanding.length ? "finance" : "default",
    },
    {
      label: "Collected payments",
      value: queueUnavailable ? "—" : collected,
      detail: "Succeeded or subsequently refunded receipts",
    },
    {
      label: "Payments to review",
      value: queueUnavailable ? "—" : review,
      detail: "Pending, failed, returned, or unapplied",
      emphasis: review ? "warning" : "default",
    },
    {
      label: "Reconciliation exceptions",
      value: exceptions.total ?? "—",
      detail: exceptions.total === null ? "Current count unavailable" : "Provider-settlement mismatches still open",
      emphasis: exceptions.total ? "danger" : "default",
    },
  ];

  return (
    <div className="mx-auto max-w-[1480px] space-y-7">
      <PageHeader
        context="Money"
        title="Payments"
        description="What residents owe, the payments you've received, and online payouts that need a check, all in one place."
        actions={
          <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <Link href="/settings/payments">Online payment setup</Link>
          </Button>
          <Button asChild>
            <Link href="/app/payments/record">
              <Plus aria-hidden="true" className="h-4 w-4" />
              Record payment
            </Link>
          </Button>
          </div>
        }
      />

      {workspace.mode === "setup" ? (
        <Alert variant="info">
          <CircleAlert aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>Finance preview</AlertTitle>
          <AlertDescription>Sample data demonstrates the complete payment workflow until Supabase is connected.</AlertDescription>
        </Alert>
      ) : null}

      {workspace.mode === "error" ? (
        <Alert variant="destructive">
          <CircleAlert aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>We couldn&apos;t load your payments</AlertTitle>
          <AlertDescription>Refresh the page to try again.</AlertDescription>
        </Alert>
      ) : null}

      <MetricStrip items={metrics} />

      {organizationId ? <PaymentExportForm organizationId={organizationId} properties={exportProperties} /> : null}

      <WorkspacePanel
        title="Recent payments"
        description="A recorded payment can't be edited. To fix a mistake, reverse it and record it again."
        bodyClassName="p-0"
      >
        <div id="recent-payments" className="space-y-3 border-b px-5 py-4 scroll-mt-24 sm:px-6">
          <form action="/app/payments#recent-payments" method="get" className="flex flex-wrap items-end gap-3">
            {[...paymentPageState].map(([key, value]) => <input key={key} type="hidden" name={key} value={value} />)}
            <div className="min-w-52 flex-1 space-y-2 sm:max-w-md">
              <Label htmlFor="payment-reference">Payment or external reference</Label>
              <Input id="payment-reference" name="paymentReference" type="search" key={register.reference}
                defaultValue={register.reference} maxLength={paymentReferenceLimit} />
            </div>
            <Button type="submit" variant="outline">Find payment</Button>
            {register.reference || !register.validReference ? <Button asChild variant="ghost"><Link href={paymentRegisterHref("", undefined, paymentPageState)}>Clear reference</Link></Button> : null}
          </form>
          {register.items.length ? <p className="text-sm text-muted-foreground">
            Showing {register.start + 1}–{register.start + register.items.length} of {register.total} payments
          </p> : null}
        </div>
        {!register.validReference ? <p className="px-5 py-6 text-sm text-muted-foreground">
          Enter a payment or external reference with at most {paymentReferenceLimit} characters.
        </p> : queueUnavailable ? (
          <EmptyState icon={CircleAlert} title="Recent payments unavailable" description="Refresh to review recorded payments." />
        ) : register.invalidPage ? <p className="px-5 py-6 text-sm text-muted-foreground">
          This payment page is unavailable. <Link href={paymentRegisterHref(register.reference, undefined, paymentPageState)} className="font-medium underline">Start from the first page</Link>
        </p> : register.items.length ? (
          /*
           * Six columns need 860px. On a 390px phone the register showed one — the resident — and
           * put the amount just past the right edge, clipped mid-glyph: a $850.00 receipt and a
           * failed $500.00 attempt were told apart by nothing a thumb could see. The columns below
           * are dropped by container size rather than viewport, because this register also renders
           * inside narrower cards elsewhere; what governs it is the space it actually has.
           *
           * Dropped, never crushed. Every row links to the payment, which carries the full record,
           * and the two signals an operator scans for — how much, and did it land — are promoted
           * into the cells that survive.
           */
          <div role="region" aria-label="Recent payments" tabIndex={0} className="@container overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40">
            <div className="divide-y @xl:hidden">
              {register.items.map((payment) => (
                <Link
                  key={payment.paymentId}
                  href={"/app/payments/" + payment.paymentId}
                  data-mobile-record
                  className="group block px-5 py-4 transition-colors hover:bg-[var(--brand-subtle)] active:bg-[var(--brand-subtle)] sm:px-6"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold tracking-[-0.01em]">{payment.householdName}</p>
                      <p className="mt-1 text-xs leading-5 text-muted-foreground">
                        {homeLabel(payment.propertyName, payment.unitCode)}
                      </p>
                      <p className="mt-0.5 font-mono text-[0.7rem] text-muted-foreground">{payment.publicReference}</p>
                    </div>
                    <ArrowRight aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
                  </div>

                  <div className="mt-4 flex items-end justify-between gap-3 border-t pt-3">
                    <div>
                      <p className="text-[0.7rem] font-medium uppercase tracking-wide text-muted-foreground">Amount</p>
                      <p data-financial-value className="mt-1 text-lg font-semibold">{money(payment.amountMinor, payment.currencyCode)}</p>
                    </div>
                    <Badge variant={payment.status === "succeeded" ? "success" : ["failed", "returned"].includes(payment.status) ? "warning" : "neutral"}>
                      {label(payment.status)}
                    </Badge>
                  </div>

                  <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
                    <div>
                      <dt className="text-muted-foreground">Source</dt>
                      <dd className="mt-1 font-medium">{sourceLabel(payment.source)}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">Reconciliation</dt>
                      <dd className="mt-1">
                        {payment.reconciliationStatus
                          ? <Badge variant={reconciliationBadge(payment.reconciliationStatus)}>{label(payment.reconciliationStatus)}</Badge>
                          : <span className="font-medium">—</span>}
                      </dd>
                    </div>
                    <div className="col-span-2">
                      <dt className="text-muted-foreground">Received</dt>
                      <dd className="mt-1 font-medium">
                        <ReceivedDate value={payment.receivedAt} />
                      </dd>
                    </div>
                  </dl>
                </Link>
              ))}
            </div>

            <table className="hidden w-full border-collapse text-left text-sm @xl:table @xl:min-w-[860px]">
              <thead className="border-b bg-[var(--surface-subtle)]/70 text-xs font-medium text-muted-foreground">
                <tr>
                  <th scope="col" className="px-5 py-3 sm:px-6">Resident</th>
                  <th scope="col" className="px-4 py-3">Amount</th>
                  <th scope="col" className="hidden px-4 py-3 @xl:table-cell">Source</th>
                  <th scope="col" className="hidden px-4 py-3 @xl:table-cell">Payment</th>
                  <th scope="col" className="hidden px-4 py-3 @xl:table-cell">Reconciliation</th>
                  <th scope="col" className="w-12 px-4 py-3"><span className="sr-only">Open</span></th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {register.items.map((payment) => (
                  <tr key={payment.paymentId} className="group transition-colors hover:bg-[var(--brand-subtle)]">
                    <td className="px-5 py-4 sm:px-6">
                      <Link href={`/app/payments/${payment.paymentId}`} className="font-semibold tracking-[-0.01em] group-hover:text-primary">
                        {payment.householdName}
                      </Link>
                      <p className="mt-1 text-xs text-muted-foreground">{homeLabel(payment.propertyName, payment.unitCode)} · {payment.publicReference}</p>
                    </td>
                    <td data-financial-value className="px-4 py-4 font-semibold">
                      {money(payment.amountMinor, payment.currencyCode)}
                      {/* The state of the payment rides along with the amount once the Payment
                          column is gone. Exactly one of the two is ever displayed, so a screen
                          reader is never read the status twice. */}
                      <span className="mt-1.5 block @xl:hidden">
                        <Badge variant={payment.status === "succeeded" ? "success" : ["failed", "returned"].includes(payment.status) ? "warning" : "neutral"}>
                          {label(payment.status)}
                        </Badge>
                      </span>
                    </td>
                    <td className="hidden px-4 py-4 @xl:table-cell">
                      <p>{sourceLabel(payment.source)}</p>
                      <p className="mt-1 text-xs text-muted-foreground"><ReceivedDate value={payment.receivedAt} /></p>
                    </td>
                    <td className="hidden px-4 py-4 @xl:table-cell">
                      <Badge variant={payment.status === "succeeded" ? "success" : ["failed", "returned"].includes(payment.status) ? "warning" : "neutral"}>
                        {label(payment.status)}
                      </Badge>
                    </td>
                    <td className="hidden px-4 py-4 @xl:table-cell">
                      {payment.reconciliationStatus
                        ? <Badge variant={reconciliationBadge(payment.reconciliationStatus)}>{label(payment.reconciliationStatus)}</Badge>
                        : <span className="text-muted-foreground">—</span>}
                    </td>
                    <td className="px-4 py-4 text-right">
                      <Link
                        href={`/app/payments/${payment.paymentId}`}
                        aria-label={`Open payment ${payment.publicReference}`}
                        className="inline-flex text-muted-foreground transition-colors hover:text-primary"
                      >
                        <ArrowRight aria-hidden="true" className="h-4 w-4" />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : register.reference ? <p className="px-5 py-6 text-sm text-muted-foreground">No payments match that exact reference.</p> : (
          <EmptyState
            icon={WalletCards}
            title="No payments recorded"
            description="Record a payment you received outside Crecy, such as cash or a check, against rent that's due."
            action={<Button asChild variant="outline" size="sm"><Link href="/app/payments/record">Record payment</Link></Button>}
          />
        )}
        {!register.invalidPage && (register.after || register.next) ? <nav aria-label="Payment pages" className="flex flex-wrap gap-3 border-t px-5 py-4 sm:px-6">
          {register.after ? <Button asChild size="sm" variant="outline"><Link href={paymentRegisterHref(register.reference, undefined, paymentPageState)}>First page</Link></Button> : null}
          {register.next ? <Button asChild size="sm" variant="outline"><Link rel="next" href={paymentRegisterHref(register.reference, register.next, paymentPageState)}>Next page</Link></Button> : null}
        </nav> : null}
      </WorkspacePanel>

      <section id="settlement-reconciliation" aria-label="Settlement reconciliation" className="grid scroll-mt-24 gap-6 xl:grid-cols-[minmax(0,1.05fr)_minmax(380px,.95fr)]">
        <WorkspacePanel
          title="Provider settlements"
          description="Online payouts to your bank. A payout is added to your books only when its payments, fees and total all match."
          bodyClassName="p-0"
        >
          {settlements.total === null ? <EmptyState icon={CircleAlert} title="Provider settlements unavailable"
            description="Current settlement batches could not be loaded." className="py-10" /> : settlements.items.length ? (
            <div className="divide-y">
              {settlements.items.map((settlement) => (
                <div key={settlement.settlementId} className="px-5 py-5 sm:px-6">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="font-mono text-sm font-semibold">{settlement.publicReference}</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {settlement.receivedAt
                          ? `Received ${new Date(settlement.receivedAt).toLocaleDateString()}`
                          : settlement.expectedArrivalDate
                            ? `Expected ${settlement.expectedArrivalDate}`
                            : "Arrival pending"}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Badge variant={settlement.providerStatus === "paid" ? "success" : "neutral"}>{label(settlement.providerStatus)}</Badge>
                      <Badge variant={reconciliationBadge(settlement.reconciliationStatus)}>{label(settlement.reconciliationStatus)}</Badge>
                    </div>
                  </div>

                  <dl className="mt-4 grid grid-cols-3 border-y text-sm">
                    {[
                      ["Gross", settlement.grossMinor],
                      ["Fees", settlement.feeMinor],
                      ["Net", settlement.netMinor],
                    ].map(([term, amount], index) => (
                      <div key={String(term)} className={`py-3 ${index > 0 ? "border-l pl-4" : ""}`}>
                        <dt className="text-xs text-muted-foreground">{String(term)}</dt>
                        <dd data-financial-value className="mt-1 font-semibold">{money(Number(amount), settlement.currencyCode)}</dd>
                      </div>
                    ))}
                  </dl>

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <p className="text-muted-foreground">{settlement.matchedCount} of {settlement.itemCount} items matched</p>
                    {settlement.canReadResolutionHistory ? (
                      <Link href={`/app/payments/settlements/${settlement.settlementId}/history`} aria-label={`Resolution history for ${settlement.publicReference}`}
                        className="font-semibold text-primary underline-offset-4 hover:underline">
                        Resolution history
                      </Link>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          ) : settlements.total === 0 && !settlements.invalidCursor ? (
            <EmptyState
              icon={CircleCheckBig}
              title="No settlements imported"
              description="Signed provider payout events will appear here."
              className="py-10"
            />
          ) : null}
          <ReconciliationPages lane="settlements" page={settlements} search={reconciliationPageState} />
        </WorkspacePanel>

        <WorkspacePanel
          title="Exception queue"
          description="Payouts that don't match. Each one stays here until someone on your team decides how to resolve it."
          actions={exceptions.total === null ? null : <Badge variant={exceptions.total ? "warning" : "neutral"}>{exceptions.total} open</Badge>}
          bodyClassName="p-0"
        >
          <div id="open-reconciliation-exceptions" className="scroll-mt-24">
          {exceptions.total === null ? (
            <EmptyState icon={CircleAlert} title="Exception queue unavailable" description="Refresh to review current exceptions." className="py-10" />
          ) : exceptions.items.length ? (
            <div className="divide-y">
              {exceptions.items.map((exception) => (
                <div key={`${exception.exceptionId}.${resolutionActorId ?? ""}`} className="px-5 py-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-mono text-sm font-semibold">{exception.settlementReference}</p>
                    <Badge variant="warning">{label(exception.exceptionType)}</Badge>
                  </div>
                  <p className="mt-3 text-sm leading-6">{exception.detail}</p>
                  <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    {exception.expectedMinor != null ? <span>Expected {money(exception.expectedMinor, exception.currencyCode)}</span> : null}
                    {exception.actualMinor != null ? <span>Actual {money(exception.actualMinor, exception.currencyCode)}</span> : null}
                    {exception.paymentReference ? <span>{exception.paymentReference}</span> : null}
                  </div>
                  <ResolveExceptionControl
                    exceptionId={exception.exceptionId}
                    settlementId={exception.settlementId}
                    organizationId={exception.organizationId}
                    actorId={resolutionActorId}
                    canReadHistory={readableSettlementHistories.has(exception.settlementId)}
                    status={exception.status}
                    disabled={workspace.mode !== "ready"}
                  />
                </div>
              ))}
            </div>
          ) : exceptions.total === 0 && !exceptions.invalidCursor ? (
            <EmptyState
              icon={needsReconciliation ? CircleAlert : CircleCheckBig}
              title="No open exceptions"
              description={needsReconciliation
                ? "Some settlement batches still need reconciliation."
                : settlements.pendingTotal === 0 && (settlements.total ?? 0) > 0 ? "All listed settlement batches are reconciled." : undefined}
              className="py-10"
            />
          ) : null}
          <ReconciliationPages lane="exceptions" page={exceptions} search={reconciliationPageState} />
          </div>
        </WorkspacePanel>
      </section>

      {conflicts.total !== 0 || conflicts.invalidCursor || conflicts.after ? (
        <div id="allocation-review" className="scroll-mt-24">
          <WorkspacePanel
            title="Confirmed payments awaiting allocation review"
            description="Review the received payments and their charges. Amounts marked unapplied are recorded in the ledger."
            bodyClassName="p-0"
          >
            {conflicts.total === null ? <EmptyState icon={CircleAlert} title="Allocation review unavailable"
              description="Current allocation conflicts could not be loaded." className="py-10" /> : conflicts.items.length ? <ul className="divide-y">
              {conflicts.items.map((conflict) => (
                <li key={conflict.paymentId} className="flex items-center justify-between gap-4 px-5 py-4 text-sm">
                  <Link className="font-medium text-primary hover:underline" href={`/app/payments/${conflict.paymentId}`}>
                    {conflict.paymentReference}
                  </Link>
                  <span data-financial-value>{money(conflict.amountMinor, conflict.currencyCode)}{conflict.isBookedCash ? " unapplied" : " confirmed at Stripe"}</span>
                </li>
              ))}
            </ul> : null}
            <ReconciliationPages lane="conflicts" page={conflicts} search={reconciliationPageState} />
          </WorkspacePanel>
        </div>
      ) : null}

      <ResidentBalancesPanel page={receivables} properties={exportProperties} paymentSearch={balancePageState}
        propertyId={balanceInput.propertyId} afterId={balanceInput.afterId} tenancyId={balanceInput.tenancyId} />

      <WriteOffPanel page={writeOffPage} retained={new URLSearchParams([...paymentSearch, ...balanceSearch, ...reconciliationState])}
        actorId={canReviewWriteOff ? reviewActorId : null} afterId={writeOff.afterId} invalid={writeOff.invalid} />
    </div>
  );
}
