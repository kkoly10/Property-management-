"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { initialActionState } from "@/lib/actions/state";
import { recordMoveInAction } from "@/lib/tenancies/move-in-action";
import type { MoveInState } from "@/lib/tenancies/move-in-state";

const formLabels = {
  plan: "Plan or reschedule handover",
  no_show: "Record a no-show",
};

export function MoveInForm({ mode, moveIn, organizationId, operationId }: {
  mode: keyof typeof formLabels;
  moveIn: MoveInState;
  organizationId: string;
  operationId: string;
}) {
  const [result, action, busy] = useActionState(recordMoveInAction, initialActionState);
  const nextDay = moveIn.startOn > moveIn.localToday ? moveIn.startOn : moveIn.localToday;
  const defaultDate = moveIn.plannedOn && moveIn.plannedOn > nextDay ? moveIn.plannedOn : nextDay;
  return <section className="rounded-xl border bg-card p-4 sm:p-5">
    <h2 className="text-lg font-semibold">{formLabels[mode]}</h2>
    <form action={action} className="mt-4 grid gap-4">
      <input type="hidden" name="organizationId" value={organizationId} />
      <input type="hidden" name="tenancyId" value={moveIn.tenancyId} />
      <input type="hidden" name="operationId" value={operationId} />
      <input type="hidden" name="expectedVersion" value={moveIn.version} />
      <input type="hidden" name="action" value={mode} />
      {mode === "no_show" ? <>
        <input type="hidden" name="eventOn" value={moveIn.plannedOn ?? ""} />
        <p className="text-sm text-muted-foreground">Record that keys were not transferred at the appointment on {moveIn.plannedOn}.</p>
      </> : <div className="grid max-w-56 gap-2">
        <Label htmlFor="plan-move-in-date">Appointment date</Label>
        <Input name="eventOn" id="plan-move-in-date" type="date" defaultValue={defaultDate} required min={nextDay} max={moveIn.endOn ?? undefined} />
      </div>}
      {mode === "plan" ? <p className="text-sm text-muted-foreground">A planned handover holds the scheduled tenancy until you record the transfer.</p> : null}
      {result.message ? <p role={result.status === "error" ? "alert" : "status"} className={result.status === "error" ? "text-sm text-destructive" : "text-sm"}>{result.message}</p> : null}
      <Button className="w-fit" type="submit" disabled={busy}>{busy ? "Saving…" : formLabels[mode]}</Button>
    </form>
  </section>;
}
