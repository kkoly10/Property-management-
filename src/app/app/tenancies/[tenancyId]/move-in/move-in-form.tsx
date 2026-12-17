"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { recordMoveInAction, type MoveInAppointmentResult } from "@/lib/tenancies/move-in-action";
import { readMoveInAppointmentReceipt, type MoveInState } from "@/lib/tenancies/move-in-state";
import { moveInEventHref } from "./handover-activity-list";

const formLabels = {
  plan: "Plan or reschedule handover",
  no_show: "Record a no-show",
};
type Mode = keyof typeof formLabels;
type Attempt = {
  form: FormData;
  tenancyId: string;
  expectedVersion: number;
  action: Mode;
  actorId: string;
  organizationId: string;
  location: string;
  href: string;
};
type Feedback = { status: "idle" }
  | { status: "error"; message: string }
  | { status: "uncertain"; attempt: Attempt; rejection?: string }
  | { status: "confirmed"; href: string };

function browserLocation() {
  return window.location.pathname + window.location.search;
}

export function MoveInForm({ mode, moveIn, organizationId, actorId, operationId, locale }: {
  mode: Mode;
  moveIn: MoveInState;
  organizationId: string;
  actorId: string;
  operationId: string;
  locale: AuthEntryLocale;
}) {
  const router = useRouter();
  const [feedback, setFeedback] = useState<Feedback>({ status: "idle" });
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const locked = busy || feedback.status === "uncertain" || feedback.status === "confirmed";
  const nextDay = moveIn.startOn > moveIn.localToday ? moveIn.startOn : moveIn.localToday;
  const defaultDate = moveIn.plannedOn && moveIn.plannedOn > nextDay ? moveIn.plannedOn : nextDay;

  useEffect(() => {
    if (feedback.status === "uncertain" && !busy) retryButton.current?.focus();
  }, [feedback, busy]);

  async function submit(attempt: Attempt, retry = false) {
    if (inFlight.current || attempt.location !== browserLocation() || attempt.action !== mode || attempt.actorId !== actorId
      || attempt.organizationId !== organizationId || attempt.tenancyId !== moveIn.tenancyId) return;
    inFlight.current = true;
    setBusy(true);
    if (!retry) setFeedback({ status: "idle" });
    let result: MoveInAppointmentResult | undefined;
    try {
      result = await recordMoveInAction(attempt.form);
    } catch {
      // The move-in event may have committed before its response was lost.
    } finally {
      inFlight.current = false;
      setBusy(false);
    }

    if (attempt.location !== browserLocation()) return;
    if (result?.status === "success" && readMoveInAppointmentReceipt(result.receipt, attempt)) {
      setFeedback({ status: "confirmed", href: attempt.href });
      router.refresh();
    } else if (result?.status === "error" && typeof result.message === "string") {
      setFeedback(retry ? { status: "uncertain", attempt, rejection: result.message } : result);
    } else {
      setFeedback({ status: "uncertain", attempt });
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || inFlight.current) return;
    void submit({
      form: new FormData(event.currentTarget), tenancyId: moveIn.tenancyId, expectedVersion: moveIn.version,
      action: mode, actorId, organizationId, location: browserLocation(),
      href: moveInEventHref(moveIn.tenancyId, moveIn.version + 1, locale),
    });
  }

  return <section className="rounded-xl border bg-card p-4 sm:p-5">
    <h2 className="text-lg font-semibold">{formLabels[mode]}</h2>
    <form method="post" onSubmit={onSubmit} className="mt-4 grid gap-4">
      <input type="hidden" name="organizationId" value={organizationId} />
      <input type="hidden" name="expectedActorId" value={actorId} />
      <input type="hidden" name="tenancyId" value={moveIn.tenancyId} />
      <input type="hidden" name="operationId" value={operationId} />
      <input type="hidden" name="expectedVersion" value={moveIn.version} />
      <input type="hidden" name="action" value={mode} />
      {mode === "no_show" ? <>
        <input type="hidden" name="eventOn" value={moveIn.plannedOn ?? ""} />
        <p className="text-sm text-muted-foreground">Record that keys were not transferred at the appointment on {moveIn.plannedOn}.</p>
      </> : <div className="grid max-w-56 gap-2">
        <Label htmlFor="plan-move-in-date">Appointment date</Label>
        <Input name="eventOn" id="plan-move-in-date" type="date" defaultValue={defaultDate} required disabled={locked}
          min={nextDay} max={moveIn.endOn ?? undefined} />
      </div>}
      {mode === "plan" ? <p className="text-sm text-muted-foreground">A planned handover holds the scheduled tenancy until you record the transfer.</p> : null}
      {feedback.status === "error" ? <p role="alert" className="text-sm text-destructive">{feedback.message}</p> : null}
      {feedback.status === "confirmed" ? <p role="status" className="text-sm">
        Move-in record saved. <a className="underline" href={feedback.href}>View saved move-in event</a>
      </p> : null}
      <Button className="w-fit" type="submit" disabled={locked}>{busy ? "Saving…" : formLabels[mode]}</Button>
      {feedback.status === "uncertain" ? <div className="space-y-2 rounded-lg border p-3 text-sm">
        <p role="alert">The move-in event could not be confirmed.</p>
        {feedback.rejection ? <p role="status">The latest retry was rejected. {feedback.rejection}</p> : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button ref={retryButton} variant="outline" type="button" disabled={busy}
            onClick={() => void submit(feedback.attempt, true)}>Retry same move-in event</Button>
          <a className="underline" href={feedback.attempt.href} target="_blank" rel="noreferrer">Check saved move-in event (opens in a new tab)</a>
        </div>
      </div> : null}
    </form>
  </section>;
}
