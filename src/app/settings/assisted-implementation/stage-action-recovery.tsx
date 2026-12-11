"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import type { AssistedStageResult } from "./actions";

type Attempt = { form: FormData; scope: string; href: string; location: string };
type StageFeedback = { scope: string; status: "rejected"; error: string }
  | { scope: string; status: "uncertain"; attempt: Attempt; rejection?: string }
  | { scope: string; status: "confirmed" };

function browserLocation() {
  return window.location.pathname + window.location.search;
}

export function useStageAction(scope: string, href: string, record: (form: FormData) => Promise<AssistedStageResult>) {
  const router = useRouter();
  const currentScope = useRef(scope);
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<StageFeedback>();
  const feedback = result?.scope === scope ? result : undefined;
  const locked = pending || feedback?.status === "uncertain" || feedback?.status === "confirmed";
  useEffect(() => { currentScope.current = scope; }, [scope]);

  async function submit(attempt: Attempt, retry: boolean) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    if (!retry) setResult(undefined);

    let response: AssistedStageResult | undefined;
    try {
      response = await record(attempt.form);
    } catch {
      // Losing the Server Action response does not tell us whether the stage was recorded.
    } finally {
      inFlight.current = false;
      setPending(false);
    }
    if (currentScope.current !== attempt.scope || browserLocation() !== attempt.location) return;
    if (response?.status === "confirmed" && response.operationKey === attempt.form.get("operationKey")) {
      setResult({ scope: attempt.scope, status: "confirmed" });
      router.push(attempt.href);
    } else if (response?.status === "rejected" && typeof response.error === "string") {
      setResult(retry ? { scope: attempt.scope, status: "uncertain", attempt, rejection: response.error }
        : { scope: attempt.scope, status: "rejected", error: response.error });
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

export function StageActionFeedback({ feedback, pending, retry, uncertainMessage, retryLabel }:
  Pick<ReturnType<typeof useStageAction>, "feedback" | "pending" | "retry"> & { uncertainMessage: string; retryLabel: string }) {
  const retryButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (feedback?.status === "uncertain" && !pending) retryButton.current?.focus();
  }, [feedback, pending]);

  if (feedback?.status === "rejected") return <p role="alert" className="text-sm text-destructive">{feedback.error}</p>;
  if (feedback?.status === "confirmed") return <p role="status" className="text-sm">Stage recorded.</p>;
  if (feedback?.status !== "uncertain") return null;
  return <div className="space-y-2">
    <div role="alert" className="text-sm text-destructive">
      <p>{uncertainMessage} Retry the same action.</p>
      {feedback.rejection ? <p>The latest retry was rejected. {feedback.rejection}</p> : null}
    </div>
    <Button type="button" ref={retryButton} variant="outline" onClick={retry} disabled={pending}>
      {pending ? "Recording…" : retryLabel}
    </Button>
  </div>;
}
