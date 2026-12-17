"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import type { AgreementIssueResult } from "@/lib/agreements/actions";

type IssueAttempt = { agreementId: string; form: FormData };
type IssueFeedback =
  | { status: "idle" }
  | { status: "error"; message: string }
  | { status: "uncertain"; attempt: IssueAttempt; rejection?: string }
  | { status: "confirmed"; agreementId: string };

function agreementPath(agreementId: string) {
  return `/app/agreements/${agreementId}`;
}

export function useAgreementIssue(agreementId: string, issue: (form: FormData) => Promise<AgreementIssueResult>) {
  const router = useRouter();
  const [feedback, setFeedback] = useState<IssueFeedback>({ status: "idle" });
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const locked = pending || feedback.status === "uncertain" || feedback.status === "confirmed";

  async function submit(attempt: IssueAttempt, retry = false) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    if (!retry) setFeedback({ status: "idle" });
    let result: AgreementIssueResult | undefined;
    try {
      result = await issue(attempt.form);
    } catch {
      // A lost transport response does not tell us whether the request committed.
    } finally {
      inFlight.current = false;
      setPending(false);
    }

    if (result?.status === "success" && result.agreementId === attempt.agreementId) {
      setFeedback({ status: "confirmed", agreementId: attempt.agreementId });
      router.push(agreementPath(attempt.agreementId));
    } else if (result?.status === "error" && typeof result.message === "string") {
      setFeedback(retry ? { status: "uncertain", attempt, rejection: result.message } : result);
    } else {
      setFeedback({ status: "uncertain", attempt });
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || inFlight.current) return;
    void submit({ agreementId, form: new FormData(event.currentTarget) });
  }

  function retry() {
    if (feedback.status === "uncertain") void submit(feedback.attempt, true);
  }

  return { feedback, pending, locked, onSubmit, retry };
}

export function AgreementIssueFeedback({ feedback, pending, retry }: Pick<ReturnType<typeof useAgreementIssue>, "feedback" | "pending" | "retry">) {
  const retryButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (feedback.status === "uncertain" && !pending) retryButton.current?.focus();
  }, [feedback, pending]);

  if (feedback.status === "error") return <p role="alert" className="text-sm text-destructive">{feedback.message}</p>;
  if (feedback.status === "confirmed") return <p role="status" className="text-sm">
    Signing request confirmed. <Link className="font-medium underline" href={agreementPath(feedback.agreementId)}>Open signing request</Link>
  </p>;
  if (feedback.status !== "uncertain") return null;

  return <div className="grid gap-3 rounded-lg border p-4 text-sm">
    <div role="alert" className="space-y-1">
      <p className="font-medium">The signing request could not be confirmed.</p>
      <p>Check the signing request or retry the same submission before making changes.</p>
      {feedback.rejection ? <p>The latest retry was rejected. {feedback.rejection}</p> : null}
    </div>
    <div className="flex flex-wrap gap-2">
      <Button ref={retryButton} type="button" variant="outline" onClick={retry} disabled={pending}>
        {pending ? "Checking signing request…" : "Retry same signing request"}
      </Button>
      <Button asChild variant="ghost"><Link href={agreementPath(feedback.attempt.agreementId)} prefetch={false}
        target="_blank" rel="noreferrer">Check signing request</Link></Button>
    </div>
  </div>;
}
