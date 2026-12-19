import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { z } from "zod";
import { MetricStrip, type MetricStripItem } from "@/components/crecy/metric-strip";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { tenancyChargeTypeLabels, tenancyLedgerSchema, tenancyPaymentRulesSchema, type TenancyLedgerCharge } from "@/lib/validation/tenancy-charges";
import { formatDay, formatMinor } from "@/lib/tenancies/charge-money";
import {
  AddChargeForm, AddRecurringChargeForm, EndRecurringChargeButton, LateFeeRuleForm, MoveInProrationForm, PaymentRulesForm, RentChangeForm,
  VoidChargeControl,
} from "./tenancy-money-actions";
import type { Metadata } from "next";
import { homeLabel } from "@/lib/format/home-label";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Tenancy" };

const STATUS_LABELS: Record<string, string> = {
  scheduled: "Starts soon", active: "Active", notice_given: "Notice given", move_out_in_progress: "Moving out", closed: "Former tenancy",
};
const CHARGE_STATUS: Record<TenancyLedgerCharge["status"], { label: string; variant: "neutral" | "success" | "warning" | "info" }> = {
  open: { label: "Open", variant: "warning" }, partially_paid: { label: "Part paid", variant: "info" }, paid: { label: "Paid", variant: "success" },
  voided: { label: "Voided", variant: "neutral" }, written_off: { label: "Written off", variant: "neutral" },
};

