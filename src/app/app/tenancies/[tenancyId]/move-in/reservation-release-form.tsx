"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { releaseReservationAction, type ReservationReleaseResult } from "@/lib/tenancies/move-in-action";
import { readReservationReleaseReceipt } from "@/lib/tenancies/move-in-state";

type Feedback = { status: "idle" | "confirmed" }
  | { status: "error"; message: string }
  | { status: "uncertain"; form: FormData; rejection?: string };

export function ReservationReleaseForm({ organizationId, actorId, tenancyId, version, operationId }: {
  organizationId: string;
  actorId: string;
  tenancyId: string;
  version: number;
  operationId: string;
}) {
  const router = useRouter();
  const [feedback, setFeedback] = useState<Feedback>({ status: "idle" });
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const locked = pending || feedback.status === "uncertain" || feedback.status === "confirmed";
  const readback = `/app/tenancies/${tenancyId}/move-in#reservation-release`;

  useEffect(() => {
    if (feedback.status === "uncertain" && !pending) retryButton.current?.focus();
  }, [feedback, pending]);

  async function submit(form: FormData, retry = false) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    if (!retry) setFeedback({ status: "idle" });
    let result: ReservationReleaseResult | undefined;
    try {
      result = await releaseReservationAction(form);
    } catch {
      // A connection can close after the reservation has been released.
    } finally {
      inFlight.current = false;
      setPending(false);
    }
    if (result?.status === "success" && readReservationReleaseReceipt(result.receipt, tenancyId)) {
      setFeedback({ status: "confirmed" });
      router.refresh();
    } else if (result?.status === "error") {
      setFeedback(retry ? { status: "uncertain", form, rejection: result.message } : result);
    } else {
      setFeedback({ status: "uncertain", form });
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || inFlight.current) return;
    void submit(new FormData(event.currentTarget));
  }

  return <form method="post" onSubmit={onSubmit} className="mt-4 grid gap-4">
    <input type="hidden" name="organizationId" value={organizationId} />
    <input type="hidden" name="expectedActorId" value={actorId} />
    <input type="hidden" name="tenancyId" value={tenancyId} />
    <input type="hidden" name="operationId" value={operationId} />
    <input type="hidden" name="expectedVersion" value={version} />
    <fieldset disabled={locked} className="grid gap-4">
      <div className="grid gap-2">
        <Label htmlFor="reservation-release-reference">Cancellation record reference</Label>
        <Input id="reservation-release-reference" name="evidenceReference" maxLength={240} required />
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input className="mt-1 h-4 w-4 shrink-0 accent-primary" type="checkbox" name="confirmed" required />
        <span>I have authority to record this cancellation, and the household never received possession.</span>
      </label>
      <Button variant="outline" className="w-fit" type="submit">Release reservation</Button>
    </fieldset>
    {pending && feedback.status === "idle" ? <p role="status" className="text-sm">Saving release…</p> : null}
    {feedback.status === "error" ? <p role="alert" className="text-sm text-destructive">
      {feedback.message} <Link className="underline underline-offset-4" href={readback} prefetch={false} target="_blank" rel="noreferrer">Check reservation record</Link>
    </p> : null}
    {feedback.status === "confirmed" ? <p role="status" className="text-sm">
      Reservation released. The recorded agreement remains on file. <Link className="underline underline-offset-4" href={readback}>Open saved release</Link>
    </p> : null}
    {feedback.status === "uncertain" ? <div className="space-y-3 rounded-lg border p-4 text-sm">
      <div role="alert" className="space-y-1">
        <p className="font-medium">The reservation release could not be confirmed.</p>
        <p>Check the reservation record or retry the same submission. Keep this tab open to retain your submission.</p>
        {feedback.rejection ? <p>The latest retry was rejected. {feedback.rejection}</p> : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button ref={retryButton} type="button" variant="outline" onClick={() => void submit(feedback.form, true)} disabled={pending}>
          {pending ? "Checking release…" : "Retry same release"}
        </Button>
        <Button asChild variant="ghost"><Link href={readback} prefetch={false} target="_blank" rel="noreferrer">
          Check reservation record
        </Link></Button>
      </div>
    </div> : null}
  </form>;
}
