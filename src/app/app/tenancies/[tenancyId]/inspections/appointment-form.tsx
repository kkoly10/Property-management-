"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { initialActionState } from "@/lib/actions/state";
import { inspectionPurposeLabel } from "@/lib/tenancies/condition-inspection";
import type { InspectionAppointment, InspectionAppointments } from "@/lib/tenancies/inspection-appointments";
import { recordInspectionAppointmentAction } from "./appointment-actions";

type Scope = { organizationId: string; tenancyId: string; operationId: string };

type AppointmentFormProps = Scope & (
  | { command: "schedule"; id: string; timeZone: string; candidates: InspectionAppointments["candidates"]; purposes: InspectionAppointments["allowedPurposes"] }
  | { command: "change"; appointment: InspectionAppointment; timeZone: string; candidates: InspectionAppointments["candidates"] }
  | { command: "cancel"; appointment: InspectionAppointment }
  | { command: "link_report"; appointment: InspectionAppointment; inspectionId: string }
);

const actionLabels = { schedule: "Schedule inspection", change: "Save appointment changes", cancel: "Cancel appointment", link_report: "Link finalized report" };

export function InspectionAppointmentForm(props: AppointmentFormProps) {
  const [state, action, pending] = useActionState(recordInspectionAppointmentAction, initialActionState);
  const appointment = props.command === "schedule" ? null : props.appointment;
  const [localTime, setLocalTime] = useState(props.command === "change" && props.appointment.timeZone === props.timeZone
    ? props.appointment.scheduledLocal : "");
  const prefix = `appointment-${props.operationId}`;
  return <form className="space-y-3" action={action}>
    <input type="hidden" name="organizationId" value={props.organizationId} />
    <input type="hidden" name="tenancyId" value={props.tenancyId} />
    <input type="hidden" name="id" value={props.command === "schedule" ? props.id : props.appointment.id} />
    <input type="hidden" name="operationId" value={props.operationId} />
    <input type="hidden" name="expectedVersion" value={appointment?.version ?? 0} />
    <input type="hidden" name="command" value={props.command} />
    <fieldset disabled={pending} className="space-y-3">
      {props.command === "schedule" ? <div className="space-y-1">
        <Label htmlFor={`${prefix}-purpose`}>Inspection purpose</Label>
        <NativeSelect id={`${prefix}-purpose`} name="purpose" required>
          {props.purposes.map((purpose) => <option key={purpose} value={purpose}>{inspectionPurposeLabel[purpose]}</option>)}
        </NativeSelect>
      </div> : null}
      {props.command === "schedule" || props.command === "change" ? <>
        <div className="space-y-1">
          <Label htmlFor={`${prefix}-time`}>Appointment start ({props.timeZone})</Label>
          <Input id={`${prefix}-time`} name="scheduledLocal" type="datetime-local" required value={localTime}
            onChange={(event) => setLocalTime(event.currentTarget.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${prefix}-assignee`}>Assigned staff</Label>
          <NativeSelect id={`${prefix}-assignee`} name="assigneeMembershipId" defaultValue={appointment?.assigneeMembershipId ?? ""}>
            <option value="">Unassigned</option>
            {props.candidates.map((candidate) => <option key={candidate.membershipId} value={candidate.membershipId}>{candidate.label}</option>)}
          </NativeSelect>
        </div>
      </> : null}
      {props.command === "cancel" ? <div className="space-y-1">
        <Label htmlFor={`${prefix}-reason`}>Reason for canceling</Label>
        <Input id={`${prefix}-reason`} name="reason" required minLength={3} maxLength={500} />
      </div> : null}
      {props.command === "link_report" ? <input type="hidden" name="inspectionId" value={props.inspectionId} /> : null}
      {state.status === "error" ? <p role="alert" className="text-sm text-destructive">{state.message}</p> : null}
      <Button type="submit" variant="outline">{pending ? "Saving…" : actionLabels[props.command]}</Button>
    </fieldset>
  </form>;
}
