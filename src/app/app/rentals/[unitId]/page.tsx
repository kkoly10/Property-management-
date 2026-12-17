import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { getRentalWorkspace } from "@/lib/data/homeowner-rentals";
import { getRentalUnitActivity } from "@/lib/data/rental-activity";
import { getRentalSetupFirstAction } from "@/lib/organization/setup";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { rentalDetailsPath, rentalLeaseSetupPath } from "../existing-renter-path";
import { rentalListingPath } from "../listing-path";
import { OptionalRentalSetup, readOptionalRentalSetup } from "./optional-rental-setup";
import { rentalFacilities, rentalWorkspaceCopy } from "./rental-workspace-copy";
import { RentalActivityPanel } from "./rental-activity-panel";

export const dynamic = "force-dynamic";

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
  const isHistory = query.activityAfter !== undefined || query.activityEvent !== undefined;
  if (workspace.organization?.customerPath === "property_manager") {
    const activity = await getRentalUnitActivity(workspace.organization.organizationId, unit.id, query);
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
      <RentalActivityPanel activity={activity} unitId={unit.id} property={property} locale={locale} isHistory={isHistory} />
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
    <RentalActivityPanel activity={activity} unitId={unit.id} property={property} locale={locale} isHistory={isHistory} />
    <section><h2 className="text-xl font-semibold">{copy.facilities}</h2><dl className="mt-4 grid gap-4 sm:grid-cols-2">{rentalFacilities.map((key) => {
      const access = details[key];
      const label = access === "private" || access === "shared" || access === "none" ? copy.access[access] : typeof access === "string" ? access : copy.notRecorded;
      return <div key={key} className="border-b pb-3"><dt className="capitalize text-muted-foreground">{copy.areas[key]}</dt><dd className="mt-1 font-medium">{label}</dd></div>;
    })}</dl>
      {["utilitiesNotes", "parkingNotes"].map((key) => typeof details[key] === "string" && details[key] ? <div key={key} className="mt-5"><h3 className="font-medium">{key === "utilitiesNotes" ? copy.utilities : copy.parking}</h3><p className="mt-2 whitespace-pre-wrap break-words text-muted-foreground">{String(details[key])}</p></div> : null)}</section>
  </div>;
}
