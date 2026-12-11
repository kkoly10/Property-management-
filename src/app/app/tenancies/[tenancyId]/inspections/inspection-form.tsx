"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { inspectionConditionLabel, inspectionPurposeLabel, readInspectionSaveReceipt, type InspectionDetail } from "@/lib/tenancies/condition-inspection";
import { saveInspectionAction, type InspectionSaveResult } from "./actions";

const fieldClass = "min-h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm";
type Item = InspectionDetail["checklist"][number] & { key: number };
type Attempt = { form: FormData; id: string; expectedVersion: number; finalize: boolean; href: string };
type Feedback = { status: "idle" }
  | { status: "error"; message: string }
  | { status: "uncertain"; attempt: Attempt; rejection?: string }
  | { status: "confirmed"; href: string };

export function InspectionForm({ organizationId, actorId, tenancyId, id, operationId, inspection }: {
  organizationId: string;
  actorId: string;
  tenancyId: string;
  id: string;
  operationId: string;
  inspection: InspectionDetail | null;
}) {
  const router = useRouter();
  const [items, setItems] = useState<Item[]>(() => inspection?.checklist.map((item, index) => ({ ...item, key: index }))
    ?? [{ key: 0, label: "", condition: "not_assessed", notes: "" }]);
  const nextKey = useRef(items.length);
  const [purpose, setPurpose] = useState(inspection?.purpose ?? "move_in");
  const [observedOn, setObservedOn] = useState(inspection?.observedOn ?? "");
  const [notes, setNotes] = useState(inspection?.notes ?? "");
  const [feedback, setFeedback] = useState<Feedback>({ status: "idle" });
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const locked = pending || feedback.status === "uncertain" || feedback.status === "confirmed";
  const expectedVersion = inspection?.version ?? 0;

  useEffect(() => {
    if (feedback.status === "uncertain" && !pending) retryButton.current?.focus();
  }, [feedback, pending]);

  async function submit(attempt: Attempt, retry = false) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    if (!retry) setFeedback({ status: "idle" });
    let result: InspectionSaveResult | undefined;
    try {
      result = await saveInspectionAction(attempt.form);
    } catch {
      // The server may have committed before the response was lost.
    } finally {
      inFlight.current = false;
      setPending(false);
    }
    if (result?.status === "success" && readInspectionSaveReceipt(result.receipt, attempt)) {
      setFeedback({ status: "confirmed", href: attempt.href });
      if (`${window.location.pathname}${window.location.search}` === attempt.href) router.refresh();
      else router.push(attempt.href);
    } else if (result?.status === "error" && typeof result.message === "string") {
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
    void submit({ form, id, expectedVersion, finalize: form.get("command") === "finalize",
      href: `/app/tenancies/${tenancyId}/inspections?inspection=${id}` });
  }

  function updateItem(key: number, changes: Partial<Item>) {
    setItems(previous => previous.map(item => item.key === key ? { ...item, ...changes } : item));
  }

  function addItem() {
    const key = nextKey.current++;
    setItems(previous => [...previous, { key, label: "", condition: "not_assessed", notes: "" }]);
  }

  return <form method="post" onSubmit={onSubmit} className="space-y-4">
    <input name="organizationId" type="hidden" value={organizationId} />
    <input name="expectedActorId" type="hidden" value={actorId} />
    <input name="tenancyId" type="hidden" value={tenancyId} />
    <input name="id" type="hidden" value={id} />
    <input name="operationId" type="hidden" value={operationId} />
    <input name="expectedVersion" type="hidden" value={expectedVersion} />
    <fieldset disabled={locked} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-2"><Label htmlFor="inspection-purpose">Purpose</Label>
          <select className={fieldClass} id="inspection-purpose" name="purpose" value={purpose} onChange={event => setPurpose(event.currentTarget.value as typeof purpose)}>
            {Object.entries(inspectionPurposeLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div className="grid gap-2"><Label htmlFor="inspection-date">Observed date</Label>
          <Input id="inspection-date" name="observedOn" type="date" value={observedOn} onChange={event => setObservedOn(event.currentTarget.value)} required />
        </div>
      </div>
      {items.map((item, index) => <fieldset key={item.key} className="space-y-3 rounded-md border p-3">
        <legend className="px-1 text-sm font-medium">Checklist item {index + 1}</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-2"><Label htmlFor={`item-label-${item.key}`}>Room or item</Label>
            <Input id={`item-label-${item.key}`} name="itemLabel" value={item.label}
              onChange={event => updateItem(item.key, { label: event.currentTarget.value })} maxLength={120} required />
          </div>
          <div className="grid gap-2"><Label htmlFor={`item-condition-${item.key}`}>Condition</Label>
            <select className={fieldClass} id={`item-condition-${item.key}`} name="itemCondition" value={item.condition}
              onChange={event => updateItem(item.key, { condition: event.currentTarget.value as Item["condition"] })}>
              {Object.entries(inspectionConditionLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
        </div>
        <div className="grid gap-2"><Label htmlFor={`item-notes-${item.key}`}>Item notes</Label>
          <textarea className={fieldClass} id={`item-notes-${item.key}`} name="itemNotes" value={item.notes}
            onChange={event => updateItem(item.key, { notes: event.currentTarget.value })} maxLength={500} />
        </div>
        {items.length > 1 ? <Button type="button" variant="ghost" aria-label={`Remove checklist item ${index + 1}`}
          onClick={() => setItems(previous => previous.filter(entry => entry.key !== item.key))}>Remove item</Button> : null}
      </fieldset>)}
      {items.length < 30 ? <Button type="button" variant="outline" onClick={addItem}>Add checklist item</Button> : null}
      <div className="grid gap-2"><Label htmlFor="inspection-notes">Inspection notes</Label>
        <textarea className={fieldClass} id="inspection-notes" name="notes" value={notes}
          onChange={event => setNotes(event.currentTarget.value)} maxLength={2000} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button name="command" value="draft" type="submit">Save draft</Button>
        {inspection ? <Button name="command" value="finalize" type="submit" variant="outline">Finalize inspection</Button> : null}
      </div>
      {inspection ? <p className="text-sm text-muted-foreground">Finalizing locks the checklist and observations.</p> : null}
    </fieldset>
    {pending && feedback.status === "idle" ? <p role="status" className="text-sm">Saving inspection…</p> : null}
    {feedback.status === "error" ? <p role="alert" className="text-sm text-destructive">{feedback.message}</p> : null}
    {feedback.status === "confirmed" ? <p role="status" className="text-sm">
      Inspection save confirmed. <Link className="underline underline-offset-4" href={feedback.href}>Open saved inspection</Link>
    </p> : null}
    {feedback.status === "uncertain" ? <div className="space-y-3 rounded-lg border p-4 text-sm">
      <div role="alert" className="space-y-1">
        <p className="font-medium">The inspection save could not be confirmed.</p>
        <p>Check the saved inspection or retry the same submission. Keep this tab open to retain your submission.</p>
        {feedback.rejection ? <p>The latest retry was rejected. {feedback.rejection}</p> : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button ref={retryButton} type="button" variant="outline" onClick={() => void submit(feedback.attempt, true)} disabled={pending}>
          {pending ? "Checking inspection save…" : "Retry same inspection save"}
        </Button>
        <Button asChild variant="ghost"><Link href={feedback.attempt.href} prefetch={false} target="_blank" rel="noreferrer">
          Check saved inspection
        </Link></Button>
      </div>
    </div> : null}
  </form>;
}
