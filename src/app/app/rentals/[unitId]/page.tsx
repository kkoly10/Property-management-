import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { getRentalWorkspace } from "@/lib/data/homeowner-rentals";
import { getRentalUnitActivity, rentalActivityHref } from "@/lib/data/rental-activity";
import { getRentalSetupFirstAction } from "@/lib/organization/setup";
import { authEntryLocale, type AuthEntryLocale } from "@/lib/auth/entry-locale";
import { rentalDetailsPath, rentalLeaseSetupPath } from "../existing-renter-path";
import { rentalListingPath } from "../listing-path";
import { OptionalRentalSetup, readOptionalRentalSetup } from "./optional-rental-setup";
import { rentalFacilities, rentalWorkspaceCopy, spanishRentalActivityLabel } from "./rental-workspace-copy";
export const dynamic = "force-dynamic";

function activityDateFormat(timeZone: string, country: string, presentationLocale: AuthEntryLocale) {
  const options = { dateStyle: "medium", timeStyle: "short" } as const;
  const locale = presentationLocale === "es-MX" || country === "MX" ? "es-MX" : country === "CA" ? "en-CA" : "en-US";
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone });
  } catch {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" });
  }
}

function activityLabel(label: string, locale: AuthEntryLocale) {
  if (locale === "en-US") return label;
  return spanishRentalActivityLabel(label) ?? <span lang="en-US">{label}</span>;
}

function activityHref(unitId: string, locale: AuthEntryLocale, query: Record<string, string> = {}) {
  const search = new URLSearchParams(query);
  if (locale === "es-MX") search.set("lang", locale);
  return `/app/rentals/${unitId}${search.size ? `?${search}` : ""}#rental-activity`;
}

