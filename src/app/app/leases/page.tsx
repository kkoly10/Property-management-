import type { Metadata } from "next";
import Link from "next/link";
import { CircleAlert, FileSignature, Plus } from "lucide-react";
import { TenancyActions } from "@/components/app/tenancy-actions";
import { QueueFilters } from "@/components/crecy/queue-navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getResidentDirectory, parseResidentDirectoryCursor, residentDirectoryViews, type ResidentDirectoryRow } from "@/lib/data/leasing";
import { getOrganizationContext } from "@/lib/organization/context";
import { unitLabel } from "@/lib/format/home-label";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Leases" };

const path = "/app/leases";

const statusLabels: Record<ResidentDirectoryRow["tenancyStatus"], string> = {
  active: "Current", scheduled: "Upcoming", notice_given: "Notice given", move_out_in_progress: "Moving out",
};

function formatMoney(amountMinor: number, currencyCode: string) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currencyCode }).format(amountMinor / 100);
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${value}T12:00:00.000Z`));
}

type TenancyRow = ResidentDirectoryRow & { residentNames: string[] };

/**
 * The directory lists one row per resident in a tenancy; a lease list wants one row per tenancy.
 * Rows of the same tenancy arrive together within a page, and a household split across a page
 * boundary simply appears on both pages, which is honest about what each page contains.
 */
function byTenancy(rows: ResidentDirectoryRow[]): TenancyRow[] {
  const grouped = new Map<string, TenancyRow>();
  for (const row of rows) {
    const existing = grouped.get(row.tenancyId);
    if (existing) existing.residentNames.push(row.name);
    else grouped.set(row.tenancyId, { ...row, residentNames: [row.name] });
  }
  return [...grouped.values()];
}

/**
 * Current and upcoming tenancies, with the steps each one can take next. This route used to
 * redirect straight to "record an existing lease", so the Leases section had no list at all.
 */
export default async function LeasesPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [context, query] = await Promise.all([getOrganizationContext(), searchParams]);
  const organizationId = context.state === "active" ? context.active.organizationId : null;
  const selfManaging = context.active?.customerPath === "self_managing";
  const view = residentDirectoryViews.find((option) => option === query.view) ?? "all";
  const after = parseResidentDirectoryCursor(query.after, view);
  const directory = await getResidentDirectory(organizationId, { view, after });
  const invalidCursor = Boolean(query.after && !after) || directory.invalidCursor;
  const tenancies = byTenancy(directory.residents);
  const firstPage = { pathname: path, query: { view } };
  const next = directory.next;
  const filters = [
    { value: "all", label: "All" },
    { value: "current", label: "Current" },
    { value: "scheduled", label: "Upcoming" },
  ];
  const noun = selfManaging ? "agreements" : "leases";

  return <div className="mx-auto max-w-7xl space-y-6">
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1 className="text-3xl font-semibold tracking-[-0.035em]">{selfManaging ? "Agreements" : "Leases"}</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {selfManaging ? "Your renters' current and upcoming agreements." : "Current and upcoming leases across the properties you manage."}
        </p>
      </div>
      <Button asChild>
        {selfManaging
          ? <Link href="/app/rentals"><Plus aria-hidden="true" className="h-4 w-4" />Set up an agreement</Link>
          : <Link href="/app/leases/record"><FileSignature aria-hidden="true" className="h-4 w-4" />Record a lease</Link>}
      </Button>
    </div>
    {directory.mode === "setup" ? <Alert variant="info">
      <CircleAlert aria-hidden="true" className="h-5 w-5" /><AlertTitle>Sample leases</AlertTitle>
      <AlertDescription>This is example data. Your own {noun} appear here once your workspace is connected.</AlertDescription>
    </Alert> : null}
    {directory.mode === "error" ? <Alert variant="destructive">
      <CircleAlert aria-hidden="true" className="h-5 w-5" /><AlertTitle>We couldn&apos;t load your {noun}</AlertTitle>
      <AlertDescription>{organizationId ? "Refresh the page to try again." : `Choose a workspace to see its ${noun}.`}</AlertDescription>
    </Alert> : <Card>
      <CardHeader className="border-b">
        <CardTitle className="capitalize">{noun}</CardTitle>
        <CardDescription>Each row is one home and the people living there.</CardDescription>
        <QueueFilters path={path} view={view} filters={filters} />
      </CardHeader>
      <CardContent className="p-0">
        {invalidCursor ? <Alert variant="info" className="m-5">
          <AlertTitle>This page of results is no longer available</AlertTitle>
          <AlertDescription><Link className="font-semibold underline" href={firstPage}>Go back to the first page</Link>.</AlertDescription>
        </Alert> : tenancies.length ? <ul aria-label="Leases" className="divide-y">
          {tenancies.map((tenancy) => <li key={tenancy.tenancyId}
            className="grid gap-4 px-5 py-5 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-center">
            <div className="min-w-0">
              <p className="break-words font-semibold">{tenancy.householdName}</p>
              <p className="mt-1 break-words text-sm text-muted-foreground">{tenancy.residentNames.join(", ")}</p>
              <Badge className="mt-2" variant={tenancy.tenancyStatus === "active" ? "success" : "neutral"}>{statusLabels[tenancy.tenancyStatus]}</Badge>
            </div>
            <div>
              <p className="break-words text-sm font-medium">{tenancy.propertyName}</p>
              <p className="mt-1 break-words text-xs text-muted-foreground">{unitLabel(tenancy.unitCode)}</p>
            </div>
            <div>
              <p data-financial-value className="font-mono text-sm font-semibold">{formatMoney(tenancy.rentAmountMinor, tenancy.currencyCode)}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {formatDate(tenancy.leaseStart)} – {tenancy.leaseEnd ? formatDate(tenancy.leaseEnd) : "no end date"}
              </p>
            </div>
            {directory.mode === "ready" ? <TenancyActions tenancyId={tenancy.tenancyId} status={tenancy.tenancyStatus} /> : <span />}
          </li>)}
        </ul> : <div className="px-6 py-14 text-center">
          <FileSignature aria-hidden="true" className="mx-auto h-8 w-8 text-muted-foreground" />
          <p className="mt-4 font-semibold">No {noun} to show here yet</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {selfManaging ? "Set up an agreement from one of your rentals." : "Record a signed lease to add it here."}
          </p>
        </div>}
        {!invalidCursor && (after || next) ? <nav aria-label="Lease pages" className="flex flex-wrap gap-2 border-t px-5 py-4">
          {after ? <Button asChild variant="outline" size="sm"><Link href={firstPage}>First page</Link></Button> : null}
          {next ? <Button asChild variant="outline" size="sm">
            <Link rel="next" href={{ pathname: path, query: { view, after: `${view}.${next.personId}.${next.tenancyId}` } }}>Next page</Link>
          </Button> : null}
        </nav> : null}
      </CardContent>
    </Card>}
  </div>;
}
