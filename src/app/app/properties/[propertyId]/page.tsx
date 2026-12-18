import { getOrganizationContext } from "@/lib/organization/context";
import Link, { type LinkProps } from "next/link";
import { notFound } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  FileSignature,
  MapPin,
} from "lucide-react";
import { LivingCommunityForm } from "@/app/app/properties/[propertyId]/living-community-form";
import { UnitForm } from "@/app/app/properties/unit-form";
import { PropertyRecordEdits } from "@/components/app/record-edits/property-record-edits";
import { EmptyState } from "@/components/crecy/empty-state";
import { MetricStrip, type MetricStripItem } from "@/components/crecy/metric-strip";
import { PageHeader } from "@/components/crecy/page-header";
import { TenancyActions } from "@/components/app/tenancy-actions";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getOperatorLivingCommunityProfile } from "@/lib/data/living-community";
import { getPropertyWorkspace, propertyTenancyViews, type PropertyWorkspaceTenancy, type PropertyWorkspaceUnit } from "@/lib/data/property-workspace";
import { queueCursorId, queueRecordId } from "@/lib/data/queue-cursor";
import { workspaceHomePath } from "@/lib/organization/onboarding-copy";
import { ScheduledReservationStart } from "./scheduled-reservation-start";
import type { Metadata } from "next";
import { unitLabel } from "@/lib/format/home-label";

export const dynamic = "force-dynamic";

const rent = (amountMinor: number, currencyCode: string) => new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: currencyCode,
  maximumFractionDigits: 0,
}).format(amountMinor / 100);

const tenancyLabels = { active: "Started tenancy", scheduled: "Scheduled tenancy", closed: "Closed tenancy",
  notice_given: "Notice given", move_out_in_progress: "Move-out in progress" };
const termLabels = { current: "Includes today", upcoming: "Future term", ended: "Recorded term ended" };

function UnitPossession({ possession, localToday }: { possession: PropertyWorkspaceUnit["possession"]; localToday?: string }) {
  const label = !possession ? "Tenancy records restricted" : {
    confirmed: "Handover confirmed", unconfirmed: "Handover not recorded",
    conflict: "Conflicting possession records", none: "No current tenancy recorded",
  }[possession.state];
  return (
    <div>
      <p className="text-sm font-medium">{possession?.householdName ?? label}</p>
      {possession?.householdName && <p className="text-xs text-muted-foreground">{label}{possession.handedOverOn ? ` · ${possession.handedOverOn}` : ""}</p>}
      {possession?.scheduledStart && <p className="mt-1 text-xs text-muted-foreground">
        {localToday && possession.scheduledStart > localToday ? "Next recorded start" : "Recorded reservation start"} {possession.scheduledStart}
      </p>}
    </div>
  );
}

function handoverLabel(tenancy: PropertyWorkspaceTenancy) {
  if (tenancy.handedOverOn) return `Handover confirmed ${tenancy.handedOverOn}`;
  if (tenancy.handoverState === "no_show") return `No-show recorded ${tenancy.plannedOn ?? ""}`.trim();
  if (tenancy.handoverState === "planned") return `Handover planned ${tenancy.plannedOn ?? ""}`.trim();
  return "Handover not recorded";
}

function SectionPages({ section, first, next }: { section: string; first: LinkProps["href"] | null; next: LinkProps["href"] | null }) {
  if (!first && !next) return null;
  return <nav aria-label={`${section} pages`} className="flex flex-wrap gap-2 px-5 py-4">
    {first && <Button size="sm" variant="outline" asChild><Link href={first}>First page</Link></Button>}
    {next && <Button size="sm" variant="outline" asChild><Link href={next} rel="next">Next page</Link></Button>}
  </nav>;
}

export const metadata: Metadata = { title: "Property" };

