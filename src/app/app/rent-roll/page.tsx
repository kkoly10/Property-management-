import type { Metadata } from "next";
import Link from "next/link";
import { CircleAlert, Download, ShieldCheck } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { agingRows, getRentRoll, type RentRollReport, type RentRollTenancy } from "@/lib/data/rent-roll";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { tenancyStatusLabel } from "@/lib/rent-roll/csv";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Rent roll" };

const money = (amountMinor: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amountMinor / 100);
const day = (date: string | null) => date ? new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`)) : "—";
const CADENCE: Record<string, string> = { monthly: "/mo", weekly: "/wk", biweekly: "/2 wk", quarterly: "/qtr", semiannual: "/6 mo", annual: "/yr" };
const BUCKETS = [
  ["notDueMinor", "Not yet due"], ["days1To30Minor", "1–30 days"], ["days31To60Minor", "31–60 days"],
  ["days61To90Minor", "61–90 days"], ["over90Minor", "Over 90 days"],
] as const;

/** Totals per currency, so a workspace with US and Mexican properties never adds dollars to pesos. */
function byCurrency(tenancies: RentRollTenancy[], pick: (tenancy: RentRollTenancy) => number) {
  const totals = new Map<string, number>();
  for (const tenancy of tenancies) totals.set(tenancy.currencyCode, (totals.get(tenancy.currencyCode) ?? 0) + pick(tenancy));
  return [...totals].map(([currency, value]) => money(value, currency)).join(" · ") || money(0, "USD");
}

function Summary({ report }: { report: RentRollReport }) {
  const occupied = report.units.flatMap((unit) => unit.tenancy ? [unit.tenancy] : []);
  const owing = agingRows(report).map((row) => row.tenancy);
  const stats = [
    ["Units", String(report.units.length)],
    ["Occupied", `${occupied.length} of ${report.units.length}`],
    ["Monthly rent", byCurrency(occupied, (t) => t.rentCadence === "monthly" ? t.rentMinor ?? 0 : 0)],
    ["Owed now", byCurrency(owing, (t) => t.balanceMinor - t.aging.notDueMinor)],
  ];
  return <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
    {stats.map(([label, value]) => <div key={label} className="rounded-xl border bg-card p-4">
      <dt className="text-sm text-muted-foreground">{label}</dt><dd className="mt-1 text-xl font-semibold tracking-tight">{value}</dd>
    </div>)}
  </dl>;
}

function RentRollTable({ report }: { report: RentRollReport }) {
  return <div className="min-w-0 overflow-x-auto"><table className="w-full min-w-[860px] text-sm">
    <thead className="border-b bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground"><tr>
      <th className="p-3">Unit</th><th className="p-3">Resident</th><th className="p-3">Lease</th>
      <th className="p-3 text-right">Rent</th><th className="p-3 text-right">Deposit held</th><th className="p-3 text-right">Balance</th>
    </tr></thead>
    <tbody className="divide-y">{report.units.map((unit) => {
      const t = unit.tenancy;
      return <tr key={unit.unitId} className="align-top">
        <td className="p-3"><p className="font-medium">{unit.unitCode}</p><p className="text-xs text-muted-foreground">{unit.propertyName}{unit.unitStatus !== "active" ? ` · ${unit.unitStatus}` : ""}</p></td>
        <td className="p-3">{t ? <><Link className="font-medium hover:underline" href={`/app/tenancies/${t.tenancyId}`}>{t.householdName}</Link>
          <p className="text-xs text-muted-foreground">{tenancyStatusLabel(t.status)} · moved in {day(t.moveInDate)}</p></> : <Badge variant="neutral">Vacant</Badge>}</td>
        <td className="p-3 text-muted-foreground">{t ? <>{day(t.leaseStartDate)} – {t.monthToMonth ? "month to month" : day(t.leaseEndDate)}</> : "—"}</td>
        <td className="p-3 text-right font-mono">{t?.rentMinor ? `${money(t.rentMinor, t.currencyCode)}${CADENCE[t.rentCadence ?? ""] ?? ""}` : "—"}</td>
        <td className="p-3 text-right font-mono">{t ? money(t.depositHeldMinor, t.currencyCode) : "—"}</td>
        <td className={cn("p-3 text-right font-mono", t && t.balanceMinor - t.aging.notDueMinor > 0 && "font-semibold text-destructive")}>
          {t ? money(t.balanceMinor, t.currencyCode) : "—"}{t?.creditMinor ? <p className="text-xs font-normal text-muted-foreground">credit {money(t.creditMinor, t.currencyCode)}</p> : null}
        </td>
      </tr>;
    })}</tbody>
  </table></div>;
}

function AgingTable({ report }: { report: RentRollReport }) {
  const rows = agingRows(report);
  if (!rows.length) return <p className="p-5 text-sm text-muted-foreground">No resident owes money or holds a credit.</p>;
  return <div className="min-w-0 overflow-x-auto"><table className="w-full min-w-[920px] text-sm">
    <thead className="border-b bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground"><tr>
      <th className="p-3">Resident</th>{BUCKETS.map(([key, label]) => <th key={key} className="p-3 text-right">{label}</th>)}<th className="p-3 text-right">Balance</th>
    </tr></thead>
    <tbody className="divide-y">{rows.map(({ propertyName, unitCode, tenancy: t }) => <tr key={t.tenancyId}>
      <td className="p-3"><Link className="font-medium hover:underline" href={`/app/tenancies/${t.tenancyId}`}>{t.householdName}</Link>
        <p className="text-xs text-muted-foreground">{propertyName} · {unitCode}{t.status === "closed" ? " · moved out" : ""}</p></td>
      {BUCKETS.map(([key]) => <td key={key} className={cn("p-3 text-right font-mono", t.aging[key] === 0 && "text-muted-foreground")}>{money(t.aging[key], t.currencyCode)}</td>)}
      <td className="p-3 text-right font-mono font-semibold">{money(t.balanceMinor, t.currencyCode)}{t.creditMinor ? <p className="text-xs font-normal text-muted-foreground">credit {money(t.creditMinor, t.currencyCode)}</p> : null}</td>
    </tr>)}</tbody>
    <tfoot className="border-t bg-muted/40 font-semibold"><tr>
      <td className="p-3">Total</td>
      {BUCKETS.map(([key]) => <td key={key} className="p-3 text-right font-mono">{byCurrency(rows.map((row) => row.tenancy), (t) => t.aging[key])}</td>)}
      <td className="p-3 text-right font-mono">{byCurrency(rows.map((row) => row.tenancy), (t) => t.balanceMinor)}</td>
    </tr></tfoot>
  </table></div>;
}

export default async function RentRollPage({ searchParams }: { searchParams: Promise<{ view?: string | string[] }> }) {
  const [organizationId, query] = await Promise.all([getActiveOrganizationId(), searchParams]);
  const view = query.view === "aging" ? "aging" : "rent-roll";
  const read = await getRentRoll(organizationId);
  const exportHref = (target: string) => `/api/v1/rent-roll/export?${new URLSearchParams({ view: target, organizationId: organizationId ?? "" })}`;

  return <div className="space-y-6">
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div><p className="text-sm text-muted-foreground">Reports</p><h1 className="mt-1 text-3xl font-semibold tracking-[-0.035em]">Rent roll</h1>
        <p className="mt-2 text-sm text-muted-foreground">Every unit, who lives there, what they pay and what they owe — aged by how late it is in each property&apos;s time zone.</p></div>
      {read.mode === "ready" ? <Button variant="outline" asChild><a href={exportHref(view)}><Download className="h-4 w-4" />Download CSV</a></Button> : null}
    </div>
    {read.mode === "setup" && <Alert variant="info"><ShieldCheck className="h-5 w-5" /><AlertTitle>Report preview</AlertTitle><AlertDescription>This sample stays read-only until Supabase is connected.</AlertDescription></Alert>}
    {read.mode === "denied" && <Alert variant="warning"><AlertTitle>Finance access is required</AlertTitle><AlertDescription>Ask a workspace admin for finance access to see rent and balances.</AlertDescription></Alert>}
    {read.mode === "too_large" && <Alert variant="warning"><AlertTitle>Too many units to show here</AlertTitle><AlertDescription>This workspace has more than 5,000 units. Contact support for this report.</AlertDescription></Alert>}
    {read.mode === "error" && <Alert variant="destructive"><CircleAlert className="h-5 w-5" /><AlertTitle>Report unavailable</AlertTitle><AlertDescription>Refresh and try again. Request {read.requestId}.</AlertDescription></Alert>}
    {read.mode === "ready" || read.mode === "setup" ? <>
      <Summary report={read.report} />
      <nav aria-label="Report" className="flex gap-2">
        {([["rent-roll", "Rent roll"], ["aging", "Aging"]] as const).map(([key, label]) => <Button key={key} size="sm" variant={view === key ? "default" : "outline"} asChild>
          <Link href={key === "aging" ? "/app/rent-roll?view=aging" : "/app/rent-roll"} aria-current={view === key ? "page" : undefined}>{label}</Link>
        </Button>)}
      </nav>
      <Card>
        <CardHeader><CardTitle>{view === "aging" ? "Receivable aging" : "Units"}</CardTitle>
          <CardDescription>{view === "aging"
            ? "Open charges by days past due. Each balance matches the resident's ledger. Former residents who still owe appear at the end."
            : `${read.report.units.length} ${read.report.units.length === 1 ? "unit" : "units"}, vacant units included.`}</CardDescription></CardHeader>
        <CardContent className="p-0">{view === "aging" ? <AgingTable report={read.report} /> : <RentRollTable report={read.report} />}</CardContent>
      </Card>
    </> : null}
  </div>;
}
