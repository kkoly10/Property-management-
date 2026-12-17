"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
export type ActionReceiptResult = { status: "rejected"; error: string; recoveryHref?: string }
  | { status: "uncertain" } | { status: "confirmed"; operationKey: string };

type Attempt = { form: FormData; scope: string; href: string; location: string };
type ReceiptRejection = Extract<ActionReceiptResult, { status: "rejected" }>;
type ReceiptFeedback = ({ scope: string } & ReceiptRejection)
  | { scope: string; status: "uncertain"; attempt: Attempt; rejection?: ReceiptRejection }
  | { scope: string; status: "confirmed" };

function browserLocation() {
  return window.location.pathname + window.location.search;
}

export function useActionReceipt(scope: string, href: string, record: (form: FormData) => Promise<ActionReceiptResult>,
  { operationField = "operationKey", refreshCurrent = false }: { operationField?: string; refreshCurrent?: boolean } = {}) {
  const router = useRouter();
  const currentScope = useRef(scope);
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<ReceiptFeedback>();
  const feedback = result?.scope === scope ? result : undefined;
  const locked = pending || feedback?.status === "uncertain" || feedback?.status === "confirmed";
  useEffect(() => { currentScope.current = scope; }, [scope]);

  async function submit(attempt: Attempt, retry: boolean) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    if (!retry) setResult(undefined);

    let response: ActionReceiptResult | undefined;
    try {
      response = await record(attempt.form);
    } catch {
      // Losing the Server Action response does not tell us whether the action was recorded.
    } finally {
      inFlight.current = false;
      setPending(false);
    }
    if (currentScope.current !== attempt.scope || browserLocation() !== attempt.location) return;
    if (response?.status === "confirmed" && response.operationKey === attempt.form.get(operationField)) {
      setResult({ scope: attempt.scope, status: "confirmed" });
      if (refreshCurrent && attempt.location === attempt.href) router.refresh();
      else router.push(attempt.href);
    } else if (response?.status === "rejected" && typeof response.error === "string") {
      setResult(retry ? { scope: attempt.scope, status: "uncertain", attempt, rejection: response }
        : { scope: attempt.scope, ...response });
    } else {
      setResult({ scope: attempt.scope, status: "uncertain", attempt });
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!locked) void submit({ form: new FormData(event.currentTarget), scope, href, location: browserLocation() }, false);
  }

  function retry() {
    if (feedback?.status === "uncertain") void submit(feedback.attempt, true);
  }

  return { feedback, pending, locked, onSubmit, retry };
}

export function ActionReceiptFeedback({ feedback, pending, retry, uncertainMessage, retryLabel, confirmedMessage = "Stage recorded." }:
  Pick<ReturnType<typeof useActionReceipt>, "feedback" | "pending" | "retry"> & {
    uncertainMessage: string; retryLabel: string; confirmedMessage?: string;
  }) {
  const retryButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (feedback?.status === "uncertain" && !pending) retryButton.current?.focus();
  }, [feedback, pending]);

  const rejection = feedback?.status === "rejected" ? feedback : feedback?.status === "uncertain" ? feedback.rejection : undefined;
  const recovery = rejection?.recoveryHref
    ? <Link href={rejection.recoveryHref} className="underline">Continue to security check</Link> : null;
  if (feedback?.status === "rejected") return <p role="alert" className="text-sm text-destructive">{feedback.error} {recovery}</p>;
  if (feedback?.status === "confirmed") return <p role="status" className="text-sm">{confirmedMessage}</p>;
  if (feedback?.status !== "uncertain") return null;
  return <div className="space-y-2">
    <div role="alert" className="text-sm text-destructive">
      <p>{uncertainMessage} Retry the same action.</p>
      {rejection ? <p>The latest retry was rejected. {rejection.error} {recovery}</p> : null}
    </div>
    <Button type="button" ref={retryButton} variant="outline" onClick={retry} disabled={pending}>
      {pending ? "Recording…" : retryLabel}
    </Button>
  </div>;
}