export default async function PropertyWorkspacePage({
  params,
  searchParams,
}: {
  params: Promise<{ propertyId: string }>;
  searchParams: Promise<{
    unit_created?: string; unitAfter?: string; tenancyView?: string; tenancyAfter?: string;
    fromSetup?: string | string[]; lang?: string | string[];
  }>;
}) {
  const [{ propertyId }, query] = await Promise.all([params, searchParams]);
  const locale = authEntryLocale(query.lang);
  const view = propertyTenancyViews.find((option) => option === query.tenancyView) ?? "current";
  const unitAfterId = queueRecordId(query.unitAfter);
  const tenancyAfterId = queueCursorId(query.tenancyAfter, view);
  const [context, livingCommunity] = await Promise.all([
    getOrganizationContext(),
    getOperatorLivingCommunityProfile(propertyId),
  ]);
  const result = await getPropertyWorkspace(context.state === "active" ? context.active.organizationId : null,
    propertyId, { unitAfterId, tenancyView: view, tenancyAfterId });

  if (result.mode === "ready" && !result.workspace) notFound();
  if (result.mode === "error") {
    return (
      <Alert variant="destructive">
        <CircleAlert aria-hidden="true" className="h-5 w-5" />
        <AlertTitle>We couldn&apos;t load this property</AlertTitle>
        <AlertDescription>Refresh the page to try again.</AlertDescription>
      </Alert>
    );
  }

  const { property, units, tenancies } = result.workspace;
  const setupHandoff = query.fromSetup === "1" && result.mode === "ready" && property.status !== "archived"
    && context.state === "active" && context.active.organizationId === property.organizationId
    && context.active.customerPath === "property_manager";
  const showLeasing = context.state === "active" && context.active.organizationId === property.organizationId
    && context.active.customerPath === "property_manager" && ["org_owner", "org_admin", "property_manager", "leasing_agent"].includes(context.active.roleCode);
  const unitLeasingLink = (unit: PropertyWorkspaceUnit) => showLeasing && unit.status === "active"
    ? <Link href={`/app/rentals/${unit.id}`} className="mt-1 inline-flex min-h-10 items-center text-sm font-medium text-primary underline-offset-4 hover:underline">Leasing</Link>
    : null;
  const unitCursorInvalid = Boolean(query.unitAfter && !unitAfterId) || units.invalidCursor;
  const tenancyCursorInvalid = Boolean(query.tenancyAfter && !tenancyAfterId) || (tenancies?.invalidCursor ?? false);
  const pageHref = (hash: "units" | "residents", unitAfter: string | null, tenancyView: typeof view, tenancyAfter: string | null) => ({
    pathname: `/app/properties/${property.id}`, hash,
    query: {
      unitAfter: unitAfter ?? undefined, tenancyView, tenancyAfter: tenancyAfter ? `${tenancyView}.${tenancyAfter}` : undefined,
      ...(setupHandoff ? { fromSetup: "1", lang: locale === "es-MX" ? locale : undefined } : {}),
    },
  });
  const listedTenancies = tenancies ? tenancies.counts.current + tenancies.counts.scheduled : null;
  const possession = tenancies?.possessionCounts;

  const metrics: MetricStripItem[] = [
    {
      label: "Units",
      value: property.unitCount,
      detail: "Non-retired units",
    },
    {
      label: "Confirmed handovers",
      value: possession?.confirmed ?? "Restricted",
      detail: possession ? `${possession.unconfirmed} current without handover${possession.conflicts ? ` · ${possession.conflicts} conflicting` : ""}`
        : "Tenancy access required",
    },
    {
      label: "Book currency",
      value: property.currencyCode,
      detail: property.bookName,
      emphasis: "finance",
    },
    {
      label: "Property status",
      value: property.status.replaceAll("_", " "),
      detail: `${property.countryCode}${property.subdivisionCode ? ` · ${property.subdivisionCode}` : ""}`,
      emphasis: property.status === "active" ? "brand" : "default",
    },
  ];

  return (
    <div className="mx-auto max-w-[1480px] space-y-7">
      <PageHeader
        context={
          <Link href="/app/properties" className="inline-flex items-center gap-1.5 hover:text-foreground">
            <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
            Properties
          </Link>
        }
        title={property.name}
        description={
          <span className="inline-flex flex-wrap items-center gap-x-1.5">
            <MapPin aria-hidden="true" className="h-4 w-4" />
            {[property.addressLine1, property.addressLine2, [property.locality, property.subdivisionCode, property.postalCode].filter(Boolean).join(", ")].filter(Boolean).join(", ")}
          </span>
        }
        actions={property.canManageLeases ? (
          <Button asChild>
            <Link href={`/app/leases/record?propertyId=${property.id}`}>
              <FileSignature aria-hidden="true" className="h-4 w-4" />
              Record lease
            </Link>
          </Button>
        ) : undefined}
      />

      {setupHandoff ? (
        <div lang={locale} className="space-y-1 border-b pb-4 text-sm">
          {locale === "es-MX" ? <p className="text-muted-foreground">Los detalles de la propiedad están en inglés.</p> : null}
          <Link href={workspaceHomePath(locale, property.id)} className="inline-flex min-h-11 items-center gap-2 font-semibold text-primary underline underline-offset-4">
            {locale === "es-MX" ? "Continúa al centro de operaciones" : "Continue to command center"}
            <ArrowRight aria-hidden="true" className="h-4 w-4" />
          </Link>
        </div>
      ) : null}

      {result.mode === "setup" ? (
        <Alert variant="info">
          <CircleAlert aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>Property preview</AlertTitle>
          <AlertDescription>This safe sample shows the final workspace until Supabase is connected.</AlertDescription>
        </Alert>
      ) : null}

      {query.unit_created ? (
        <Alert className="border-[#abefc6] bg-[#ecfdf3] text-success">
          <CheckCircle2 aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>Unit added</AlertTitle>
          <AlertDescription>It now appears in the unit list below and counts toward your plan&apos;s units.</AlertDescription>
        </Alert>
      ) : null}

      <MetricStrip items={metrics} />

      <nav aria-label="Property sections" className="grid grid-cols-2 gap-2 text-sm sm:flex sm:gap-5 sm:overflow-x-auto sm:border-b">
        {[
          ["Foundation", "#foundation"],
          ["Resident portal", "#resident-portal"],
          [`Units · ${units.total}`, "#units"],
          [listedTenancies === null ? "Residents & leases" : `Residents & leases · ${listedTenancies}`, "#residents"],
        ].map(([label, href]) => (
          <a
            key={href}
            href={href}
            className="flex min-h-11 items-center justify-center rounded-lg border bg-card px-3 py-2.5 text-center font-medium text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground sm:shrink-0 sm:justify-start sm:rounded-none sm:border-x-0 sm:border-t-0 sm:border-b-2 sm:border-b-transparent sm:bg-transparent sm:px-0 sm:py-3 sm:text-left"
          >
            {label}
          </a>
        ))}
      </nav>

      <div className={property.canManageProperty ? "grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]" : "grid gap-6"}>
        <div className="space-y-6">
          <WorkspacePanel
            title="Property foundation"
            description="The address, books and local rules this property's leases, payments and reports use."
            bodyClassName="p-0"
            className="scroll-mt-28"
          >
            <dl id="foundation" className="grid sm:grid-cols-2">
              {[
                ["Accounting book", property.bookName, property.currencyCode],
                ["Jurisdiction", `${property.countryCode}${property.subdivisionCode ? ` · ${property.subdivisionCode}` : ""}`, property.timeZone],
                ["Property type", property.propertyType.replaceAll("_", " "), "Operational classification"],
                ["Address", [property.addressLine1, property.addressLine2].filter(Boolean).join(", "), [property.locality, property.postalCode].filter(Boolean).join(" · ") || "Address on file"],
              ].map(([term, value, detail], index) => (
                <div
                  key={term}
                  className={`px-5 py-4 sm:px-6 ${
                    index === 1 ? "border-t sm:border-t-0 sm:border-l" :
                    index === 2 ? "border-t" :
                    index === 3 ? "border-t sm:border-l" : ""
                  }`}
                >
                  <dt className="text-xs font-medium text-muted-foreground">{term}</dt>
                  <dd className="mt-1.5 text-sm font-semibold tracking-[-0.01em]">{value}</dd>
                  <dd className="mt-1 text-xs text-muted-foreground">{detail}</dd>
                </div>
              ))}
            </dl>
          </WorkspacePanel>

          <WorkspacePanel
            title="Resident portal"
            description={property.canManageProperty ? "Control the Crecy Living information residents see for this property."
              : "Crecy Living information for this property."}
            className="scroll-mt-28"
          >
            <div id="resident-portal" className="space-y-5">
              {livingCommunity.mode === "unavailable" ? (
                <Alert variant="warning">
                  <CircleAlert aria-hidden="true" className="h-5 w-5" />
                  <AlertTitle>Community publishing setup pending</AlertTitle>
                  <AlertDescription>
                    The operator controls are built, but the Living community migration has not been applied to this Crecy database yet. These controls stay read-only until that runtime contract is present.
                  </AlertDescription>
                </Alert>
              ) : null}
              {livingCommunity.mode === "error" ? (
                <Alert variant="destructive">
                  <CircleAlert aria-hidden="true" className="h-5 w-5" />
                  <AlertTitle>Resident portal settings unavailable</AlertTitle>
                  <AlertDescription>Refresh the page to try again.</AlertDescription>
                </Alert>
              ) : null}
              {livingCommunity.mode === "setup" ? (
                <Alert variant="info">
                  <CircleAlert aria-hidden="true" className="h-5 w-5" />
                  <AlertTitle>Resident portal preview</AlertTitle>
                  <AlertDescription>Connect the Crecy Supabase project to save and publish operator-managed community profiles.</AlertDescription>
                </Alert>
              ) : null}

              <LivingCommunityForm
                propertyId={property.id}
                propertyName={property.name}
                profile={livingCommunity.profile}
                disabled={livingCommunity.mode !== "ready"}
                readOnly={!property.canManageProperty}
              />
            </div>
          </WorkspacePanel>

          <WorkspacePanel
            title="Units"
            description="Each unit, who lives there, and when keys were handed over."
            bodyClassName="p-0"
            className="scroll-mt-28"
          >
            <div id="units">
              {unitCursorInvalid ? <p className="px-5 py-4 text-sm">This unit page is unavailable.</p> : units.items.length ? (
                <div role="region" aria-label="Units" tabIndex={0} className="@container overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40">
                  <div className="divide-y @xl:hidden">
                    {units.items.map((unit) => {
                      const details = [
                        unit.unitType,
                        unit.bedrooms !== null ? String(unit.bedrooms) + " bd" : null,
                        unit.bathrooms !== null ? String(unit.bathrooms) + " ba" : null,
                        unit.squareFeet !== null ? unit.squareFeet.toLocaleString() + " sq ft" : null,
                      ].filter(Boolean).join(" · ") || "Details not added";

                      return (
                        <article key={unit.id} data-mobile-record className="px-5 py-4 sm:px-6">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="font-semibold tracking-[-0.01em]">{unitLabel(unit.unitCode)}</p>
                              <p className="mt-1 text-xs leading-5 text-muted-foreground">{details}</p>
                            </div>
                            <Badge variant={unit.status === "active" ? "success" : "neutral"}>
                              {unit.status.replaceAll("_", " ")}
                            </Badge>
                          </div>
                          <div className="mt-3 rounded-lg bg-[var(--surface-subtle)] px-3 py-2.5">
                            <UnitPossession possession={unit.possession} localToday={tenancies?.localToday} />
                          </div>
                          {unitLeasingLink(unit)}
                        </article>
                      );
                    })}
                  </div>

                  <table className="hidden w-full border-collapse text-left text-sm @xl:table @xl:min-w-[680px]">
                    <thead className="border-b bg-[var(--surface-subtle)]/70 text-xs font-medium text-muted-foreground">
                      <tr>
                        <th scope="col" className="px-5 py-3 sm:px-6">Unit</th>
                        <th scope="col" className="hidden px-4 py-3 @xl:table-cell">Details</th>
                        <th scope="col" className="hidden px-4 py-3 @xl:table-cell">Possession record</th>
                        <th scope="col" className="px-4 py-3">Operational status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {units.items.map((unit) => {
                        const details = [
                          unit.unitType,
                          unit.bedrooms !== null ? `${unit.bedrooms} bd` : null,
                          unit.bathrooms !== null ? `${unit.bathrooms} ba` : null,
                          unit.squareFeet !== null ? `${unit.squareFeet.toLocaleString()} sq ft` : null,
                        ].filter(Boolean).join(" · ") || "Details not added";

                        return (
                          <tr key={unit.id} className="transition-colors hover:bg-[var(--brand-subtle)]">
                            <td className="px-5 py-4 font-semibold sm:px-6">
                              <p>{unitLabel(unit.unitCode)}</p>
                              {unitLeasingLink(unit)}
                              <p className="mt-1 text-xs font-normal text-muted-foreground @xl:hidden">{details}</p>
                            </td>
                            <td className="hidden px-4 py-4 text-muted-foreground @xl:table-cell">{details}</td>
                            <td className="hidden px-4 py-4 @xl:table-cell"><UnitPossession possession={unit.possession} localToday={tenancies?.localToday} /></td>
                            <td className="px-4 py-4">
                              <Badge variant={unit.status === "active" ? "success" : "neutral"}>
                                {unit.status.replaceAll("_", " ")}
                              </Badge>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyState
                  title="No units yet"
                  description="Add the first apartment, room or other space with the Add a unit form."
                />
              )}
              <SectionPages section="Unit"
                first={query.unitAfter ? pageHref("units", null, view, tenancyAfterId) : null}
                next={!unitCursorInvalid && units.nextId ? pageHref("units", units.nextId, view, tenancyAfterId) : null} />
            </div>
          </WorkspacePanel>

          <WorkspacePanel
            title="Residents & leases"
            description="Lease dates, rent and move-in for each household."
            bodyClassName="p-0"
            className="scroll-mt-28"
          >
            <div id="residents">
              {!tenancies ? <p className="px-5 py-4 text-sm text-muted-foreground">Tenancy records require resident and lease access to this property.</p> : <>
                <nav aria-label="Tenancy views" className="flex flex-wrap gap-2 border-b px-5 py-4 sm:px-6">
                  {propertyTenancyViews.map((option) => <Button key={option} asChild size="sm" variant={view === option ? "default" : "outline"}>
                    <Link href={pageHref("residents", unitAfterId, option, null)} aria-current={view === option ? "page" : undefined}>
                      {{ current: "Current", scheduled: "Scheduled", history: "History" }[option]} ({tenancies.counts[option]})
                    </Link>
                  </Button>)}
                </nav>
                {tenancyCursorInvalid ? <p className="px-5 py-4 text-sm">This tenancy page is unavailable.</p> : tenancies.items.length ? (
                  <ul className="divide-y">
                    {tenancies.items.map((tenancy) => <li key={tenancy.id}
                      className="grid gap-3 px-5 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto] sm:items-start sm:px-6">
                      <div className="min-w-0">
                        <p className="break-words font-semibold tracking-[-0.01em]">{tenancy.householdName}</p>
                        <p className="mt-1 text-xs text-muted-foreground">{unitLabel(tenancy.unitCode)}</p>
                        <Badge className="mt-2" variant={tenancy.status === "active" ? "success" : "neutral"}>
                          {tenancy.reservationReleased ? "Reservation released" : tenancyLabels[tenancy.status]}
                        </Badge>
                      </div>
                      <div className="space-y-1 text-sm">
                        <p>Recorded term {tenancy.termStart} to {tenancy.termEnd ?? "open-ended"}</p>
                        {tenancy.status !== "closed" && <p className="text-xs text-muted-foreground">{termLabels[tenancy.termPosition]}</p>}
                        {tenancy.status === "scheduled" && <ScheduledReservationStart startOn={tenancy.possessionStart}
                          endOn={tenancy.possessionEnd} localToday={tenancies.localToday} />}
                        <p>{handoverLabel(tenancy)}</p>
                        {tenancy.status === "closed" && !tenancy.reservationReleased && <p>
                          {tenancy.returnedOn ? `Handback recorded ${tenancy.returnedOn}` : "Handback date unrecorded"}
                        </p>}
                        <p data-financial-value className="text-xs font-medium text-muted-foreground">
                          {rent(tenancy.rentAmountMinor, tenancy.currencyCode)}
                        </p>
                      </div>
                      <TenancyActions tenancyId={tenancy.id} status={tenancy.status} canManage={property.canManageLeases} />
                    </li>)}
                  </ul>
                ) : (
                  <EmptyState title={{ current: "No current tenancies", scheduled: "No scheduled tenancies", history: "No past tenancies" }[view]}
                    description={view === "current" && !listedTenancies && property.canManageLeases
                      ? "Record an existing signed lease to connect a household to a unit." : undefined}
                    action={view === "current" && !listedTenancies && property.canManageLeases ? <Button asChild variant="outline" size="sm">
                      <Link href={`/app/leases/record?propertyId=${property.id}`}>
                        Record lease <ArrowRight aria-hidden="true" className="h-4 w-4" />
                      </Link>
                    </Button> : undefined} />
                )}
                <SectionPages section="Tenancy"
                  first={query.tenancyAfter ? pageHref("residents", unitAfterId, view, null) : null}
                  next={!tenancyCursorInvalid && tenancies.nextId ? pageHref("residents", unitAfterId, view, tenancies.nextId) : null} />
              </>}
            </div>
          </WorkspacePanel>
        </div>

        {property.canManageProperty ? <aside className="h-fit xl:sticky xl:top-28">
          <WorkspacePanel
            title="Add a unit"
            description="Add an apartment, room or other space you rent out at this property."
            bodyClassName="p-5 sm:p-6"
          >
            <UnitForm organizationId={property.organizationId} propertyId={property.id} />
            <PropertyRecordEdits organizationId={property.organizationId} propertyId={property.id} units={units.items} />
          </WorkspacePanel>
        </aside> : null}
      </div>
    </div>
  );
}
