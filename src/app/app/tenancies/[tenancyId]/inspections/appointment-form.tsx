"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { inspectionAppointmentAnchor } from "@/lib/operations/follow-up-contract";
import { inspectionPurposeLabel } from "@/lib/tenancies/condition-inspection";
import { readInspectionAppointmentReceipt, type InspectionAppointment, type InspectionAppointmentAction,
  type InspectionAppointments } from "@/lib/tenancies/inspection-appointments";
import { recordInspectionAppointmentAction } from "./appointment-actions";

type Scope = { organizationId: string; actorId: string; tenancyId: string; operationId: string };

type AppointmentFormProps = Scope & (
  | { command: "schedule"; id: string; timeZone: string; candidates: InspectionAppointments["candidates"]; purposes: InspectionAppointments["allowedPurposes"] }
  | { command: "change"; appointment: InspectionAppointment; timeZone: string; candidates: InspectionAppointments["candidates"] }
  | { command: "cancel"; appointment: InspectionAppointment }
  | { command: "link_report"; appointment: InspectionAppointment; inspectionId: string }
);

const actionLabels = { schedule: "Schedule inspection", change: "Save appointment changes", cancel: "Cancel appointment", link_report: "Link finalized report" };

type Attempt = {
  form: FormData; id: string; command: InspectionAppointmentAction; expectedVersion: number; href: string; checkHref: string;
};
type Feedback = { status: "idle" } | { status: "error"; message: string }
  | { status: "uncertain"; attempt: Attempt; rejection?: string } | { status: "confirmed"; href: string };

export function InspectionAppointmentForm(props: AppointmentFormProps) {
  const router = useRouter();
  const appointment = props.command === "schedule" ? null : props.appointment;
  const id = props.command === "schedule" ? props.id : props.appointment.id;
  const expectedVersion = appointment?.version ?? 0;
  const [localTime, setLocalTime] = useState(props.command === "change" && props.appointment.timeZone === props.timeZone
    ? props.appointment.scheduledLocal : "");
  const [feedback, setFeedback] = useState<Feedback>({ status: "idle" });
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const locked = pending || feedback.status === "uncertain" || feedback.status === "confirmed";
  const prefix = `appointment-${props.operationId}`;

  useEffect(() => {
    if (feedback.status === "uncertain" && !pending) retryButton.current?.focus();
  }, [feedback, pending]);

  async function submit(attempt: Attempt, retry = false) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    if (!retry) setFeedback({ status: "idle" });
    try {
      const result = await recordInspectionAppointmentAction(attempt.form);
      if (result?.status === "success" && readInspectionAppointmentReceipt(result.receipt, attempt)) {
        setFeedback({ status: "confirmed", href: attempt.href });
        const current = `${window.location.pathname}${window.location.search}`;
        if (`${current}${window.location.hash}` !== attempt.href) router.push(attempt.href);
        if (current === attempt.href.split("#")[0]) router.refresh();
      } else if (result?.status === "error" && typeof result.message === "string") {
        setFeedback(retry ? { status: "uncertain", attempt, rejection: result.message } : result);
      } else {
        setFeedback({ status: "uncertain", attempt });
      }
    } catch {
      setFeedback({ status: "uncertain", attempt });
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || inFlight.current) return;
    const form = new FormData(event.currentTarget);
    const path = `/app/tenancies/${props.tenancyId}/inspections`;
    const selected = props.command === "link_report" ? `${path}?inspection=${props.inspectionId}` : path;
    const href = `${selected}#inspection-appointments`;
    const checkHref = props.command === "schedule" || props.command === "change" ? `${path}#${inspectionAppointmentAnchor(id)}` : href;
    void submit({ form, id, command: props.command, expectedVersion, href, checkHref });
  }

  return <form className="space-y-3" method="post" onSubmit={onSubmit}>
    <input type="hidden" name="organizationId" value={props.organizationId} />
    <input type="hidden" name="expectedActorId" value={props.actorId} />
    <input type="hidden" name="tenancyId" value={props.tenancyId} />
    <input type="hidden" name="id" value={id} />
    <input type="hidden" name="operationId" value={props.operationId} />
    <input type="hidden" name="expectedVersion" value={expectedVersion} />
    <input type="hidden" name="command" value={props.command} />
    <fieldset disabled={locked} className="space-y-3">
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
      <Button type="submit" variant="outline">{pending ? "Saving…" : actionLabels[props.command]}</Button>
    </fieldset>
    {feedback.status === "error" ? <p role="alert" className="text-sm text-destructive">{feedback.message}</p> : null}
    {feedback.status === "confirmed" ? <p role="status" className="text-sm">
      Appointment save confirmed. <Link className="underline underline-offset-4" href={feedback.href}>Open saved appointments</Link>
    </p> : null}
    {feedback.status === "uncertain" ? <div className="space-y-3 rounded-lg border p-4 text-sm">
      <div role="alert" className="space-y-1">
        <p className="font-medium">The appointment save could not be confirmed.</p>
        <p>Check the appointment in another tab or retry this submission. Keep this tab open to retain it.</p>
        {feedback.rejection ? <p>The latest retry was rejected. {feedback.rejection}</p> : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button ref={retryButton} type="button" variant="outline" onClick={() => void submit(feedback.attempt, true)} disabled={pending}>
          {pending ? "Checking appointment save…" : "Retry same appointment save"}
        </Button>
        <Button asChild variant="ghost"><Link href={feedback.attempt.checkHref} prefetch={false} target="_blank" rel="noreferrer">
          Check saved appointment
        </Link></Button>
      </div>
    </div> : null}
  </form>;
}
