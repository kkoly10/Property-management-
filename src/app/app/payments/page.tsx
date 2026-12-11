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
import { getOperatorPaymentWorkspace, type ReceivableSummaryItem } from "@/lib/data/finance";
import { getPaymentExportProperties } from "@/lib/data/payment-exports";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { PaymentExportForm } from "./payment-export-form";
import { ResolveExceptionControl } from "./resolve-exception-control";
import { WriteOffChargesForm } from "./write-off-charges-form";
import { paymentReferenceLimit, paymentRegisterHref, paymentRegisterPage, type PaymentRegisterQuery } from "./payment-register";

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
}[source] ?? source);

const label = (value: string) => value.replaceAll("_", " ");
const reconciliationBadge = (status: string) => status === "reconciled"
  ? "success" as const
  : status === "exception"
    ? "warning" as const
    : "neutral" as const;

function receivableTotals(items: ReceivableSummaryItem[]) {
  const outstanding: Record<string, number> = {};
  const credits: Record<string, number> = {};
  for (const { balanceMinor, currencyCode } of items) {
    if (balanceMinor === 0) continue;
    const totals = balanceMinor > 0 ? outstanding : credits;
    totals[currencyCode] = (totals[currencyCode] ?? 0) + Math.abs(balanceMinor);
  }
  return { outstanding: Object.entries(outstanding), credits: Object.entries(credits) };
}

const describeCurrencyTotals = (entries: [string, number][]) =>
  entries.map(([currency, amount]) => `${currency} ${money(amount, currency)}`).join(" · ");

