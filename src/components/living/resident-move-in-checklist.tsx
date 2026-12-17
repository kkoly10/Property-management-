import Link from "next/link";
import { CalendarDays } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { ResidentMoveIn } from "@/lib/data/resident-move-in";
import { portalHref } from "@/lib/portal-href";

const copyByLocale = {
  "en-US": {
    title: "Move-in checklist",
    unit: "Unit",
    starts: "Tenancy starts",
    handover: "Handover recorded",
    previous: "Previous appointment",
    appointment: "Move-in appointment",
    waiting: "Waiting for a date",
    reschedule: "A new appointment is needed. Contact your property team to reschedule.",
    followUp: "Keep your signed lease and any condition notes. Share any remaining access or condition issues with your property team.",
    tasks: [
      "Review your signed lease and any move-in instructions.",
      "Confirm the meeting time and where to collect keys with your property team.",
      "Check the unit’s condition at handover and share any concerns with your property team.",
    ],
    message: "Message your property team",
  },
  "es-MX": {
    title: "Lista para la mudanza",
    unit: "Unidad",
    starts: "Inicio del arrendamiento",
    handover: "Entrega registrada",
    previous: "Cita anterior",
    appointment: "Cita de mudanza",
    waiting: "Fecha por confirmar",
    reschedule: "Necesitas una nueva cita. Contacta al equipo de la propiedad para reprogramarla.",
    followUp: "Conserva el contrato firmado y las notas sobre el estado de la unidad. Informa al equipo de la propiedad si quedan problemas de acceso o del estado de la unidad.",
    tasks: [
      "Revisa tu contrato firmado y las instrucciones de mudanza.",
      "Confirma con el equipo de la propiedad la hora de la cita y dónde recoger las llaves.",
      "Revisa el estado de la unidad al recibirla e informa al equipo de la propiedad si detectas algún problema.",
    ],
    message: "Envía un mensaje al equipo de la propiedad",
  },
};

const dateOptions = {
  weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC",
} satisfies Intl.DateTimeFormatOptions;
const dateFormats = {
  "en-US": new Intl.DateTimeFormat("en-US", dateOptions),
  "es-MX": new Intl.DateTimeFormat("es-MX", dateOptions),
};

function DateLabel({ value, locale }: { value: string; locale: AuthEntryLocale }) {
  return <time dateTime={value}>{dateFormats[locale].format(new Date(`${value}T12:00:00Z`))}</time>;
}

export function ResidentMoveInChecklist({ moveIn, canMessage = false, locale = "en-US" }: {
  moveIn: ResidentMoveIn;
  canMessage?: boolean;
  locale?: AuthEntryLocale;
}) {
  const copy = copyByLocale[locale];
  const titleId = `move-in-checklist-${moveIn.tenancyId}`;
  const handedOver = moveIn.state === "handed_over";
  const missed = moveIn.state === "no_show";
  return (
    <section lang={locale} aria-labelledby={titleId} className="space-y-4 rounded-xl border bg-card p-5 sm:p-6">
      <div className="flex items-start gap-3">
        <CalendarDays aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
        <div className="min-w-0 space-y-1">
          <h2 id={titleId} className="text-base font-semibold">{copy.title}</h2>
          <p className="break-words text-sm text-muted-foreground">{moveIn.propertyName} · {copy.unit} {moveIn.unitCode}</p>
        </div>
      </div>
      <dl className="grid gap-3 rounded-lg bg-[var(--brand-subtle)] p-3 text-sm sm:grid-cols-2">
        <div><dt className="text-muted-foreground">{copy.starts}</dt><dd className="font-medium"><DateLabel value={moveIn.startOn} locale={locale} /></dd></div>
        <div>
          <dt className="text-muted-foreground">{handedOver ? copy.handover : missed ? copy.previous : copy.appointment}</dt>
          <dd className="font-medium">
            {handedOver && moveIn.handedOverOn ? <DateLabel value={moveIn.handedOverOn} locale={locale} />
              : moveIn.appointmentOn ? <DateLabel value={moveIn.appointmentOn} locale={locale} /> : copy.waiting}
          </dd>
        </div>
      </dl>
      {missed ? <p className="text-sm font-medium">{copy.reschedule}</p> : null}
      {handedOver ? (
        <p className="text-sm text-muted-foreground">{copy.followUp}</p>
      ) : (
        <ol className="list-decimal space-y-1.5 pl-5 text-sm">
          {copy.tasks.map((task) => <li key={task}>{task}</li>)}
        </ol>
      )}
      {canMessage ? <Button asChild size="sm" variant="outline"><Link href={portalHref("/messages", locale)}>{copy.message}</Link></Button> : null}
    </section>
  );
}
