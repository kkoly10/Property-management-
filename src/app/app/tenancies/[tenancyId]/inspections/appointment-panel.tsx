import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { inspectionAppointmentAnchor } from "@/lib/operations/follow-up-contract";
import { inspectionPurposeLabel, type InspectionDetail } from "@/lib/tenancies/condition-inspection";
import type { InspectionAppointments } from "@/lib/tenancies/inspection-appointments";
import { InspectionAppointmentForm } from "./appointment-form";

export function InspectionAppointmentPanel({ organizationId, actorId, tenancyId, record, appointments, pageIsOlder }: {
  organizationId: string; actorId: string | null; tenancyId: string; record: InspectionDetail | null;
  appointments: InspectionAppointments; pageIsOlder: boolean;
}) {
  const { timeZone, canManage, allowedPurposes, candidates, planned, history, nextCursor } = appointments;
  const scope = canManage && actorId ? { organizationId, actorId, tenancyId } : null;
  const path = `/app/tenancies/${tenancyId}/inspections`;
  const availablePurposes = allowedPurposes.filter((purpose) => !planned.some((appointment) => appointment.purpose === purpose));
  const latestHref = `${path}${record ? `?inspection=${record.id}` : ""}#inspection-appointments`;
  const nextHref = nextCursor ? `${path}?${new URLSearchParams({ appointmentBeforeAt: nextCursor.createdAt,
    appointmentBeforeId: nextCursor.id, ...(record ? { inspection: record.id } : {}) })}#inspection-appointments` : null;

  return <section id="inspection-appointments" className="space-y-4 rounded-xl border p-4 sm:p-5">
    <h2 className="text-lg font-semibold">Inspection appointments</h2>
    {canManage && !actorId ? <p role="alert" className="text-sm">Your sign-in could not be verified. Refresh before editing appointments.</p> : null}
    {planned.length ? <ul className="divide-y">
      {planned.map((appointment) => <li key={appointment.id} id={inspectionAppointmentAnchor(appointment.id)} className="scroll-mt-24 space-y-3 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-medium">{inspectionPurposeLabel[appointment.purpose]} appointment</h3>
          <Badge variant="neutral">{appointment.episodeEnded ? "Tenancy ended" : "Scheduled"}</Badge>
        </div>
        <p className="text-sm"><time dateTime={appointment.startsAt}>{appointment.scheduledLocal.replace("T", " ")}</time> · {appointment.timeZone}</p>
        <p className="text-sm">{appointment.assigneeLabel ?? (appointment.assignmentEnded ? "Unassigned · Staff access ended" : "Unassigned")}</p>
        {scope && allowedPurposes.includes(appointment.purpose) ? <details className="rounded-md border p-3">
          <summary className="min-h-8 cursor-pointer text-sm font-medium">Edit {inspectionPurposeLabel[appointment.purpose].toLowerCase()} appointment</summary>
          <InspectionAppointmentForm key={`${appointment.version}-change`} {...scope} command="change" appointment={appointment}
            timeZone={timeZone} candidates={candidates} operationId={crypto.randomUUID()} />
        </details> : null}
        {scope ? <details className="rounded-md border p-3">
          <summary className="min-h-8 cursor-pointer text-sm font-medium">Cancel {inspectionPurposeLabel[appointment.purpose].toLowerCase()} appointment</summary>
          <InspectionAppointmentForm key={`${appointment.version}-cancel`} {...scope} command="cancel" appointment={appointment}
            operationId={crypto.randomUUID()} />
        </details> : null}
        {scope && record?.finalizedAt && record.purpose === appointment.purpose ? <InspectionAppointmentForm
          key={`${appointment.version}-${record.id}`} {...scope} command="link_report" appointment={appointment}
          inspectionId={record.id} operationId={crypto.randomUUID()} /> : null}
      </li>)}
    </ul> : <p className="text-sm text-muted-foreground">No scheduled inspections.</p>}
    {scope && availablePurposes.length ? <details className="rounded-md border p-3">
      <summary className="min-h-8 cursor-pointer font-medium">Plan an inspection</summary>
      <InspectionAppointmentForm {...scope} command="schedule" id={crypto.randomUUID()} operationId={crypto.randomUUID()}
        timeZone={timeZone} candidates={candidates} purposes={availablePurposes} />
    </details> : null}
    {history.length ? <div className="space-y-2 border-t pt-4">
      <h3 className="font-medium">Past appointments</h3>
      <ul className="divide-y text-sm">
        {history.map((appointment) => <li key={appointment.id} id={inspectionAppointmentAnchor(appointment.id)} className="scroll-mt-24 space-y-1 py-2">
          <p>{inspectionPurposeLabel[appointment.purpose]} · <time dateTime={appointment.startsAt}>{appointment.scheduledLocal.replace("T", " ")}</time> · {appointment.timeZone}</p>
          {appointment.inspectionId ? <Link className="underline underline-offset-4" href={`${path}?inspection=${appointment.inspectionId}`}>
            View linked report
          </Link> : <p>Canceled{appointment.cancellationReason ? ` · ${appointment.cancellationReason}` : ""}</p>}
        </li>)}
      </ul>
    </div> : null}
    {pageIsOlder || nextHref ? <div className="flex flex-wrap gap-2">
      {pageIsOlder ? <Button asChild variant="outline"><Link href={latestHref}>Newest appointments</Link></Button> : null}
      {nextHref ? <Button asChild variant="outline"><Link href={nextHref}>Older appointments</Link></Button> : null}
    </div> : null}
  </section>;
}
