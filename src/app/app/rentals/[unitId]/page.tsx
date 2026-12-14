import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { getRentalWorkspace } from "@/lib/data/homeowner-rentals";
import { getRentalUnitActivity, rentalActivityHref } from "@/lib/data/rental-activity";
import { getRentalSetupFirstAction } from "@/lib/organization/setup";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { rentalLeaseSetupPath } from "../existing-renter-path";
import { rentalListingPath } from "../listing-path";
import { OptionalRentalSetup, readOptionalRentalSetup } from "./optional-rental-setup";
export const dynamic = "force-dynamic";

const rentalActions = {
  "en-US": { occupied: "Manage your rental", listing: "Prepare your rental listing", existing: "Do you already have a signed agreement?", future: "Record a future lease" },
  "es-MX": { occupied: "Administra tu renta", listing: "Prepara el anuncio de tu renta", existing: "¿Ya tienes un contrato firmado?", future: "Registra un contrato de renta futuro" },
};

function activityDateFormat(timeZone: string, country: string) {
  const options = { dateStyle: "medium", timeStyle: "short" } as const;
  const locale = country === "CA" ? "en-CA" : country === "MX" ? "es-MX" : "en-US";
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone });
  } catch {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" });
  }
}

export default async function RentalPage({ params, searchParams }: {
  params: Promise<{ unitId: string }>;
  searchParams: Promise<{ lang?: string | string[] }>;
}) {
  const [{ unitId }, query] = await Promise.all([params, searchParams]);
  const locale = authEntryLocale(query.lang);
  const spanish = locale === "es-MX";
  if (!z.uuid().safeParse(unitId).success) notFound();
  const workspace = await getRentalWorkspace(unitId);
  if (workspace.mode === "unavailable") redirect("/app");
  if (workspace.mode === "error") return <p lang={locale} role="alert">{spanish
    ? "No se pudo cargar esta renta. Vuelve a cargar la página para intentarlo de nuevo."
    : "This rental could not be loaded. Refresh to try again."}</p>;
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
    return <div className="mx-auto max-w-4xl space-y-6">
      <Link href={`/app/properties/${property.id}#units`} className="text-sm font-medium text-primary">Back to property units</Link>
      <header className="space-y-2">
        <h1 className="break-words text-3xl font-semibold tracking-tight">Leasing · {unit.unit_code}</h1>
        <p className="break-words text-muted-foreground">{property.address_line1} · {property.locality}</p>
      </header>
      <div className="flex flex-wrap gap-3">
        {workspace.canManageListing ? <Button asChild><Link href={`/app/rentals/${unit.id}/listing`}>Manage listing</Link></Button> : null}
        <Button asChild variant="outline"><Link href={`/app/rentals/${unit.id}/inquiries`}>Verified questions</Link></Button>
        <Button asChild variant="outline"><Link href={`/app/rentals/${unit.id}/tours`}>Tour requests</Link></Button>
        <Button asChild variant="outline"><Link href={`/app/rentals/${unit.id}/applications`}>Verified applications</Link></Button>
      </div>
    </div>;
  }
  const tenancies = workspace.tenancies.filter((tenancy) => tenancy.unit_id === unit.id);
  const occupied = tenancies.some((tenancy) => tenancy.status !== "scheduled");
  const scheduled = tenancies.filter((tenancy) => tenancy.status === "scheduled");
  const details = unit.rental_details ?? {};
  const landlord = workspace.organization?.customerPath === "self_managing";
  const [activity, firstAction, optionalSetup] = workspace.mode === "ready" && workspace.organization ? await Promise.all([
    getRentalUnitActivity(workspace.organization.organizationId, unit.id),
    landlord ? getRentalSetupFirstAction(workspace.organization.organizationId, unit.id) : null,
    landlord && workspace.organization.roleCode === "org_owner" ? readOptionalRentalSetup(workspace.organization.organizationId,
      "accounting_book_id" in property ? workspace.books.find(({ id }) => id === property.accounting_book_id)?.operating_entity_id : undefined,
      tenancies) : null,
  ]) : [null, null, null];
  const findRenter = firstAction === "find_renter";
  const mainAction = occupied ? "occupied" : findRenter ? "listing" : "existing";
  const formatActivityDate = activityDateFormat(property.time_zone, property.country_code);
  return <div className="mx-auto max-w-4xl space-y-8">
    <Link lang={locale} href={spanish ? "/app/rentals?lang=es-MX" : "/app/rentals"} className="text-sm font-medium text-primary">{spanish ? "Volver a mis rentas" : "Back to my rentals"}</Link>
    {preview && <p className="rounded-lg border p-4 text-sm">Sample rental preview. These are fictional details, not a saved rental. Connect your workspace to use this flow.</p>}
    <header className="border-b pb-6"><h1 className="break-words text-3xl font-semibold tracking-tight">{unit.unit_code}</h1>
      <p className="mt-3 break-words text-muted-foreground">{property.address_line1} · {property.locality}</p>
      <p lang={locale} className="mt-2 text-sm text-muted-foreground">{spanish ? "Registro privado de la renta" : "Private rental record"} · {property.time_zone}</p></header>
    <section className="rounded-xl border bg-card p-6"><h2 lang={locale} className="text-xl font-semibold">{rentalActions[locale][mainAction]}</h2>
      <p className="mt-3 leading-7 text-muted-foreground">{occupied ? "Your existing renter relationship is connected to the management tools."
        : findRenter ? "Review the listing and choose when you want to publish it."
          : "Record the agreement and renter through Crecy’s existing tenancy workflow. You will review the opening balance and first rent charge before activation."}</p>
      <div className="mt-5 flex flex-wrap gap-3">{preview ? <><Button disabled>Connect your workspace to continue</Button><Button variant="outline" asChild><Link href={`/app/rentals/${unit.id}/listing`}>Preview shareable listing setup</Link></Button></> : <><Button asChild variant={findRenter ? "outline" : "default"}><Link lang={occupied ? "en" : locale}
        href={occupied ? "/app/residents" : rentalLeaseSetupPath(unit.id, locale)}>{occupied ? "View renters and invitations" : spanish ? "Agrega al inquilino que ya tienes" : "Add my existing renter"}</Link></Button>
        {!occupied ? <Button variant={findRenter ? "default" : "outline"} asChild><Link lang={locale} href={rentalListingPath(unit.id, locale)}>{spanish ? "Prepara un anuncio para compartir" : "Create shareable listing"}</Link></Button> : null}
        <Button variant="outline" asChild><Link lang={locale}
          href={rentalLeaseSetupPath(unit.id, locale, { new: "1" })}>{rentalActions[locale].future}</Link></Button>
        <Button variant="outline" asChild><Link href={`/app/rentals/${unit.id}/applications`}>Verified applications</Link></Button>
        <Button variant="outline" asChild><Link href={`/app/rentals/${unit.id}/tours`}>Tour requests</Link></Button>
        <Button variant="outline" asChild><Link href={`/app/rentals/${unit.id}/inquiries`}>Rental questions</Link></Button>
        <Button variant="outline" asChild><Link href={`/app/properties/${property.id}`}>Property details</Link></Button></>}</div>
      {!occupied && <p className="mt-4 text-sm text-muted-foreground">Not signed yet? Publish an unlisted Crecy page you can share yourself, then optionally add that published listing to Crecy discovery.</p>}
      {scheduled.length > 0 ? <div className="mt-5 border-t pt-4">
        <h3 className="font-medium">Scheduled possession</h3>
        <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
          {scheduled.map((tenancy) => <li key={tenancy.possession_start}>{tenancy.possession_start}{tenancy.possession_end ? ` through ${tenancy.possession_end}` : " onwards"}</li>)}
        </ul>
      </div> : null}
    </section>
    {optionalSetup && <OptionalRentalSetup setup={optionalSetup} unitId={unit.id} locale={locale} />}
    {activity && activity.mode !== "unavailable" && <section aria-labelledby="rental-activity" className="space-y-4 rounded-xl border bg-card p-4 sm:p-6">
      <h2 id="rental-activity" className="text-xl font-semibold">Rental activity</h2>
      {activity.mode === "error" ? <p role="alert" className="text-sm text-muted-foreground">Activity could not be loaded. Refresh to try again.</p>
        : <>
          {activity.nextAction && <div className="flex flex-wrap items-center gap-3 rounded-lg bg-muted/45 p-3">
            <span className="text-sm font-medium">Next up</span>
            <Button asChild variant="outline" size="sm"><Link href={rentalActivityHref(unit.id, activity.nextAction)}>{activity.nextAction.label}</Link></Button>
          </div>}
          {activity.events.length ? <ol className="divide-y border-y">
            {activity.events.map((event) => <li key={event.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 text-sm">
              <div className="min-w-0 space-y-1">
                <Link className="font-medium underline-offset-4 hover:underline focus-visible:underline" href={rentalActivityHref(unit.id, event)}>
                  {event.label}
                </Link>
                {event.reference && <p className="break-words font-mono text-xs text-muted-foreground">{event.reference}</p>}
              </div>
              <time dateTime={event.occurredAt} className="text-xs text-muted-foreground">{formatActivityDate.format(new Date(event.occurredAt))}</time>
            </li>)}
          </ol> : <p className="text-sm text-muted-foreground">Verified questions, tours, applications, and signing updates will appear here.</p>}
        </>}
    </section>}
    <section><h2 className="text-xl font-semibold">What is private or shared</h2><dl className="mt-4 grid gap-4 sm:grid-cols-2">{["entrance", "kitchen", "bathroom", "laundry"].map((key) => <div key={key} className="border-b pb-3"><dt className="capitalize text-muted-foreground">{key}</dt><dd className="mt-1 font-medium">{typeof details[key] === "string" ? String(details[key]).replace("none", "Not provided") : "Not recorded"}</dd></div>)}</dl>
      {["utilitiesNotes", "parkingNotes"].map((key) => typeof details[key] === "string" && details[key] ? <div key={key} className="mt-5"><h3 className="font-medium">{key === "utilitiesNotes" ? "Utilities" : "Parking"}</h3><p className="mt-2 whitespace-pre-wrap break-words text-muted-foreground">{String(details[key])}</p></div> : null)}</section>
  </div>;
}
