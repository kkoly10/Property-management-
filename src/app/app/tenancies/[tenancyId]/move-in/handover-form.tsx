"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { confirmMoveInHandoverAction, type MoveInHandoverResult } from "@/lib/tenancies/move-in-action";
import { readMoveInHandoverReceipt, type MoveInState } from "@/lib/tenancies/move-in-state";

type Attempt = { form: FormData; tenancyId: string; expectedVersion: number; href: string };
type Feedback = { status: "idle" }
  | { status: "error"; message: string }
  | { status: "uncertain"; attempt: Attempt; rejection?: string }
  | { status: "confirmed"; href: string };

export function MoveInHandoverForm({ moveIn, organizationId, actorId, operationId }: {
  moveIn: MoveInState;
  organizationId: string;
  actorId: string;
  operationId: string;
}) {
  const router = useRouter();
  const [feedback, setFeedback] = useState<Feedback>({ status: "idle" });
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const locked = pending || feedback.status === "uncertain" || feedback.status === "confirmed";
  const latestDate = moveIn.endOn && moveIn.endOn < moveIn.localToday ? moveIn.endOn : moveIn.localToday;

  useEffect(() => {
    if (feedback.status === "uncertain" && !pending) retryButton.current?.focus();
  }, [feedback, pending]);

  async function submit(attempt: Attempt, retry = false) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    if (!retry) setFeedback({ status: "idle" });
    let result: MoveInHandoverResult | undefined;
    try {
      result = await confirmMoveInHandoverAction(attempt.form);
    } catch {
      // A lost response can follow a committed handover.
    } finally {
      inFlight.current = false;
      setPending(false);
    }
    if (result?.status === "success" && readMoveInHandoverReceipt(result.receipt, attempt)) {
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
    void submit({ form: new FormData(event.currentTarget), tenancyId: moveIn.tenancyId, expectedVersion: moveIn.version,
      href: `/app/tenancies/${moveIn.tenancyId}/move-in#physical-handover` });
  }

  return <section className="rounded-xl border bg-card p-4 sm:p-5">
    <h2 className="text-lg font-semibold">Confirm keys and condition</h2>
    <form method="post" onSubmit={onSubmit} className="mt-4 grid gap-4">
      <input type="hidden" name="organizationId" value={organizationId} />
      <input type="hidden" name="expectedActorId" value={actorId} />
      <input type="hidden" name="tenancyId" value={moveIn.tenancyId} />
      <input type="hidden" name="operationId" value={operationId} />
      <input type="hidden" name="expectedVersion" value={moveIn.version} />
      <input type="hidden" name="action" value="handover" />
      <fieldset disabled={locked} className="grid gap-4">
        <div className="grid max-w-56 gap-2">
          <Label htmlFor="handover-move-in-date">Actual handover date</Label>
          <Input name="eventOn" id="handover-move-in-date" type="date" defaultValue={latestDate} required min={moveIn.startOn} max={latestDate} />
        </div>
        <div className="grid max-w-56 gap-2"><Label htmlFor="move-in-keys">Keys or access devices transferred</Label>
          <Input id="move-in-keys" name="keys" type="number" min={0} max={100} required />
        </div>
        <div className="grid gap-2"><Label htmlFor="move-in-condition">Condition checklist reference or brief summary</Label>
          <Input id="move-in-condition" name="condition" maxLength={240} required />
          <p className="text-sm text-muted-foreground">Keep access codes and other secrets out of this record.</p>
        </div>
        <label className="flex items-start gap-2 text-sm"><input className="mt-1 h-4 w-4 shrink-0 accent-primary" type="checkbox" name="keepDates" required />
          <span>I reviewed the lease and rent schedule. This move-in record keeps the existing dates.</span>
        </label>
        <Button className="w-fit" type="submit">Confirm keys and condition</Button>
      </fieldset>
      {pending && feedback.status === "idle" ? <p role="status" className="text-sm">Saving handover…</p> : null}
      {feedback.status === "error" ? <p role="alert" className="text-sm text-destructive">{feedback.message}</p> : null}
      {feedback.status === "confirmed" ? <p role="status" className="text-sm">
        Move-in record saved. <Link className="underline underline-offset-4" href={feedback.href}>Open saved handover</Link>
      </p> : null}
      {feedback.status === "uncertain" ? <div className="space-y-3 rounded-lg border p-4 text-sm">
        <div role="alert" className="space-y-1">
          <p className="font-medium">The handover could not be confirmed.</p>
          <p>Check the handover record or retry the same submission. Keep this tab open to retain your submission.</p>
          {feedback.rejection ? <p>The latest retry was rejected. {feedback.rejection}</p> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button ref={retryButton} type="button" variant="outline" onClick={() => void submit(feedback.attempt, true)} disabled={pending}>
            {pending ? "Checking handover…" : "Retry same handover"}
          </Button>
          <Button asChild variant="ghost"><Link href={feedback.attempt.href} prefetch={false} target="_blank" rel="noreferrer">
            Check handover record
          </Link></Button>
        </div>
      </div> : null}
    </form>
  </section>;
}
