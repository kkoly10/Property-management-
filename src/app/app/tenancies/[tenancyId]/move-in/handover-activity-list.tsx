import type { MoveInState } from "@/lib/tenancies/move-in-state";

const eventLabels = { plan: "Appointment set", no_show: "No-show recorded", handover: "Handover confirmed" };

export function HandoverActivityList({ events }: { events: MoveInState["events"] }) {
  return <ul className="divide-y">{events.map((event) => <li className="py-2 text-sm" key={event.version}>
    {eventLabels[event.action]} · {event.date}
  </li>)}</ul>;
}

export function handoverHistoryHref(tenancyId: string, before: number) {
  return `/app/tenancies/${tenancyId}/move-in/history?before=${tenancyId}.${before}`;
}
