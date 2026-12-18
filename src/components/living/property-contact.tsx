import { Clock, Mail, Phone } from "lucide-react";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { cn } from "@/lib/utils";

/** The leasing contact a property team publishes on its Living community profile. */
export type PropertyContact = {
  displayName: string;
  leasingEmail: string | null;
  leasingPhoneE164: string | null;
  officeHours: string[];
};

const propertyContactCopy = {
  "en-US": {
    title: "Contact your property team",
    call: "Call",
    email: "Email",
    hours: "Office hours",
    none: "Your property team hasn’t added a phone number or email here yet. Use the contact details in your lease, or ask at the leasing office.",
  },
  "es-MX": {
    title: "Contacta al equipo de tu propiedad",
    call: "Llamar",
    email: "Correo",
    hours: "Horario de oficina",
    none: "El equipo de tu propiedad todavía no agregó un teléfono o correo aquí. Usa los datos de contacto de tu contrato o pregunta en la oficina de administración.",
  },
} satisfies Record<AuthEntryLocale, Record<string, string>>;

/**
 * Show an E.164 number the way a resident would dial it: North American numbers as (555) 555-0123,
 * anything else unchanged. The `tel:` link always keeps the exact E.164 value.
 */
export function displayPhone(e164: string) {
  const northAmerican = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return northAmerican ? `(${northAmerican[1]}) ${northAmerican[2]}-${northAmerican[3]}` : e164;
}

export function hasPropertyContact(contact?: PropertyContact | null): contact is PropertyContact {
  return Boolean(contact && (contact.leasingPhoneE164 || contact.leasingEmail || contact.officeHours.length));
}

/**
 * Phone, email and office hours for a resident's property team. When the team has not published any,
 * the card still says where to look instead of leaving the resident with nothing.
 */
export function PropertyContactCard({ contact, locale = "en-US", title, className, id = "property-contact" }: {
  contact?: PropertyContact | null;
  /** Unique per page when more than one card renders. */
  id?: string;
  locale?: AuthEntryLocale;
  title?: string;
  className?: string;
}) {
  const copy = propertyContactCopy[locale];
  const headingId = `${id}-title`;
  return (
    <section lang={locale} aria-labelledby={headingId} className={cn("rounded-xl border bg-card px-5 py-4 sm:px-6", className)}>
      <h2 id={headingId} className="text-base font-semibold tracking-[-0.015em]">{title ?? copy.title}</h2>
      {contact?.displayName ? <p className="mt-1 text-sm text-muted-foreground">{contact.displayName}</p> : null}
      {hasPropertyContact(contact) ? (
        <ul className="mt-3 space-y-2 text-sm">
          {contact.leasingPhoneE164 ? (
            <li className="flex items-center gap-2">
              <Phone aria-hidden="true" className="h-4 w-4 shrink-0 text-primary" />
              <span className="sr-only">{copy.call}: </span>
              <a href={`tel:${contact.leasingPhoneE164}`} className="inline-flex min-h-11 items-center font-semibold text-primary underline-offset-4 hover:underline">
                {displayPhone(contact.leasingPhoneE164)}
              </a>
            </li>
          ) : null}
          {contact.leasingEmail ? (
            <li className="flex items-center gap-2">
              <Mail aria-hidden="true" className="h-4 w-4 shrink-0 text-primary" />
              <span className="sr-only">{copy.email}: </span>
              <a href={`mailto:${contact.leasingEmail}`} className="inline-flex min-h-11 items-center break-all font-semibold text-primary underline-offset-4 hover:underline">
                {contact.leasingEmail}
              </a>
            </li>
          ) : null}
          {contact.officeHours.length ? (
            <li className="flex items-start gap-2">
              <Clock aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <div>
                <p className="font-medium">{copy.hours}</p>
                {contact.officeHours.map((line) => <p key={line} className="text-muted-foreground">{line}</p>)}
              </div>
            </li>
          ) : null}
        </ul>
      ) : (
        <p className="mt-2 text-sm leading-6 text-muted-foreground">{copy.none}</p>
      )}
    </section>
  );
}
