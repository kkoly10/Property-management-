"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { recordFollowUpAction } from "@/lib/operations/follow-up-action";
import {
  confirmsFollowUpSave, followUpAnchor, followUpDetail, parseFollowUpSubmission, waitingReasons,
  type FollowUpKind, type FollowUpSubmission,
} from "@/lib/operations/follow-up-contract";

type Attempt = { form: FormData; submission: FollowUpSubmission };
type Feedback =
  | { status: "idle" }
  | { status: "rejected"; message: string }
  | { status: "unconfirmed"; attempt: Attempt; refusal?: string }
  | { status: "confirmed" };

export function FollowUpForm({ detail, actorId, organizationId, kind, resourceId, requestId }: {
  detail: z.infer<typeof followUpDetail>;
  actorId: string | null;
  organizationId: string;
  kind: FollowUpKind;
  resourceId: string;
  requestId?: string;
}) {
  const router = useRouter();
  const [feedback, setFeedback] = useState<Feedback>({ status: "idle" });
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const locked = !actorId || pending || feedback.status === "unconfirmed" || feedback.status === "confirmed";

  function contextMatches(submission: FollowUpSubmission) {
    return submission.expectedActorId === actorId && submission.organizationId === organizationId
      && submission.kind === kind && submission.resourceId === resourceId;
  }

  async function save(attempt: Attempt, retry: boolean) {
    if (inFlight.current || !contextMatches(attempt.submission)) return;
    inFlight.current = true;
    setPending(true);
    if (!retry) setFeedback({ status: "idle" });
    try {
      const result = await recordFollowUpAction(attempt.form);
      if (result.status === "confirmed" && confirmsFollowUpSave(result.receipt, attempt.submission)) {
        setFeedback({ status: "confirmed" });
        router.refresh();
      } else if (result.status === "rejected") {
        setFeedback(retry ? { status: "unconfirmed", attempt, refusal: result.message } : result);
      } else {
        setFeedback({ status: "unconfirmed", attempt });
      }
    } catch {
      setFeedback({ status: "unconfirmed", attempt });
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || inFlight.current) return;
    const form = new FormData(event.currentTarget);
    form.set("operationId", crypto.randomUUID());
    const parsed = parseFollowUpSubmission(form);
    if (!parsed.success) {
      setFeedback({ status: "rejected", message: "Check the date and reopen the case if needed." });
      return;
    }
    void save({ form, submission: parsed.data }, false);
  }

  return (
    <form method="post" onSubmit={submit} className="space-y-4">
      <input type="hidden" name="organizationId" value={organizationId} />
      <input type="hidden" name="expectedActorId" value={actorId ?? ""} />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="resourceId" value={resourceId} />
      {requestId ? <input type="hidden" name="requestId" value={requestId} /> : null}
      <input type="hidden" name="expectedRevision" value={detail.revision} />
      {detail.assignmentEnded ? <p className="text-sm text-muted-foreground">The previous assignee no longer has access. Choose a new assignee.</p> : null}
      {!actorId && feedback.status !== "unconfirmed" ? (
        <p role="status" className="text-sm text-muted-foreground">Sign in again and reopen this case to save a follow-up.</p>
      ) : null}
      <fieldset className="space-y-4" disabled={locked}>
        <div className="space-y-2">
          <Label htmlFor="follow-up-assignee">Responsible teammate</Label>
          <NativeSelect id="follow-up-assignee" name="assignee" defaultValue={detail.assigneeMembershipId ?? ""}>
            <option value="">Unassigned</option>
            {detail.candidates.map((member) => (
              <option key={member.membershipId} value={member.membershipId}>
                {member.isCurrentUser ? "Me" : member.label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-2">
          <Label htmlFor="follow-up-date">Follow-up date</Label>
          <Input id="follow-up-date" type="date" name="dueOn" min="1900-01-01" max="2199-12-31" defaultValue={detail.dueOn ?? ""} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="follow-up-waiting">Waiting for</Label>
          <NativeSelect id="follow-up-waiting" name="waiting" defaultValue={detail.waitingReason ?? ""}>
            <option value="">No dependency</option>
            {Object.entries(waitingReasons).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </NativeSelect>
        </div>
        {feedback.status !== "unconfirmed" ? <Button size="sm" type="submit">{pending ? "Saving…" : "Save follow-up"}</Button> : null}
      </fieldset>
      {feedback.status === "rejected" ? <p role="alert" className="text-sm text-destructive">{feedback.message}</p> : null}
      {feedback.status === "confirmed" ? <p role="status" className="text-sm text-muted-foreground">Follow-up saved.</p> : null}
      {feedback.status === "unconfirmed" ? (
        <div className="space-y-3 rounded-lg border p-3 text-sm">
          <div role="alert">
            <p className="font-medium">The follow-up could not be confirmed.</p>
            <p>Check this case or retry the same follow-up to recover its result.</p>
            {feedback.refusal ? <p>{feedback.refusal}</p> : null}
            {!contextMatches(feedback.attempt.submission) ? <p>Return to the original account and workspace to retry this follow-up.</p> : null}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" type="button" variant="outline" disabled={pending || !contextMatches(feedback.attempt.submission)}
              onClick={() => void save(feedback.attempt, true)}>
              {pending ? "Checking follow-up…" : "Retry same follow-up"}
            </Button>
            <Button size="sm" variant="ghost" asChild>
              <a href={`#${followUpAnchor(feedback.attempt.submission.resourceId)}`} target="_blank" rel="noopener noreferrer">Check this follow-up</a>
            </Button>
          </div>
        </div>
      ) : null}
    </form>
  );
}
