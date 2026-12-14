"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { depositNoticeLabel, depositNoticeSubmission, matchesDepositNoticeReceipt,
  type DepositNoticeSubmission, type depositNoticeOptions } from "@/lib/tenancies/condition-inspection";
import { shareInspectionDepositNotice } from "./delivery-action";

type Props = { organizationId: string; actorId: string; tenancyId: string; inspectionId: string;
  options: z.infer<typeof depositNoticeOptions> };
type Attempt = { form: FormData; expected: DepositNoticeSubmission };
type Feedback = { status: "error"; message: string } | { status: "success" }
  | { status: "uncertain"; attempt: Attempt; rejection?: string };

export function InspectionDepositNoticeForm(props: Props) {
  return <DepositNoticeForm key={`${props.organizationId}/${props.actorId}/${props.tenancyId}/${props.inspectionId}`} {...props} />;
}

function DepositNoticeForm({ organizationId, actorId, tenancyId, inspectionId, options }: Props) {
  const [feedback, setFeedback] = useState<Feedback>();
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const locked = pending || feedback?.status === "uncertain";

  useEffect(() => {
    if (feedback?.status === "uncertain" && !pending) retryButton.current?.focus();
  }, [feedback, pending]);

  async function submit(attempt: Attempt, retry: boolean) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    if (!retry) setFeedback(undefined);
    try {
      const result = await shareInspectionDepositNotice(attempt.form);
      if (result?.status === "success" && matchesDepositNoticeReceipt(result.receipt, attempt.expected)) {
        formRef.current?.reset();
        setFeedback({ status: "success" });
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
    const expected = depositNoticeSubmission.safeParse(Object.fromEntries(form));
    if (!expected.success) {
      setFeedback({ status: "error", message: "Select a recipient and deposit entry, then enter an explanation." });
      return;
    }
    void submit({ form, expected: expected.data }, false);
  }

  return <form ref={formRef} method="post" onSubmit={onSubmit} className="space-y-3">
    <input type="hidden" name="organizationId" value={organizationId} />
    <input type="hidden" name="expectedActorId" value={actorId} />
    <input type="hidden" name="tenancyId" value={tenancyId} />
    <input type="hidden" name="inspectionId" value={inspectionId} />
    <p className="text-sm text-muted-foreground">Share a recorded external deposit activity with a resident who has this move-out inspection. Enter an explanation for the resident portal.</p>
    <fieldset disabled={locked} className="space-y-3">
      <div className="space-y-2">
        <Label htmlFor="deposit-notice-recipient">Resident</Label>
        <NativeSelect id="deposit-notice-recipient" name="deliveryId" defaultValue="" required>
          <option disabled value="">Select a resident</option>
          {options.recipients.map((recipient) => <option key={recipient.deliveryId} value={recipient.deliveryId}>{recipient.label}</option>)}
        </NativeSelect>
      </div>
      <div className="space-y-2">
        <Label htmlFor="deposit-notice-entry">Deposit entry</Label>
        <NativeSelect id="deposit-notice-entry" name="entryId" defaultValue="" required>
          <option disabled value="">Select an entry</option>
          {options.entries.map((entry) => <option key={entry.id} value={entry.id}>
            {depositNoticeLabel[entry.kind]} · {entry.effectiveOn} · entry {entry.version}
          </option>)}
        </NativeSelect>
      </div>
      <div className="space-y-2">
        <Label htmlFor="deposit-notice-explanation">Explanation for the resident</Label>
        <Textarea id="deposit-notice-explanation" name="explanation" minLength={10} maxLength={1000} required />
      </div>
      <Button type="submit" disabled={locked}>{pending ? "Sharing…" : "Share deposit notice"}</Button>
    </fieldset>
    {feedback?.status === "error" ? <p role="alert" className="text-sm text-destructive">{feedback.message}</p> : null}
    {feedback?.status === "success" ? <p role="status" className="text-sm">Deposit notice shared in the resident portal.</p> : null}
    {feedback?.status === "uncertain" ? <div className="space-y-2">
      <div role="alert" className="text-sm text-destructive">
        <p>The deposit notice could not be confirmed. Retry the same notice.</p>
        {feedback.rejection ? <p>The latest retry was rejected. {feedback.rejection}</p> : null}
      </div>
      <Button ref={retryButton} type="button" variant="outline" onClick={() => void submit(feedback.attempt, true)} disabled={pending}>
        {pending ? "Checking notice…" : "Retry same notice"}
      </Button>
    </div> : null}
  </form>;
}
