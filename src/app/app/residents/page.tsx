import type { Metadata } from "next";
import Link from "next/link";
import { CircleAlert, FileSignature, Mail, Phone, Users } from "lucide-react";
import { QueueFilters } from "@/components/crecy/queue-navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getResidentDirectory, parseResidentDirectoryCursor, residentDirectoryViews } from "@/lib/data/leasing";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { InviteResidentButton } from "./invite-resident-button";
import { EditResidentContact } from "@/components/app/record-edits/edit-resident-contact";
import { unitLabel } from "@/lib/format/home-label";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Residents" };

const path = "/app/residents";

/** A lease date (a calendar day, no time) as "Sep 1, 2026"; formatted in UTC so it never shifts a day. */
function leaseDay(value: string) {
  const day = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(day.getTime()) ? value
    : new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(day);
}

function statusLabel(status: string) {
  const words = status.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function formatMoney(amountMinor: number, currencyCode: string) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currencyCode }).format(amountMinor / 100);
}

export default async function ResidentsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [organizationId, query] = await Promise.all([getActiveOrganizationId(), searchParams]);
  // `?tenancy=` narrows the list to one lease: where "Invite residents" lands right after recording it.
  // The directory read does not page within one tenancy, so a cursor is ignored there.
  const tenancyId = queueRecordId(query.tenancy);
  const view = tenancyId ? "all" : residentDirectoryViews.find((option) => option === query.view) ?? "all";
  const after = tenancyId ? null : parseResidentDirectoryCursor(query.after, view);
  const directory = await getResidentDirectory(organizationId, tenancyId ? { view, after, tenancyId } : { view, after });
  const invalidCursor = Boolean(query.after && !after) || directory.invalidCursor;
  const firstPage = { pathname: path, query: { view } };
  const next = directory.next;
  const filters = [
    { value: "all", label: `All (${directory.summary.all})` },
    { value: "current", label: `Current (${directory.summary.current})` },
    { value: "scheduled", label: `Scheduled (${directory.summary.scheduled})` },
  ];

  return <div className="mx-auto max-w-7xl space-y-6">
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1 className="text-3xl font-semibold tracking-[-0.035em]">Residents</h1>
        <p className="mt-2 text-sm text-muted-foreground">Everyone living in, or about to move into, the properties you manage.</p>
      </div>
      <Button asChild><Link href="/app/leases/record"><FileSignature aria-hidden="true" className="h-4 w-4" />Record a lease</Link></Button>
    </div>
    {directory.mode === "setup" ? <Alert variant="info">
      <CircleAlert aria-hidden="true" className="h-5 w-5" /><AlertTitle>Directory preview</AlertTitle>
      <AlertDescription>This sample shows the resident directory until Supabase is connected.</AlertDescription>
    </Alert> : null}
    {directory.mode === "error" ? <Alert variant="destructive">
      <CircleAlert aria-hidden="true" className="h-5 w-5" /><AlertTitle>We couldn&apos;t load your residents</AlertTitle>
      <AlertDescription>{organizationId ? "Refresh the page to try again." : "Choose a workspace to see its residents."}</AlertDescription>
    </Alert> : <Card>
      <CardHeader className="border-b">
        <CardTitle>Resident directory</CardTitle>
        <CardDescription>{tenancyId
          ? "Showing the residents on one lease. Send each person an invitation so they can use their resident account."
          : "Each row is one person on one lease."}</CardDescription>
        {tenancyId
          ? <Link className="w-fit text-sm font-semibold text-primary hover:underline" href={firstPage}>Show all residents</Link>
          : <QueueFilters path={path} view={view} filters={filters} />}
      </CardHeader>
      <CardContent className="p-0">
        {invalidCursor ? <Alert variant="info" className="m-5">
          <AlertTitle>Resident page unavailable</AlertTitle>
          <AlertDescription><Link className="font-semibold underline" href={firstPage}>Return to the first page</Link> to see the current directory.</AlertDescription>
        </Alert> : directory.residents.length ? <ul aria-label="Resident tenancies" className="divide-y">
          {directory.residents.map((resident) => <li key={`${resident.personId}:${resident.tenancyId}`}
            className="grid gap-4 px-5 py-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-center">
            <div className="flex min-w-0 gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-secondary text-secondary-foreground"><Users aria-hidden="true" className="h-4 w-4" /></span>
              <div className="min-w-0">
                <p className="break-words font-semibold">{resident.name}</p>
                <p className="mt-1 break-words text-sm text-muted-foreground">{resident.householdName}</p>
                <div className="mt-2 flex flex-wrap gap-3 text-xs text-muted-foreground">
                  {resident.email ? <span className="flex min-w-0 items-center gap-1 break-all"><Mail aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />{resident.email}</span> : null}
                  {resident.phoneE164 ? <span className="flex items-center gap-1"><Phone aria-hidden="true" className="h-3.5 w-3.5" />{resident.phoneE164}</span> : null}
                </div>
              </div>
            </div>
            <div>
              <p className="break-words text-sm font-medium">{resident.propertyName}</p>
              <p className="mt-1 break-words text-xs text-muted-foreground">{unitLabel(resident.unitCode)}</p>
            </div>
            <div>
              <p data-financial-value className="font-mono text-sm font-semibold">{formatMoney(resident.rentAmountMinor, resident.currencyCode)}</p>
              <p className="mt-1 text-xs text-muted-foreground">{leaseDay(resident.leaseStart)} – {resident.leaseEnd ? leaseDay(resident.leaseEnd) : "no end date"}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2 lg:justify-end">
              <Badge variant={resident.tenancyStatus === "active" ? "success" : "neutral"}>{statusLabel(resident.tenancyStatus)}</Badge>
              {directory.mode === "ready" ? <Button asChild variant="outline" size="sm">
                <Link href={`/app/tenancies/${resident.tenancyId}/closeout`}
                  aria-label={`Open tenancy for ${resident.name}, unit ${resident.unitCode}`}>Open tenancy</Link>
              </Button> : null}
              <InviteResidentButton personId={resident.personId} organizationId={resident.organizationId} email={resident.email}
                invitationState={resident.invitationState} invitationDelivery={resident.invitationDelivery} disabled={directory.mode !== "ready"} />
              {resident.email ? <EditResidentContact organizationId={resident.organizationId} personId={resident.personId} disabled={directory.mode !== "ready"} /> : null}
            </div>
          </li>)}
        </ul> : <div className="px-6 py-14 text-center">
          <Users aria-hidden="true" className="mx-auto h-8 w-8 text-muted-foreground" />
          <p className="mt-4 font-semibold">No resident tenancies in this view</p>
        </div>}
        {!invalidCursor && (after || next) ? <nav aria-label="Resident pages" className="flex flex-wrap gap-2 border-t px-5 py-4">
          {after ? <Button asChild variant="outline" size="sm"><Link href={firstPage}>First page</Link></Button> : null}
          {next ? <Button asChild variant="outline" size="sm">
            <Link rel="next" href={{ pathname: path, query: { view, after: `${view}.${next.personId}.${next.tenancyId}` } }}>Next page</Link>
          </Button> : null}
        </nav> : null}
      </CardContent>
    </Card>}
  </div>;
}