function ReceivedDate({ value }: { value: string | null }) {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? <time dateTime={value ?? undefined}>{date.toLocaleDateString()}</time> : "No received date";
}

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<PaymentRegisterQuery> }) {
  const [organizationId, query] = await Promise.all([getActiveOrganizationId(), searchParams]);
  const [workspace, exportProperties] = await Promise.all([
    getOperatorPaymentWorkspace(organizationId),
    getPaymentExportProperties(organizationId),
  ]);
  const register = paymentRegisterPage(workspace.payments, query);
  const { outstanding, credits } = receivableTotals(workspace.items);
  const queueUnavailable = workspace.mode === "error";
  const needsReconciliation = workspace.settlements.some((batch) => batch.reconciliationStatus !== "reconciled");
  const collected = workspace.payments.filter((payment) => ["succeeded", "partially_refunded", "refunded"].includes(payment.status)).length;
  const reviewPaymentIds = new Set(
    workspace.payments
      .filter((payment) => {
        const statusReview = ["pending", "created", "failed", "returned"].includes(payment.status);
        // Earlier summary schemas omit the ledger balance during a rolling release.
        const unappliedMinor = payment.unappliedMinor ?? (payment.amountMinor - (payment.allocatedMinor ?? 0));
        const unapplied = ["succeeded", "partially_refunded"].includes(payment.status)
          && unappliedMinor > 0;
        return statusReview || unapplied;
      })
      .map((payment) => payment.paymentId),
  );

  const outstandingValue = outstanding.length === 0
    ? "—"
    : outstanding.length === 1
      ? money(outstanding[0][1], outstanding[0][0])
      : `${outstanding.length} currencies`;

  const metrics: MetricStripItem[] = [
    {
      label: "Outstanding",
      value: outstandingValue,
      detail: <>
        <p>{describeCurrencyTotals(outstanding) || "No outstanding receivables"}</p>
        {credits.length ? <p className="mt-1"><span className="font-medium text-foreground">Resident credits</span>{" · "}{describeCurrencyTotals(credits)}</p> : null}
      </>,
      emphasis: outstanding.length ? "finance" : "default",
    },
    {
      label: "Collected payments",
      value: collected,
      detail: "Succeeded or subsequently refunded receipts",
    },
    {
      label: "Payments to review",
      value: reviewPaymentIds.size,
      detail: "Pending, failed, returned, or unapplied",
      emphasis: reviewPaymentIds.size ? "warning" : "default",
    },
    {
      label: "Reconciliation exceptions",
      value: queueUnavailable ? "—" : workspace.exceptions.length,
      detail: queueUnavailable ? "Current count unavailable" : "Provider-settlement mismatches still open",
      emphasis: workspace.exceptions.length ? "danger" : "default",
    },
  ];

  return (
    <div className="mx-auto max-w-[1480px] space-y-7">
      <PageHeader
        context="Money"
        title="Payments"
        description="Journal-derived balances, controlled receipts, provider settlement reconciliation, and exception handling in one financial workspace."
        actions={
          <Button asChild>
            <Link href="/app/payments/record">
              <Plus aria-hidden="true" className="h-4 w-4" />
              Record payment
            </Link>
          </Button>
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
          <AlertTitle>Payments unavailable</AlertTitle>
          <AlertDescription>Refresh and try again. Request {workspace.requestId}.</AlertDescription>
        </Alert>
      ) : null}

      <MetricStrip items={metrics} />

      {organizationId ? <PaymentExportForm organizationId={organizationId} properties={exportProperties} /> : null}

      <WorkspacePanel
        title="Recent payments"
        description="Successful receipts are immutable; reconciliation remains a separate control."
        bodyClassName="p-0"
      >
        <div id="recent-payments" className="space-y-3 border-b px-5 py-4 scroll-mt-24 sm:px-6">
          <form action="/app/payments#recent-payments" method="get" className="flex flex-wrap items-end gap-3">
            <div className="min-w-52 flex-1 space-y-2 sm:max-w-md">
              <Label htmlFor="payment-reference">Payment or external reference</Label>
              <Input id="payment-reference" name="paymentReference" type="search" key={register.reference}
                defaultValue={register.reference} maxLength={paymentReferenceLimit} />
            </div>
            <Button type="submit" variant="outline">Find payment</Button>
            {register.reference || !register.validReference ? <Button asChild variant="ghost"><Link href={paymentRegisterHref("")}>Clear reference</Link></Button> : null}
          </form>
          {register.items.length ? <p className="text-sm text-muted-foreground">
            Showing {register.start + 1}–{register.start + register.items.length} of {register.total} payments
          </p> : null}
        </div>
        {!register.validReference ? <p className="px-5 py-6 text-sm text-muted-foreground">
          Enter a payment or external reference with at most {paymentReferenceLimit} characters.
        </p> : register.invalidPage ? <p className="px-5 py-6 text-sm text-muted-foreground">
          This payment page is unavailable. <Link href={paymentRegisterHref(register.reference)} className="font-medium underline">Start from the first page</Link>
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
                        {payment.propertyName} · Unit {payment.unitCode}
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
                      <p className="mt-1 text-xs text-muted-foreground">{payment.propertyName} · Unit {payment.unitCode} · {payment.publicReference}</p>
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
            description="Record an externally received payment against an open charge."
            action={<Button asChild variant="outline" size="sm"><Link href="/app/payments/record">Record payment</Link></Button>}
          />
        )}
        {!register.invalidPage && (register.after || register.next) ? <nav aria-label="Payment pages" className="flex flex-wrap gap-3 border-t px-5 py-4 sm:px-6">
          {register.after ? <Button asChild size="sm" variant="outline"><Link href={paymentRegisterHref(register.reference)}>First page</Link></Button> : null}
          {register.next ? <Button asChild size="sm" variant="outline"><Link rel="next" href={paymentRegisterHref(register.reference, register.next)}>Next page</Link></Button> : null}
        </nav> : null}
      </WorkspacePanel>

      <section id="settlement-reconciliation" aria-label="Settlement reconciliation" className="grid scroll-mt-24 gap-6 xl:grid-cols-[minmax(0,1.05fr)_minmax(380px,.95fr)]">
        <WorkspacePanel
          title="Provider settlements"
          description="Paid provider batches post only when imported items and gross, fee, and net totals reconcile."
          bodyClassName="p-0"
        >
          {workspace.settlements.length ? (
            <div className="divide-y">
              {workspace.settlements.map((settlement) => (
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
          ) : (
            <EmptyState
              icon={CircleCheckBig}
              title="No settlements imported"
              description="Signed provider payout events will appear here."
              className="py-10"
            />
          )}
        </WorkspacePanel>

        <WorkspacePanel
          title="Exception queue"
          description="Mismatches remain open until an operator records an explicit resolution."
          actions={queueUnavailable ? null : <Badge variant={workspace.exceptions.length ? "warning" : "neutral"}>{workspace.exceptions.length} open</Badge>}
          bodyClassName="p-0"
        >
          {queueUnavailable ? (
            <EmptyState icon={CircleAlert} title="Exception queue unavailable" description="Refresh to review current exceptions." className="py-10" />
          ) : workspace.exceptions.length ? (
            <div className="divide-y">
              {workspace.exceptions.map((exception) => (
                <div key={exception.exceptionId} className="px-5 py-5">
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
                    organizationId={exception.organizationId}
                    status={exception.status}
                    disabled={workspace.mode !== "ready"}
                  />
                </div>
              ))}
            </div>
          ) : (
            <EmptyState
              icon={needsReconciliation ? CircleAlert : CircleCheckBig}
              title="No open exceptions"
              description={needsReconciliation
                ? "Some settlement batches still need reconciliation."
                : workspace.settlements.length > 0 ? "All listed settlement batches are reconciled." : undefined}
              className="py-10"
            />
          )}
        </WorkspacePanel>
      </section>

      {workspace.paymentAllocationConflicts.length > 0 ? (
        <div id="allocation-review" className="scroll-mt-24">
          <WorkspacePanel
            title="Confirmed payments awaiting allocation review"
            description="Review the received payments and their charges. Amounts marked unapplied are recorded in the ledger."
            bodyClassName="p-0"
          >
            <ul className="divide-y">
              {workspace.paymentAllocationConflicts.map((conflict) => (
                <li key={conflict.paymentId} className="flex items-center justify-between gap-4 px-5 py-4 text-sm">
                  <Link className="font-medium text-primary hover:underline" href={`/app/payments/${conflict.paymentId}`}>
                    {conflict.paymentReference}
                  </Link>
                  <span data-financial-value>{money(conflict.amountMinor, conflict.currencyCode)}{conflict.isBookedCash ? " unapplied" : " confirmed at Stripe"}</span>
                </li>
              ))}
            </ul>
          </WorkspacePanel>
        </div>
      ) : null}

      <WorkspacePanel
        title="Resident balances"
        description="Remaining amounts reflect allocations posted to accounts receivable."
        bodyClassName="p-0"
      >
        {workspace.items.length ? (
          <div className="divide-y">
            {workspace.items.map((item) => (
              <div key={item.tenancyId} className="grid gap-3 px-5 py-4 sm:grid-cols-[minmax(0,1.1fr)_minmax(150px,.7fr)_minmax(180px,.8fr)] sm:items-center sm:px-6">
                <div>
                  <p className="font-semibold tracking-[-0.01em]">{item.propertyName}</p>
                  <p className="mt-1 text-xs text-muted-foreground">Unit {item.unitCode}{item.tenancyStatus === "closed" ? " · Former tenancy" : ""}</p>
                </div>
                <p data-financial-value className="font-semibold">{money(item.balanceMinor, item.currencyCode)}</p>
                <div className="sm:text-right">
                  <p className="text-sm">{item.nextDueDate ?? "No upcoming charge"}</p>
                  {item.nextDueAmountMinor != null ? (
                    <p data-financial-value className="mt-1 text-xs text-muted-foreground">{money(item.nextDueAmountMinor, item.currencyCode)} remaining</p>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState title="No resident balances" description="Open receivables will appear here when charges are posted." className="py-10" />
        )}
      </WorkspacePanel>

      {workspace.options.some((option) => option.charges.length) ? (
        <WorkspacePanel
          title="Uncollectible receivables"
          description="Write-offs post bad-debt expense against accounts receivable and can only be corrected by reversal."
          bodyClassName="p-0"
        >
          <div className="divide-y">
            {workspace.options.filter((option) => option.charges.length).map((option) => (
              <div key={option.tenancyId} className="space-y-3 px-5 py-5 sm:px-6">
                <div>
                  <p className="font-semibold">{option.householdName}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{option.propertyName} · Unit {option.unitCode}</p>
                </div>
                <WriteOffChargesForm option={option} disabled={workspace.mode !== "ready"} />
              </div>
            ))}
          </div>
        </WorkspacePanel>
      ) : null}
    </div>
  );
}
