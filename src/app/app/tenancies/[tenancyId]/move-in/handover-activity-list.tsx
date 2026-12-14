import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { MoveInState } from "@/lib/tenancies/move-in-state";

const eventLabels = { plan: "Appointment set", no_show: "No-show recorded", handover: "Handover confirmed" };

export function HandoverActivityList({ events }: { events: MoveInState["events"] }) {
  return <ul className="divide-y">{events.map((event) => <li className="scroll-mt-24 py-2 text-sm" key={event.version} id={`move-in-event-${event.version}`}>
    {eventLabels[event.action]} · {event.date}
  </li>)}</ul>;
}

export function handoverHistoryHref(tenancyId: string, before: number) {
  return `/app/tenancies/${tenancyId}/move-in/history?before=${tenancyId}.${before}`;
}

export function moveInEventHref(tenancyId: string, version: number, locale: AuthEntryLocale) {
  const language = locale === "es-MX" ? "?lang=es-MX" : "";
  return `/app/tenancies/${tenancyId}/move-in${language}#move-in-event-${version}`;
}
