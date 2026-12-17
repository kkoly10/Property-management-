"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { moveInCopy, moveInHandoverError, physicalHandoverPath } from "@/lib/tenancies/move-in-locale";
import { confirmMoveInHandoverAction, type MoveInHandoverResult } from "@/lib/tenancies/move-in-action";
import { readMoveInHandoverReceipt, type MoveInState } from "@/lib/tenancies/move-in-state";

type Attempt = { form: FormData; tenancyId: string; expectedVersion: number; href: string };
type Feedback = { status: "idle" }
  | { status: "error"; message: string }
  | { status: "uncertain"; attempt: Attempt; rejection?: string }
  | { status: "confirmed"; href: string };

export function MoveInHandoverForm({ moveIn, organizationId, actorId, operationId, locale = "en-US" }: {
  moveIn: MoveInState;
  organizationId: string;
  actorId: string;
  operationId: string;
  locale?: AuthEntryLocale;
}) {
  const router = useRouter();
  const { form: copy, keys } = moveInCopy[locale];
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
      href: physicalHandoverPath(moveIn.tenancyId, locale) });
  }

  return <section lang={locale} className="rounded-xl border bg-card p-4 sm:p-5">
    <h2 className="text-lg font-semibold">{copy.title}</h2>
    <form method="post" onSubmit={onSubmit} className="mt-4 grid gap-4">
      <input type="hidden" name="organizationId" value={organizationId} />
      <input type="hidden" name="expectedActorId" value={actorId} />
      <input type="hidden" name="tenancyId" value={moveIn.tenancyId} />
      <input type="hidden" name="operationId" value={operationId} />
      <input type="hidden" name="expectedVersion" value={moveIn.version} />
      <input type="hidden" name="action" value="handover" />
      <fieldset disabled={locked} className="grid gap-4">
        <div className="grid max-w-56 gap-2">
          <Label htmlFor="handover-move-in-date">{copy.date}</Label>
          <Input name="eventOn" id="handover-move-in-date" type="date" defaultValue={latestDate} required min={moveIn.startOn} max={latestDate} />
        </div>
        <div className="grid max-w-56 gap-2"><Label htmlFor="move-in-keys">{keys}</Label>
          <Input id="move-in-keys" name="keys" type="number" min={0} max={100} required />
        </div>
        <div className="grid gap-2"><Label htmlFor="move-in-condition">{copy.condition}</Label>
          <Input id="move-in-condition" name="condition" maxLength={240} required />
          <p className="text-sm text-muted-foreground">{copy.secrets}</p>
        </div>
        <label className="flex items-start gap-2 text-sm"><input className="mt-1 h-4 w-4 shrink-0 accent-primary" type="checkbox" name="keepDates" required />
          <span>{copy.confirmDates}</span>
        </label>
        <Button className="w-fit" type="submit">{copy.title}</Button>
      </fieldset>
      {pending && feedback.status === "idle" ? <p role="status" className="text-sm">{copy.saving}</p> : null}
      {feedback.status === "error" ? <p role="alert" className="text-sm text-destructive">{moveInHandoverError(feedback.message, locale)}</p> : null}
      {feedback.status === "confirmed" ? <p role="status" className="text-sm">
        {copy.saved}{" "}<Link className="underline underline-offset-4" href={feedback.href}>{copy.open}</Link>
      </p> : null}
      {feedback.status === "uncertain" ? <div className="space-y-3 rounded-lg border p-4 text-sm">
        <div role="alert" className="space-y-1">
          <p className="font-medium">{copy.uncertain}</p>
          <p>{copy.recovery}</p>
          {feedback.rejection ? <p>{copy.rejected} {moveInHandoverError(feedback.rejection, locale)}</p> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button ref={retryButton} type="button" variant="outline" onClick={() => void submit(feedback.attempt, true)} disabled={pending}>
            {pending ? copy.checking : copy.retry}
          </Button>
          <Button asChild variant="ghost"><Link href={feedback.attempt.href} prefetch={false} target="_blank" rel="noreferrer">
            {copy.check}
          </Link></Button>
        </div>
      </div> : null}
    </form>
  </section>;
}
