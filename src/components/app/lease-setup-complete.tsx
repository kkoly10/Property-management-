"use client";
import Link from "next/link";
import { InviteResidentButton } from "@/app/app/residents/invite-resident-button";
import { Button } from "@/components/ui/button";
import type { LeaseActivationResult } from "@/lib/homeowner/lease-state";
import type { ResidentDirectoryRow } from "@/lib/data/leasing";
import { moveInCopy, physicalHandoverPath } from "@/lib/tenancies/move-in-locale";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { rentalDetailsPath, rentalLeaseSetupPath } from "@/app/app/rentals/existing-renter-path";

const receiptCopy = {
  "en-US": {
    scheduled: "Your signed rental is scheduled", closed: "Past rental setup", active: "Your signed rental is set up",
    scheduledDetail: "The agreement and rent schedule are saved. Record the actual key handover separately when it takes place.",
    recordedDetail: "The agreement, renter records and rent schedule are saved together. No online payment was taken.",
    firstCharge: "First rent charge managed in Crecy", opening: "Opening position recorded at setup",
    credit: " credit", owed: " owed", zero: " — nothing owed", back: "Return to my rental", another: "Record another tenancy", originalPdf: "Download original signed lease PDF",
    invite: "Invite your renters",
    inviteDetail: "Send each renter an invitation so they can see the agreement, pay rent and ask for repairs in Crecy Living. Sending an invitation never changes the agreement or its charges.",
    noEmail: "No email recorded",
  },
  "es-MX": {
    scheduled: "Tu renta con contrato firmado está programada", closed: "Configuración de una renta anterior", active: "Tu renta con contrato firmado está configurada",
    scheduledDetail: "Se guardaron el contrato y el calendario de cobros. Registra la entrega de llaves cuando ocurra.",
    recordedDetail: "Se guardaron el contrato, los registros de inquilinos y el calendario de cobros. No se hizo ningún pago en línea.",
    firstCharge: "Primer cargo de renta que se llevará en Crecy", opening: "Saldo inicial registrado",
    credit: " a favor", owed: " pendiente", zero: " — sin saldo pendiente", back: "Volver a mi renta", another: "Registra otra renta con contrato firmado",
    originalPdf: "Descarga el PDF original del contrato firmado",
    invite: "Invita a tus inquilinos",
    inviteDetail: "Envía una invitación a cada inquilino para que vea el contrato, pague la renta y pida reparaciones en Crecy Living. Enviar una invitación nunca cambia el contrato ni sus cargos.",
    noEmail: "Sin correo registrado",
  },
};

export function LeaseSetupComplete({ result, possessionStatus = result.possessionStatus, organizationId, unitId, residents = [], applicationBound = false, locale = "en-US", signedPdfHref }: {
  result: LeaseActivationResult; organizationId: string; unitId: string; residents?: ResidentDirectoryRow[];
  possessionStatus?: LeaseActivationResult["possessionStatus"] | null;
  applicationBound?: boolean;
  locale?: AuthEntryLocale;
  signedPdfHref?: string;
}) {
  const copy = receiptCopy[locale];
  const status = possessionStatus === "scheduled" ? "scheduled" : possessionStatus === "closed" ? "closed" : "active";
  const opening = new Intl.NumberFormat(locale, { style: "currency", currency: result.currency, currencyDisplay: locale === "es-MX" ? "code" : "symbol" }).format(result.openingBalanceMinor / 100);
  const balance = result.openingBalanceMinor < 0 ? copy.credit : result.openingBalanceMinor > 0 ? copy.owed : copy.zero;
  // Inviting comes first: until the renters accept, they cannot see the agreement or pay through Crecy.
  return <div className="space-y-7">
    <header lang={locale}><h1 className="text-3xl font-semibold tracking-tight">{copy[status]}</h1>
      <p className="mt-3 leading-7 text-muted-foreground">{status === "scheduled" ? copy.scheduledDetail : copy.recordedDetail}</p></header>
    {possessionStatus !== "closed" ? <section lang={locale} className="space-y-4"><h2 className="text-xl font-semibold">{copy.invite}</h2>
      <p className="text-sm leading-6 text-muted-foreground">{copy.inviteDetail}</p>
      {result.people.map(person => { const resident = residents.find(row => row.personId === person.personId);
        return <div key={person.personId} className="flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-card p-4">
          <div className="min-w-0"><p className="break-words font-medium">{person.name}</p><p className="break-all text-sm text-muted-foreground">{person.email || copy.noEmail}</p></div>
          <InviteResidentButton personId={person.personId} organizationId={organizationId} email={person.email}
            invitationState={resident?.invitationState ?? "not_invited"} invitationDelivery={resident?.invitationDelivery ?? null} disabled={false} />
        </div>; })}
    </section> : null}
    <dl lang={locale} className="grid gap-5 rounded-xl border bg-card p-5 sm:grid-cols-2">
      <div><dt className="text-sm text-muted-foreground">{copy.firstCharge}</dt><dd className="mt-2 font-semibold">{result.firstChargeDueDate}</dd></div>
      <div><dt className="text-sm text-muted-foreground">{copy.opening}</dt><dd className="mt-2 font-semibold">{opening}{balance}</dd></div>
    </dl>
    {signedPdfHref && !applicationBound && <Button variant="outline" asChild>
      <a lang={locale} href={signedPdfHref}>{copy.originalPdf}</a>
    </Button>}
    <div lang="en" className="flex flex-wrap gap-3"><Button asChild><Link lang={applicationBound ? "en" : locale} href={applicationBound ? `/app/rentals/${unitId}/applications` : rentalDetailsPath(unitId, locale)}>{applicationBound ? "Return to applications" : copy.back}</Link></Button>
      {!applicationBound && status !== "closed" && <Button variant="outline" asChild>
        <Link lang={locale} href={physicalHandoverPath(result.tenancyId, locale)}>{moveInCopy[locale].open}</Link>
      </Button>}
      {applicationBound ? null : <Button variant="outline" asChild><Link lang={locale}
        href={rentalLeaseSetupPath(unitId, locale, { new: "1" })}>{copy.another}</Link></Button>}
      <Button variant="outline" asChild><Link href="/app/payments">Manage payments</Link></Button>
      <Button variant="outline" asChild><Link href="/app/maintenance">Maintenance</Link></Button>
      <Button variant="outline" asChild><Link href="/app/messages">Messages</Link></Button></div>
  </div>;
}
