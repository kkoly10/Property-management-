"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { normalizeInspectionResponseComment, readInspectionResponseReceipt } from "@/lib/tenancies/condition-inspection";
import { respondToInspection, type InspectionResponseResult } from "./actions";

type Attempt = { form: FormData; deliveryId: string; decision: "acknowledged" | "disagreed"; comment: string; location: string };
type Feedback =
  | { status: "idle" | "confirmed" }
  | { status: "error" | "blocked"; message: string }
  | { status: "uncertain"; attempt: Attempt; rejection?: string };

function browserLocation() {
  return window.location.pathname + window.location.search;
}

export function InspectionResponseForm({ actorId, deliveryId, operationId, locale }: {
  actorId: string;
  deliveryId: string;
  operationId: string;
  locale: AuthEntryLocale;
}) {
  const router = useRouter();
  const [feedback, setFeedback] = useState<Feedback>({ status: "idle" });
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const href = `/home/inspections?inspection=${deliveryId}${locale === "es-MX" ? "&lang=es-MX" : ""}`;
  const locked = pending || feedback.status === "uncertain" || feedback.status === "confirmed" || feedback.status === "blocked";

  useEffect(() => {
    if (feedback.status === "uncertain" && !pending) retryButton.current?.focus();
  }, [feedback, pending]);

  async function submit(attempt: Attempt, retry = false) {
    if (inFlight.current || attempt.location !== browserLocation()) return;
    inFlight.current = true;
    setPending(true);
    if (!retry) setFeedback({ status: "idle" });
    let result: InspectionResponseResult | undefined;
    try {
      result = await respondToInspection(attempt.form);
    } catch {
      // The request may have committed before the connection was lost.
    } finally {
      inFlight.current = false;
      setPending(false);
    }

    if (attempt.location !== browserLocation()) return;
    if (result?.status === "success" && readInspectionResponseReceipt(result.receipt, attempt)) {
      setFeedback({ status: "confirmed" });
      router.refresh();
    } else if ((result?.status === "error" || result?.status === "blocked") && typeof result.message === "string") {
      setFeedback(retry ? { status: "uncertain", attempt, rejection: result.message } : result);
    } else {
      setFeedback({ status: "uncertain", attempt });
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || inFlight.current) return;
    const submitter = (event.nativeEvent as SubmitEvent).submitter ?? undefined;
    const form = new FormData(event.currentTarget, submitter);
    const decision = form.get("decision");
    const comment = form.get("comment");
    if ((decision !== "acknowledged" && decision !== "disagreed") || typeof comment !== "string") {
      setFeedback({ status: "error", message: "Choose how you want to respond." });
      return;
    }
    const normalized = normalizeInspectionResponseComment(comment);
    form.set("comment", normalized);
    void submit({ form, deliveryId, decision, comment: normalized, location: browserLocation() });
  }

  return <form method="post" onSubmit={onSubmit} className="space-y-4">
    <input type="hidden" name="deliveryId" value={deliveryId} />
    <input type="hidden" name="expectedActorId" value={actorId} />
    <input type="hidden" name="operationId" value={operationId} />
    <p className="text-sm text-muted-foreground">Acknowledge receipt or explain a disagreement. This response records your review and does not authorize charges or deposit deductions.</p>
    <fieldset disabled={locked} className="min-w-0 space-y-4">
      <div className="space-y-2">
        <Label htmlFor="inspection-response">Comment</Label>
        <Textarea id="inspection-response" name="comment" maxLength={1000} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button name="decision" value="acknowledged" type="submit">Acknowledge receipt</Button>
        <Button name="decision" value="disagreed" type="submit" variant="outline">Record disagreement</Button>
      </div>
    </fieldset>
    {pending ? <p role="status" className="text-sm">Confirming your response…</p> : null}
    {feedback.status === "confirmed" ? <p role="status" className="text-sm">Response recorded.</p> : null}
    {feedback.status === "error" || feedback.status === "blocked" ? <p role="alert" className="text-sm">{feedback.message}</p> : null}
    {feedback.status === "uncertain" ? <div className="space-y-3 rounded-lg border p-3 text-sm">
      <p role="alert">Your response could not be confirmed. Retry this same {feedback.attempt.decision === "disagreed" ? "disagreement" : "acknowledgment"} or check the report.</p>
      {feedback.rejection ? <p role="status">The latest retry was rejected. {feedback.rejection}</p> : null}
      <Button ref={retryButton} type="button" variant="outline" disabled={pending} onClick={() => void submit(feedback.attempt, true)}>
        Retry same response
      </Button>
    </div> : null}
    {feedback.status === "uncertain" || feedback.status === "blocked" ? <a className="inline-flex min-h-11 items-center text-sm underline"
      href={href} target="_blank" rel="noreferrer">Check recorded response (opens in a new tab)</a> : null}
  </form>;
}
