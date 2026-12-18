import Link from "next/link";
import { ArrowLeft, BadgeCheck, CircleAlert, FileSignature } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { participantAgreementPath } from "@/lib/auth/participant-agreement-path";
import { getAgreementCertificate, type AgreementSurface } from "@/lib/data/rental-agreements";
import { PrintCertificateButton } from "./print-certificate-button";

export const AGREEMENT_CERTIFICATE_COPY = {
  "en-US": {
    eyebrow: "Certificate of completion", subtitle: "Electronic signature record for a rental agreement",
    complete: "All parties signed", back: "Back to the agreement", print: "Print / Save as PDF",
    agreement: "Agreement", sent: "Sent for signing", completed: "Completed",
    pdf: "Agreement PDF fingerprint (SHA-256)", statement: "Statement each signer agreed to",
    record: "Signature record fingerprint (SHA-256)", signatures: "Signatures",
    capacity: { landlord: "Landlord", lessee: "Renter" }, signedAt: "Signed at", consent: "E-sign disclosure version",
    ip: "IP address", device: "Device", notRecorded: "Not recorded for this signature",
    verify: "To check a copy: the SHA-256 of the agreement PDF must equal the PDF fingerprint above, and the SHA-256 of the downloaded signature record must equal the record fingerprint. Times are in UTC.",
    setup: "A sample certificate until the workspace is connected.",
    states: {
      signedOut: "Sign in to view this certificate.", noWorkspace: "Select an active workspace to view this certificate.",
      missing: "This agreement is unavailable to your account.", unsigned: "The certificate is available once every party has signed.",
      error: "The certificate could not be verified. Refresh and try again.",
    },
    unavailable: "Certificate unavailable",
  },
  "es-MX": {
    eyebrow: "Certificado de finalización", subtitle: "Registro de firma electrónica de un contrato de arrendamiento",
    complete: "Firmado por todas las partes", back: "Volver al contrato", print: "Imprimir / Guardar como PDF",
    agreement: "Contrato", sent: "Enviado para firma", completed: "Completado",
    pdf: "Huella del PDF del contrato (SHA-256)", statement: "Declaración que aceptó cada firmante (texto registrado)",
    record: "Huella del registro de firmas (SHA-256)", signatures: "Firmas",
    capacity: { landlord: "Arrendador", lessee: "Arrendatario" }, signedAt: "Firmado el", consent: "Versión del aviso de firma electrónica",
    ip: "Dirección IP", device: "Dispositivo", notRecorded: "No se registró para esta firma",
    verify: "Para comprobar una copia: el SHA-256 del PDF del contrato debe coincidir con la huella del PDF indicada arriba, y el SHA-256 del registro de firmas descargado debe coincidir con la huella del registro. Las horas están en UTC.",
    setup: "Un certificado de ejemplo hasta que el espacio de trabajo esté conectado.",
    states: {
      signedOut: "Inicia sesión para ver este certificado.", noWorkspace: "Selecciona un espacio de trabajo activo para ver este certificado.",
      missing: "Este contrato no está disponible para tu cuenta.", unsigned: "El certificado estará disponible cuando todas las partes hayan firmado.",
      error: "No se pudo verificar el certificado. Actualiza la página e inténtalo de nuevo.",
    },
    unavailable: "Certificado no disponible",
  },
} as const;

export function formatUtc(iso: string, locale: AuthEntryLocale) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toLocaleString(locale, { timeZone: "UTC", year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })} UTC`;
}

function Row({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return <div className="grid grid-cols-1 gap-1 py-3 sm:grid-cols-[220px_1fr] sm:gap-4">
    <dt className="text-sm text-muted-foreground">{label}</dt>
    <dd className={mono ? "break-all font-mono text-xs" : "text-sm"}>{children}</dd>
  </div>;
}

export async function AgreementCertificateView({ surface, agreementId, locale = "en-US" }: {
  surface: AgreementSurface; agreementId: string; locale?: AuthEntryLocale;
}) {
  const copy = AGREEMENT_CERTIFICATE_COPY[locale];
  const back = surface === "participant" ? participantAgreementPath(locale, agreementId) : `/app/agreements/${agreementId}`;
  const read = await getAgreementCertificate(surface, agreementId);
  return <div lang={locale} className="mx-auto max-w-3xl space-y-5">
    <div className="flex items-center justify-between gap-3 print:hidden">
      <Button asChild variant="ghost" size="sm"><Link href={back}><ArrowLeft className="h-4 w-4" />{copy.back}</Link></Button>
      {read.mode === "ready" || read.mode === "setup" ? <PrintCertificateButton label={copy.print} /> : null}
    </div>
    {read.mode === "ready" || read.mode === "setup" ? (() => {
      const c = read.certificate;
      return <Card><CardContent className="space-y-6 p-6 sm:p-8">
        {read.mode === "setup" ? <Alert variant="info"><CircleAlert className="h-5 w-5" /><AlertDescription>{copy.setup}</AlertDescription></Alert> : null}
        <div className="flex items-start justify-between gap-4 border-b pb-5">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-primary"><FileSignature className="h-5 w-5" />{copy.eyebrow}</p>
            <h1 className="mt-2 break-words text-2xl font-semibold tracking-[-0.02em]">{c.title}</h1>
            <p className="mt-1 text-sm text-muted-foreground">{c.propertyLabel} · {c.unitLabel}</p>
            <p className="text-sm text-muted-foreground">{copy.subtitle}</p>
          </div>
          <Badge variant="success" className="gap-1 whitespace-nowrap"><BadgeCheck className="h-3.5 w-3.5" />{copy.complete}</Badge>
        </div>
        <dl className="divide-y">
          <Row label={copy.agreement} mono>{c.agreementId}</Row>
          <Row label={copy.sent}>{formatUtc(c.issuedAt, locale)}</Row>
          <Row label={copy.completed}>{formatUtc(c.executedAt, locale)}</Row>
          <Row label={copy.pdf} mono>{c.sourceSha256}</Row>
          <Row label={copy.statement}>“{c.intent}”</Row>
        </dl>
        <section aria-labelledby="certificate-signatures" className="space-y-3">
          <h2 id="certificate-signatures" className="text-sm font-semibold">{copy.signatures}</h2>
          {c.signatures.map((signature) => <div key={signature.participantId} className="rounded-lg border p-4 break-inside-avoid">
            <p className="font-medium">{signature.name} <span className="text-sm font-normal text-muted-foreground">· {copy.capacity[signature.capacity]}</span></p>
            <dl className="mt-2 divide-y">
              <Row label={copy.signedAt}>{formatUtc(signature.signedAt, locale)}</Row>
              <Row label={copy.consent}>{signature.consentVersion}</Row>
              <Row label={copy.ip}>{signature.ipAddress ?? copy.notRecorded}</Row>
              <Row label={copy.device}>{signature.userAgent ?? copy.notRecorded}</Row>
            </dl>
          </div>)}
        </section>
        <dl className="divide-y border-t"><Row label={copy.record} mono>{c.evidenceSha256}</Row></dl>
        <p className="rounded-lg border border-dashed p-4 text-xs leading-5 text-muted-foreground">{copy.verify}</p>
      </CardContent></Card>;
    })() : <Alert variant="destructive"><CircleAlert className="h-5 w-5" /><AlertTitle>{copy.unavailable}</AlertTitle>
      <AlertDescription>{copy.states[read.mode]}</AlertDescription></Alert>}
  </div>;
}