export default async function RentalPage({ params, searchParams }: {
  params: Promise<{ unitId: string }>;
  searchParams: Promise<{ lang?: string | string[]; activityAfter?: string | string[]; activityEvent?: string | string[] }>;
}) {
  const [{ unitId }, query] = await Promise.all([params, searchParams]);
  const locale = authEntryLocale(query.lang);
  const copy = rentalWorkspaceCopy[locale];
  if (!z.uuid().safeParse(unitId).success) notFound();
  const workspace = await getRentalWorkspace(unitId);
  if (workspace.mode === "unavailable") redirect("/app");
  if (workspace.mode === "error") return <p lang={locale} role="alert">{copy.unavailable}</p>;
  // Only the unconnected setup harness gets this explicit sample. A configured database never
  // falls back to sample data for missing or inaccessible rows.
  const preview = workspace.mode === "setup" && unitId === "80000000-0000-4000-8000-000000000008";
  const unit = preview ? { id: unitId, property_id: "preview-property", unit_code: "Sample basement apartment",
    rental_details: { entrance: "private", kitchen: "shared", bathroom: "private", laundry: "shared",
      utilitiesNotes: "Example: water included; electricity shared by agreement.", parkingNotes: "Example: one driveway space." } as Record<string, unknown> }
    : workspace.units.find((item) => item.id === unitId);
  const property = preview ? { id: "preview-property", address_line1: "123 Example Street", locality: "Example City", time_zone: "America/New_York", country_code: "US" }
    : workspace.properties.find((item) => item.id === unit?.property_id);
  if (!unit || !property) notFound();
  if (workspace.organization?.customerPath === "property_manager") {
    return <div lang={locale} className="mx-auto max-w-4xl space-y-6">
      <Link href={`/app/properties/${property.id}#units`} className="text-sm font-medium text-primary">{copy.professional.propertyUnits}</Link>
      <header className="space-y-2">
        <h1 className="break-words text-3xl font-semibold tracking-tight">{copy.professional.title} · {unit.unit_code}</h1>
        <p className="break-words text-muted-foreground">{property.address_line1} · {property.locality}</p>
      </header>
      <div className="flex flex-wrap gap-3">
        {workspace.canManageListing ? <Button asChild><Link href={rentalListingPath(unit.id, locale)}>{copy.professional.listing}</Link></Button> : null}
        <Button asChild variant="outline"><Link href={`/app/rentals/${unit.id}/inquiries`}>{copy.professional.questions}</Link></Button>
        <Button asChild variant="outline"><Link href={`/app/rentals/${unit.id}/tours`}>{copy.tours}</Link></Button>
        <Button asChild variant="outline"><Link href={`/app/rentals/${unit.id}/applications`}>{copy.applications}</Link></Button>
      </div>
    </div>;
  }
  const tenancies = workspace.tenancies.filter((tenancy) => tenancy.unit_id === unit.id);
  const occupied = tenancies.some((tenancy) => tenancy.status !== "scheduled");
  const scheduled = tenancies.filter((tenancy) => tenancy.status === "scheduled");
  const details = unit.rental_details ?? {};
  const landlord = workspace.organization?.customerPath === "self_managing";
  const [activity, firstAction, optionalSetup] = workspace.mode === "ready" && workspace.organization ? await Promise.all([
    getRentalUnitActivity(workspace.organization.organizationId, unit.id, query),
    landlord ? getRentalSetupFirstAction(workspace.organization.organizationId, unit.id) : null,
    landlord && workspace.organization.roleCode === "org_owner" ? readOptionalRentalSetup(workspace.organization.organizationId,
      "accounting_book_id" in property ? workspace.books.find(({ id }) => id === property.accounting_book_id)?.operating_entity_id : undefined,
      tenancies) : null,
  ]) : [null, null, null];
  const savedAction = firstAction?.mode === "ready" ? firstAction.action : null;
  const mainAction = occupied ? "occupied"
    : firstAction?.mode === "unavailable" ? "unavailable"
    : savedAction === "later" ? "deferred"
    : savedAction === "find_renter" ? "listing" : "existing";
  const formatActivityDate = activityDateFormat(property.time_zone, property.country_code, locale);
  const isHistory = query.activityAfter !== undefined || query.activityEvent !== undefined;
  const activityList = activity?.mode === "ready" ? activity : null;
  const activityItems = activity?.mode === "event" ? [activity.event] : activityList?.events ?? [];
  const activityIssue = activity?.mode === "invalidCursor" ? copy.activityPageUnavailable
    : activity?.mode === "missingEvent" ? copy.activityEntryUnavailable
    : activity?.mode === "historyUnavailable" ? copy.activityHistoryUnavailable
    : activity?.mode === "error" ? copy.activityUnavailable : null;
  return <div lang={locale} className="mx-auto max-w-4xl space-y-8">
    <Link lang={locale} href={locale === "es-MX" ? "/app/rentals?lang=es-MX" : "/app/rentals"} className="text-sm font-medium text-primary">{copy.back}</Link>
    {preview && <p className="rounded-lg border p-4 text-sm">{copy.preview}</p>}
    <header className="border-b pb-6"><h1 className="break-words text-3xl font-semibold tracking-tight">{unit.unit_code}</h1>
      <p className="mt-3 break-words text-muted-foreground">{property.address_line1} · {property.locality}</p>
      <p lang={locale} className="mt-2 text-sm text-muted-foreground">{copy.privateRecord} · {property.time_zone}</p></header>
    <section className="rounded-xl border bg-card p-6"><h2 lang={locale} className="text-xl font-semibold">{copy.title[mainAction]}</h2>
      {mainAction === "unavailable" ? <p role="alert" className="mt-3 leading-7 text-muted-foreground">
        {copy.description.unavailable}{" "}
        <a href={rentalDetailsPath(unit.id, locale)} className="font-semibold underline underline-offset-4">{copy.reloadNextStep}</a>
      </p> : <p className="mt-3 leading-7 text-muted-foreground">{copy.description[mainAction]}</p>}
      <div className="mt-5 flex flex-wrap gap-3">{preview ? <><Button disabled>{copy.connect}</Button><Button variant="outline" asChild><Link href={rentalListingPath(unit.id, locale)}>{copy.previewListing}</Link></Button></> : <><Button asChild variant={mainAction === "existing" || mainAction === "occupied" ? "default" : "outline"}><Link lang={locale}
        href={occupied ? "/app/residents" : rentalLeaseSetupPath(unit.id, locale)}>{occupied ? copy.renters : copy.existingRenter}</Link></Button>
        {!occupied ? <Button variant={mainAction === "listing" ? "default" : "outline"} asChild><Link lang={locale} href={rentalListingPath(unit.id, locale)}>{copy.shareableListing}</Link></Button> : null}
        <Button variant="outline" asChild><Link lang={locale}
          href={rentalLeaseSetupPath(unit.id, locale, { new: "1" })}>{copy.futureLease}</Link></Button>
        <Button variant="outline" asChild><Link href={`/app/rentals/${unit.id}/applications`}>{copy.applications}</Link></Button>
        <Button variant="outline" asChild><Link href={`/app/rentals/${unit.id}/tours`}>{copy.tours}</Link></Button>
        <Button variant="outline" asChild><Link href={`/app/rentals/${unit.id}/inquiries`}>{copy.questions}</Link></Button>
        <Button variant="outline" asChild><Link href={`/app/properties/${property.id}`}>{copy.propertyDetails}</Link></Button></>}</div>
      {(mainAction === "existing" || mainAction === "listing") && <p className="mt-4 text-sm text-muted-foreground">{copy.unsigned}</p>}
      {scheduled.length > 0 ? <div className="mt-5 border-t pt-4">
        <h3 className="font-medium">{copy.scheduledPossession}</h3>
        <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
          {scheduled.map((tenancy) => <li key={tenancy.possession_start}>{tenancy.possession_start}{tenancy.possession_end ? ` ${copy.possessionThrough} ${tenancy.possession_end}` : ` ${copy.possessionOnwards}`}</li>)}
        </ul>
      </div> : null}
    </section>
    {optionalSetup && <OptionalRentalSetup setup={optionalSetup} unitId={unit.id} locale={locale} />}
    {activity && activity.mode !== "unavailable" && <section id="rental-activity" aria-labelledby="rental-activity-heading" className="space-y-4 rounded-xl border bg-card p-4 sm:p-6">
      <h2 id="rental-activity-heading" className="text-xl font-semibold">{copy.activity}</h2>
      {activityIssue ? <p role="alert" className="text-sm text-muted-foreground">{activityIssue}</p> : <>
        {activityList?.total != null ? <p className="text-sm text-muted-foreground">{copy.activityCount(activityList.total)}</p> : null}
        {activityList?.nextAction && <div className="flex flex-wrap items-center gap-3 rounded-lg bg-muted/45 p-3">
          <span className="text-sm font-medium">{copy.nextUp}</span>
          <Button asChild variant="outline" size="sm"><Link href={rentalActivityHref(unit.id, activityList.nextAction)}>{activityLabel(activityList.nextAction.label, locale)}</Link></Button>
        </div>}
        {activityItems.length ? <ol className="divide-y border-y">
          {activityItems.map((event, index) => <li key={event.eventKey ?? index} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 text-sm">
            <div className="min-w-0 space-y-1">
              <Link className="font-medium underline-offset-4 hover:underline focus-visible:underline" href={rentalActivityHref(unit.id, event)}>
                {activityLabel(event.label, locale)}
              </Link>
              {event.reference && <p className="break-words font-mono text-xs text-muted-foreground">{event.reference}</p>}
              {activityList && event.eventKey ? <Link className="inline-flex min-h-11 items-center text-xs underline-offset-4 hover:underline focus-visible:underline"
                href={activityHref(unit.id, locale, { activityEvent: event.eventKey })}>
                {copy.viewActivityEntry}<span className="sr-only">, {activityLabel(event.label, locale)}</span>
              </Link> : null}
            </div>
            <time dateTime={event.occurredAt} className="text-xs text-muted-foreground">{formatActivityDate.format(new Date(event.occurredAt))}</time>
          </li>)}
        </ol> : <p className="text-sm text-muted-foreground">{isHistory ? copy.noOlderActivity : copy.noActivity}</p>}
      </>}
      {isHistory || activityList?.nextKey ? <div className="flex flex-wrap gap-2">
        {activityList?.nextKey ? <Button asChild variant="outline"><Link href={activityHref(unit.id, locale,
          { activityAfter: activityList.nextKey })}>{copy.olderActivity}</Link></Button> : null}
        {isHistory ? <Button asChild variant="outline"><Link href={activityHref(unit.id, locale)}>{copy.newestActivity}</Link></Button> : null}
      </div> : null}
    </section>}
    <section><h2 className="text-xl font-semibold">{copy.facilities}</h2><dl className="mt-4 grid gap-4 sm:grid-cols-2">{rentalFacilities.map((key) => {
      const access = details[key];
      const label = access === "private" || access === "shared" || access === "none" ? copy.access[access] : typeof access === "string" ? access : copy.notRecorded;
      return <div key={key} className="border-b pb-3"><dt className="capitalize text-muted-foreground">{copy.areas[key]}</dt><dd className="mt-1 font-medium">{label}</dd></div>;
    })}</dl>
      {["utilitiesNotes", "parkingNotes"].map((key) => typeof details[key] === "string" && details[key] ? <div key={key} className="mt-5"><h3 className="font-medium">{key === "utilitiesNotes" ? copy.utilities : copy.parking}</h3><p className="mt-2 whitespace-pre-wrap break-words text-muted-foreground">{String(details[key])}</p></div> : null)}</section>
  </div>;
}