export default async function TenancyPage({ params }: { params: Promise<{ tenancyId: string }> }) {
  const tenancyId = z.uuid().safeParse((await params).tenancyId);
  if (!tenancyId.success) notFound();
  const context = await getOrganizationContext();
  if (context.state !== "active") {
    return <section className="max-w-2xl space-y-4">
      <h1 className="text-3xl font-semibold tracking-tight">Tenancy</h1>
      <p className="text-muted-foreground">Open the workspace for this tenancy to see its charges and rent.</p>
      <Button asChild variant="outline"><Link href="/app/properties">View properties</Link></Button>
    </section>;
  }

  const supabase = await createClient();
  const [{ data, error }, rulesResult] = await Promise.all([
    supabase.rpc("get_operator_tenancy_ledger", {
      p_organization_id: context.active.organizationId, p_tenancy_id: tenancyId.data, p_limit: 200,
    }),
    supabase.rpc("get_tenancy_payment_rules", { p_tenancy_id: tenancyId.data }),
  ]);
  // Missing until the rules migration is applied; the panel simply stays hidden then.
  const rules = rulesResult.error ? null : tenancyPaymentRulesSchema.safeParse(rulesResult.data).data ?? null;
  if (!error && data === null) notFound();
  const parsed = tenancyLedgerSchema.safeParse(data);
  if (error || !parsed.success || parsed.data.tenancyId !== tenancyId.data) {
    return <section className="max-w-2xl space-y-4">
      <h1 className="text-3xl font-semibold tracking-tight">Tenancy</h1>
      <p role="alert" className="text-muted-foreground">This tenancy is temporarily unavailable. Refresh and try again.</p>
      <Button asChild variant="outline"><Link href="/app/payments#resident-balances">Resident balances</Link></Button>
    </section>;
  }
  const ledger = parsed.data;
  const money = (minor: number) => formatMinor(minor, ledger.currencyCode);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: ledger.propertyTimeZone }).format(new Date());
  const canChangeRent = ledger.canManage && ledger.monthToMonth && ledger.rent !== null && ledger.tenancyStatus === "active"
    && ledger.rent.changeDates.length > 0;

  const metrics: MetricStripItem[] = [
    { label: "Balance", value: money(ledger.balanceMinor), detail: ledger.balanceMinor > 0 ? "Owed by the household" : ledger.balanceMinor < 0 ? "In the household's favor" : "Nothing owed",
      emphasis: ledger.balanceMinor > 0 ? "warning" : "finance" },
    { label: "Rent", value: ledger.rent ? money(ledger.rent.amountMinor) : "None scheduled",
      detail: ledger.monthToMonth ? "Month-to-month" : ledger.leaseEndDate ? `Lease ends ${formatDay(ledger.leaseEndDate)}` : undefined, emphasis: "brand" },
    { label: "Next rent", value: ledger.rent?.nextRunOn ? formatDay(ledger.rent.nextRunOn) : "Not scheduled",
      detail: ledger.pendingRent ? `${money(ledger.pendingRent.amountMinor)} from ${formatDay(ledger.pendingRent.effectiveOn)}` : undefined },
  ];

  return <div className="mx-auto max-w-[1480px] space-y-6">
    <Link href="/app/payments#resident-balances" className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
      <ArrowLeft aria-hidden="true" className="h-4 w-4" />
      Resident balances
    </Link>
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">{ledger.householdName}</h1>
        <p className="mt-1 text-muted-foreground">{homeLabel(ledger.propertyName, ledger.unitCode)}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={ledger.tenancyStatus === "active" ? "success" : "neutral"}>{STATUS_LABELS[ledger.tenancyStatus]}</Badge>
        {ledger.tenancyStatus !== "closed" ? <Button asChild size="sm" variant="outline"><Link href={`/app/tenancies/${ledger.tenancyId}/renewal`}>Renewal</Link></Button> : null}
        <Button asChild size="sm" variant="outline"><Link href={`/app/tenancies/${ledger.tenancyId}/move-in`}>Move-in</Link></Button>
        <Button asChild size="sm" variant="outline"><Link href={`/app/tenancies/${ledger.tenancyId}/inspections`}>Inspections</Link></Button>
        <Button asChild size="sm" variant="outline"><Link href={`/app/tenancies/${ledger.tenancyId}/closeout`}>Move-out and deposit</Link></Button>
      </div>
    </header>
    <MetricStrip items={metrics} />

    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
      <WorkspacePanel title="Charges" description={`Newest first${ledger.chargeCount > ledger.charges.length ? `, the latest ${ledger.charges.length} of ${ledger.chargeCount}` : ""}. Paid and part-paid charges change only through their payment.`} bodyClassName="p-0">
        {ledger.charges.length === 0 ? <p className="px-5 py-6 text-sm text-muted-foreground">No charges yet.</p> : <ul className="divide-y">
          {ledger.charges.map((charge) => {
            const status = CHARGE_STATUS[charge.status];
            const type = tenancyChargeTypeLabels[charge.chargeType as keyof typeof tenancyChargeTypeLabels] ?? "Charge";
            return <li key={charge.chargeId} className="grid gap-2 px-5 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:px-6">
              <div className="min-w-0">
                <p className={`font-medium ${charge.status === "voided" ? "text-muted-foreground line-through" : ""}`}>{charge.description}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {type}{charge.recurring ? (charge.chargeType === "rent" ? " · Scheduled rent" : " · Monthly") : ""} · Due {formatDay(charge.dueDate)}
                  {charge.paidMinor > 0 ? ` · ${money(charge.paidMinor)} paid` : ""}
                </p>
              </div>
              <div className="flex items-start gap-3 sm:justify-end sm:text-right">
                <div>
                  <p data-financial-value className="font-semibold">{money(charge.amountMinor)}</p>
                  {charge.remainingMinor > 0 && charge.remainingMinor !== charge.amountMinor
                    ? <p data-financial-value className="text-xs text-muted-foreground">{money(charge.remainingMinor)} left</p> : null}
                </div>
                <Badge variant={status.variant}>{status.label}</Badge>
              </div>
              {charge.canVoid ? <div className="sm:col-span-2 sm:text-right">
                <VoidChargeControl organizationId={ledger.organizationId} chargeId={charge.chargeId} description={charge.description}
                  amountMinor={charge.amountMinor} currencyCode={ledger.currencyCode} />
              </div> : null}
            </li>;
          })}
        </ul>}
      </WorkspacePanel>

      <aside aria-label="Tenancy money actions" className="space-y-6 xl:sticky xl:top-28 xl:self-start">
        {ledger.moveInGap ? <WorkspacePanel bodyClassName="px-5 py-4 sm:px-6" title="Bill the first partial month"
          description={`The household moved in ${formatDay(ledger.moveInGap.from)}, but scheduled rent starts ${formatDay(nextDay(ledger.moveInGap.through))}.`}>
          <MoveInProrationForm organizationId={ledger.organizationId} tenancyId={ledger.tenancyId} currencyCode={ledger.currencyCode}
            from={ledger.moveInGap.from} through={ledger.moveInGap.through} monthlyRentMinor={ledger.moveInGap.monthlyRentMinor} disabled={false} />
        </WorkspacePanel> : null}
        {ledger.canManage ? <WorkspacePanel bodyClassName="px-5 py-4 sm:px-6" title="Add a charge" description="Late fees, utilities, damages, or prorated rent. The resident sees it in their portal and can pay it.">
          <AddChargeForm organizationId={ledger.organizationId} tenancyId={ledger.tenancyId} currencyCode={ledger.currencyCode} today={today}
            monthlyRentMinor={ledger.rent && ledger.rent.cadence === "monthly" ? ledger.rent.amountMinor : null}
            disabled={false} />
        </WorkspacePanel> : null}
        {ledger.canManage || ledger.recurringCharges.length > 0 ? <WorkspacePanel bodyClassName="px-5 py-4 sm:px-6" title="Monthly charges"
          description={ledger.recurringCharges.length ? "Billed with the rent schedule, each on its own day." : "Parking, a pet fee or a utility share billed every month."}>
          {ledger.recurringCharges.length ? <ul className="mb-4 divide-y rounded-lg border">
            {ledger.recurringCharges.map((item) => <li key={item.scheduleId} className="flex items-center justify-between gap-3 px-3 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{item.description}</p>
                <p className="text-xs text-muted-foreground">
                  {formatMinor(item.amountMinor, ledger.currencyCode)} a month{item.nextRunOn ? ` · next ${formatDay(item.nextRunOn)}` : ""}
                  {item.endsOn ? ` · until ${formatDay(item.endsOn)}` : ""}
                </p>
              </div>
              {ledger.canManage ? <EndRecurringChargeButton organizationId={ledger.organizationId} scheduleId={item.scheduleId} description={item.description} /> : null}
            </li>)}
          </ul> : null}
          {ledger.canManage && (ledger.tenancyStatus === "active" || ledger.tenancyStatus === "scheduled")
            ? <AddRecurringChargeForm organizationId={ledger.organizationId} tenancyId={ledger.tenancyId} currencyCode={ledger.currencyCode}
              defaultFirstDue={ledger.rent?.nextRunOn && ledger.rent.nextRunOn >= today ? ledger.rent.nextRunOn : today} disabled={false} />
            : null}
        </WorkspacePanel> : null}
        {ledger.canManage && ledger.tenancyStatus !== "closed" ? <WorkspacePanel bodyClassName="px-5 py-4 sm:px-6" title="Late fee"
          description={ledger.lateFee ? `${ledger.lateFee.kind === "flat" ? formatMinor(ledger.lateFee.amountMinor ?? 0, ledger.currencyCode) : `${(ledger.lateFee.percentBps ?? 0) / 100}% of the rent`} after ${ledger.lateFee.graceDays} grace day${ledger.lateFee.graceDays === 1 ? "" : "s"}, for rent due from ${formatDay(ledger.lateFee.effectiveOn)}.` : "Off. Late rent is only reminded, never charged a fee."}>
          <LateFeeRuleForm organizationId={ledger.organizationId} tenancyId={ledger.tenancyId} currencyCode={ledger.currencyCode} disabled={false}
            current={ledger.lateFee ? { kind: ledger.lateFee.kind, amountMinor: ledger.lateFee.amountMinor, percentBps: ledger.lateFee.percentBps, graceDays: ledger.lateFee.graceDays } : null} />
        </WorkspacePanel> : null}
        {canChangeRent && ledger.rent ? <WorkspacePanel bodyClassName="px-5 py-4 sm:px-6" title="Change the rent"
          description={ledger.pendingRent ? `A change to ${money(ledger.pendingRent.amountMinor)} from ${formatDay(ledger.pendingRent.effectiveOn)} is planned. A new change replaces it.` : "For a month-to-month tenancy, from an upcoming rent date."}>
          <RentChangeForm organizationId={ledger.organizationId} tenancyId={ledger.tenancyId} currencyCode={ledger.currencyCode}
            currentMinor={ledger.rent.amountMinor} changeDates={ledger.rent.changeDates} disabled={false} />
        </WorkspacePanel> : ledger.canManage && ledger.rent && !ledger.monthToMonth && ledger.tenancyStatus !== "closed" ? <WorkspacePanel bodyClassName="px-5 py-4 sm:px-6" title="Change the rent">
          <p className="text-sm text-muted-foreground">This lease has a fixed term, so its rent changes at renewal.</p>
          <Button asChild size="sm" variant="outline" className="mt-3"><Link href={`/app/tenancies/${ledger.tenancyId}/renewal`}>Open the renewal</Link></Button>
        </WorkspacePanel> : null}
        {rules && ledger.canManage && rules.canManage ? <WorkspacePanel bodyClassName="px-5 py-4 sm:px-6" title="Payment rules"
          description={!rules.onlinePaymentsAllowed || !rules.partialPaymentsAllowed
            ? `Limited: ${[!rules.onlinePaymentsAllowed ? "no online payments" : null, !rules.partialPaymentsAllowed ? "full amount only" : null].filter(Boolean).join(", ")}.`
            : "Every payment method and amount is accepted."}>
          <PaymentRulesForm organizationId={ledger.organizationId} tenancyId={ledger.tenancyId}
            onlinePaymentsAllowed={rules.onlinePaymentsAllowed} partialPaymentsAllowed={rules.partialPaymentsAllowed} disabled={false} />
        </WorkspacePanel> : null}
      </aside>
    </div>
  </div>;
}

function nextDay(isoDate: string) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}
