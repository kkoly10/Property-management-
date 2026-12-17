import Link from "next/link";
import { ArrowRight, Plus, House } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { RentalWorkspace } from "@/lib/data/homeowner-rentals";

const copy = {
  "en-US": {
    title: "Your rentals, in one place",
    lead: "Start with your space. Add the renter and agreement you already have, then manage the rental here.",
    agreements: "Rental agreements",
    add: "Add a rental",
    unavailable: "Your rentals could not be loaded. Refresh before creating anything else.",
    anySpace: "A basement, a room, or a whole home",
    describe: "Describe what is private or shared and who operates the rental. Crecy keeps the property and rental account organized behind the scenes.",
    privateSetup: "This is private setup. It does not publish a listing, send invitations, or collect rent.",
    preview: "Preview only. Connect a self-managing workspace to save a real rental.",
    occupied: "Currently occupied",
    scheduled: "Future tenancy scheduled",
    ready: "Ready for renter setup",
    ownRenter: "You do not need a Crecy listing to manage a renter you found elsewhere.",
  },
  "es-MX": {
    title: "Todas tus rentas en un solo lugar",
    lead: "Empieza por el espacio que quieres rentar. Si ya tienes inquilino y contrato, agrégalos para administrar la renta aquí.",
    agreements: "Contratos de arrendamiento",
    add: "Agrega una renta",
    unavailable: "No se pudieron cargar tus rentas. Vuelve a cargar la página antes de crear otra.",
    anySpace: "Un sótano, una habitación o una vivienda completa",
    describe: "Indica qué espacios son privados o compartidos y quién administra la renta. Crecy organiza el registro de la propiedad y de la renta.",
    privateSetup: "La configuración guarda un registro privado. Tú decides cuándo publicar un anuncio, invitar a alguien o cobrar la renta.",
    preview: "Vista previa. Conecta un espacio de trabajo para administrar tus propias rentas y guardar una renta real.",
    occupied: "Ocupada actualmente",
    scheduled: "Ocupación futura programada",
    ready: "Lista para agregar un inquilino",
    ownRenter: "Puedes administrar a un inquilino que encontraste por tu cuenta sin publicar un anuncio en Crecy.",
  },
};

export function RentalOverview({ workspace, locale = "en-US" }: { workspace: RentalWorkspace; locale?: AuthEntryLocale }) {
  const language = locale === "es-MX" ? "?lang=es-MX" : "";
  const content = copy[locale];
  const properties = new Map(workspace.properties.map((property) => [property.id, property]));
  const occupied = new Set(workspace.tenancies.filter((tenancy) => tenancy.status !== "scheduled").map((tenancy) => tenancy.unit_id));
  const scheduled = new Set(workspace.tenancies.filter((tenancy) => tenancy.status === "scheduled").map((tenancy) => tenancy.unit_id));
  return <div lang={locale} className="mx-auto max-w-5xl space-y-8">
    <header className="flex flex-wrap items-start justify-between gap-5 border-b pb-6">
      <div><h1 className="text-3xl font-semibold tracking-tight">{content.title}</h1>
        <p className="mt-3 max-w-xl text-muted-foreground">{content.lead}</p></div>
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline"><Link href="/app/agreements">{content.agreements}</Link></Button>
        <Button asChild><Link lang={locale} href={`/app/rentals/new${language}`}>
          <Plus aria-hidden="true" className="h-4 w-4" />{content.add}
        </Link></Button>
      </div>
    </header>
    {workspace.mode === "error" ? <p role="alert" className="rounded-lg border border-destructive/40 p-5">{content.unavailable}</p>
      : workspace.units.length === 0 ? <section className="grid gap-6 rounded-xl border bg-card p-6 sm:grid-cols-[auto_1fr] sm:p-8">
        <House aria-hidden="true" className="h-10 w-10 text-primary" />
        <div><h2 className="text-xl font-semibold">{content.anySpace}</h2>
          <p className="mt-3 max-w-xl leading-7 text-muted-foreground">{content.describe}</p>
          <p className="mt-3 text-sm text-muted-foreground">{content.privateSetup}</p>
          {workspace.mode === "setup" && <p className="mt-3 text-sm">{content.preview}</p>}
        </div></section>
      : <div className="divide-y rounded-xl border bg-card">{workspace.units.map((unit) => {
        const property = properties.get(unit.property_id);
        return <Link key={unit.id} href={`/app/rentals/${unit.id}${language}`} className="flex items-center justify-between gap-5 p-5 transition-colors hover:bg-muted/40 focus-visible:outline focus-visible:outline-ring">
          <div className="min-w-0"><h2 className="break-words text-lg font-semibold">{unit.unit_code}</h2>
            <p className="mt-1 break-words text-sm text-muted-foreground">{property?.address_line1}{property?.locality ? ` · ${property.locality}` : ""}</p>
            <p className="mt-2 text-sm">{occupied.has(unit.id) ? content.occupied : scheduled.has(unit.id) ? content.scheduled : content.ready}</p></div>
          <ArrowRight aria-hidden="true" className="h-5 w-5 shrink-0" />
        </Link>;
      })}</div>}
    <p className="text-sm text-muted-foreground">{content.ownRenter}</p>
  </div>;
}
