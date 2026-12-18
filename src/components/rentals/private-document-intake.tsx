import { Badge } from "@/components/ui/badge";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { RentalEvidenceIntakeStatus } from "@/lib/rental-evidence/http";

const copy = {
  "en-US": {
    heading: "Application intake",
    privateUploads: "Private uploads",
    unavailable: "Status unavailable",
    contactOnly: "Contact only",
    explanations: {
      private_uploads: "With the saved listing settings, new applicants can upload private documents after email verification and sign-in. Applicants need an authenticator app on their phone for that sign-in.",
      no_policy: "New applications collect contact and move-in details. Private uploads require an approved policy for this property.",
      needs_requirements: "New applications collect contact and move-in details. Save application requirements to use the property’s approved document policy.",
      outside_policy: "New applications collect contact and move-in details. The saved document requirements fall outside the approved policy.",
      intake_paused: "This property has an approved policy. New applications collect contact and move-in details while private upload intake is paused.",
      unavailable: "Crecy could not confirm the current intake mode. Refresh to try again.",
    },
  },
  "es-MX": {
    heading: "Recepción de solicitudes",
    privateUploads: "Carga privada de documentos",
    unavailable: "Estado no disponible",
    contactOnly: "Solo datos de contacto y mudanza",
    explanations: {
      private_uploads: "Con la configuración guardada, los nuevos solicitantes pueden subir documentos privados después de verificar su correo e iniciar sesión. Para iniciar sesión, necesitan una app de autenticación en su teléfono.",
      no_policy: "Para recibir documentos privados se necesita una política aprobada para esta propiedad.",
      needs_requirements: "Guarda los requisitos de la solicitud para usar la política de documentos aprobada para esta propiedad.",
      outside_policy: "Los requisitos de documentos guardados quedan fuera de la política aprobada.",
      intake_paused: "Esta propiedad tiene una política aprobada. La carga privada de documentos está en pausa.",
      unavailable: "Crecy no pudo confirmar cómo se reciben las solicitudes. Vuelve a cargar la página para intentarlo de nuevo.",
    },
  },
} satisfies Record<AuthEntryLocale, {
  heading: string; privateUploads: string; unavailable: string; contactOnly: string;
  explanations: Record<RentalEvidenceIntakeStatus, string>;
}>;

export function PrivateDocumentIntake({ status, locale = "en-US" }: { status: RentalEvidenceIntakeStatus; locale?: AuthEntryLocale }) {
  const text = copy[locale];
  const label = status === "private_uploads" ? text.privateUploads : status === "unavailable" ? text.unavailable : text.contactOnly;
  return (
    <section lang={locale} aria-label={text.heading} className="space-y-2 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">{text.heading}</h2>
        <Badge variant={status === "private_uploads" ? "success" : "neutral"}>{label}</Badge>
      </div>
      <p className="text-sm text-muted-foreground">{text.explanations[status]}</p>
    </section>
  );
}
