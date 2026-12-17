"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { inspectionRepairSubmission, readInspectionRepairReceipt, type InspectionRepairSubmission } from "@/lib/tenancies/condition-inspection";
import { createInspectionRepair } from "./delivery-action";

type Finding = { index: number; label: string };
type Props = { organizationId: string; actorId: string; tenancyId: string; inspectionId: string; findings: Finding[] };
type Attempt = { form: FormData; expected: InspectionRepairSubmission; finding: Finding };
type Feedback = { status: "error"; message: string } | { status: "success"; itemIndex: number }
  | { status: "pending"; attempt: Attempt; retry: boolean }
  | { status: "uncertain"; attempt: Attempt; rejection?: string };

export function InspectionRepairForm(props: Props) {
  return <RepairForm key={`${props.organizationId}/${props.actorId}/${props.tenancyId}/${props.inspectionId}`} {...props} />;
}

function RepairForm({ organizationId, actorId, tenancyId, inspectionId, findings }: Props) {
  const [feedback, setFeedback] = useState<Feedback>();
  const inFlight = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const pending = feedback?.status === "pending";
  const recovering = feedback?.status === "uncertain" || (pending && feedback.retry);
  const attemptedFinding = pending || feedback?.status === "uncertain" ? feedback.attempt.finding : null;
  const waitingForLinkedFinding = feedback?.status === "success" && findings.some((finding) => finding.index === feedback.itemIndex);
  const locked = pending || recovering || waitingForLinkedFinding;
  const options = findings.filter((finding) => feedback?.status !== "success" || finding.index !== feedback.itemIndex);
  const retainedFinding = attemptedFinding && !options.some((finding) => finding.index === attemptedFinding.index)
    ? attemptedFinding : null;
  const visibleOptions = retainedFinding ? [...options, retainedFinding] : options;

  useEffect(() => {
    if (feedback?.status === "uncertain") retryButton.current?.focus();
  }, [feedback]);

  async function submit(attempt: Attempt, retry: boolean) {
    if (inFlight.current) return;
    inFlight.current = true;
    setFeedback({ status: "pending", attempt, retry });
    try {
      const result = await createInspectionRepair(attempt.form);
      if (result?.status === "success" && readInspectionRepairReceipt(result.receipt, attempt.expected)) {
        formRef.current?.reset();
        setFeedback({ status: "success", itemIndex: attempt.expected.itemIndex });
      } else if (result?.status === "error" && typeof result.message === "string") {
        setFeedback(retry ? { status: "uncertain", attempt, rejection: result.message } : result);
      } else {
        setFeedback({ status: "uncertain", attempt });
      }
    } catch {
      setFeedback({ status: "uncertain", attempt });
    } finally {
      inFlight.current = false;
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || inFlight.current) return;
    const form = new FormData(event.currentTarget);
    const expected = inspectionRepairSubmission.safeParse(Object.fromEntries(form));
    const finding = expected.success ? options.find((item) => item.index === expected.data.itemIndex) : null;
    if (!expected.success || !finding) {
      setFeedback({ status: "error", message: "Select an unlinked finding and enter a title and repair description." });
      return;
    }
    form.set("title", expected.data.title);
    form.set("description", expected.data.description);
    void submit({ form, expected: expected.data, finding }, false);
  }

  return <>
    {visibleOptions.length ? <form ref={formRef} method="post" onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="organizationId" value={organizationId} />
      <input type="hidden" name="expectedActorId" value={actorId} />
      <input type="hidden" name="tenancyId" value={tenancyId} />
      <input type="hidden" name="inspectionId" value={inspectionId} />
      <fieldset className="space-y-3" disabled={locked}>
        <div className="space-y-2">
          <Label htmlFor="repair-finding">Finding</Label>
          <NativeSelect id="repair-finding" name="itemIndex" defaultValue="" required>
            <option value="" disabled>Select a finding</option>
            {visibleOptions.map((finding) => <option key={finding.index} value={finding.index}
              disabled={finding.index === retainedFinding?.index}>{finding.label}</option>)}
          </NativeSelect>
        </div>
        <div className="space-y-2">
          <Label htmlFor="inspection-repair-title">Title</Label>
          <Input id="inspection-repair-title" name="title" minLength={3} maxLength={160} required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="inspection-repair-description">Repair instructions</Label>
          <Textarea id="inspection-repair-description" name="description" minLength={10} maxLength={4000} required />
        </div>
        <Button type="submit" disabled={locked}>{pending ? "Creating…" : "Create maintenance request"}</Button>
      </fieldset>
    </form> : null}
    {feedback?.status === "error" ? <p role="alert" className="text-sm text-destructive">{feedback.message}</p> : null}
    {feedback?.status === "success" ? <p role="status" className="text-sm">Maintenance request created.</p> : null}
    {recovering ? <div className="space-y-2">
      <div role="alert" className="text-sm text-destructive">
        <p>The repair request could not be confirmed. Retry the same request.</p>
        {feedback.status === "uncertain" && feedback.rejection ? <p>The latest retry was rejected. {feedback.rejection}</p> : null}
      </div>
      <Button ref={retryButton} type="button" variant="outline" disabled={pending}
        onClick={() => void submit(feedback.attempt, true)}>
        {pending ? "Checking request…" : "Retry same repair request"}
      </Button>
    </div> : null}
  </>;
}
