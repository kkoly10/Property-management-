"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { visitAction, visitLabels, type VisitAction } from "@/lib/operations/work-order-visits";

const actionLabels: Record<VisitAction, string> = {
  no_show: "Record vendor no-show",
  reschedule: "Reschedule visit",
  parts_delay: "Record parts delay",
  resume_after_parts: "Record repair resumption",
};

export function WorkOrderVisitForm({ organizationId, workOrderId, version, actions }: {
  organizationId: string;
  workOrderId: string;
  version: number;
  actions: [VisitAction, ...VisitAction[]];
}) {
  const router = useRouter();
  const [action, setAction] = useState<VisitAction>(actions[0]);
  const [reason, setReason] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const operation = useRef<string | null>(null);
  const formPending = useRef(false);
  const disabled = busy || uncertain || saved;

  async function submit() {
    if (formPending.current || saved) return;
    const scheduledStart = action === "reschedule" ? new Date(start) : null;
    const scheduledEnd = action === "reschedule" ? new Date(end) : null;
    if (scheduledStart && scheduledEnd && (!Number.isFinite(scheduledStart.getTime()) || scheduledEnd <= scheduledStart || !Number.isFinite(scheduledEnd.getTime()))) {
      setError("Choose a visit end after the start.");
      return;
    }
    formPending.current = true;
    setBusy(true);
    setError("");
    operation.current ??= crypto.randomUUID();
    try {
      const response = await fetch(`/api/v1/work-orders/${workOrderId}/visits`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, expectedVersion: version, operationId: operation.current, action, reason,
          scheduledStart: scheduledStart?.toISOString() ?? null, scheduledEnd: scheduledEnd?.toISOString() ?? null }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.eventId) {
        const unknown = response.status >= 500 || response.ok;
        if (!unknown) operation.current = null;
        setUncertain(unknown);
        setError(body?.error ?? "The visit update could not be confirmed.");
        return;
      }
      setUncertain(false);
      setSaved(true);
      router.refresh();
    } catch {
      setUncertain(true);
      setError("The visit update could not be confirmed. Retry the same update.");
    } finally {
      formPending.current = false;
      setBusy(false);
    }
  }

  return (
    <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <Label htmlFor="work-visit-action">Update to record</Label>
      <NativeSelect id="work-visit-action" value={action} disabled={disabled}
        onChange={(event) => setAction(visitAction.parse(event.target.value))}>
        {actions.map((choice) => <option key={choice} value={choice}>{actionLabels[choice]}</option>)}
      </NativeSelect>
      {action === "reschedule" ? (
        <fieldset className="grid gap-3 sm:grid-cols-2" disabled={disabled}>
          <legend className="mb-2 text-sm text-muted-foreground">Replacement window in this device’s time zone</legend>
          <div className="space-y-2"><Label htmlFor="visit-window-start">Starts</Label><Input id="visit-window-start" type="datetime-local" value={start} onChange={(event) => setStart(event.target.value)} required /></div>
          <div className="space-y-2"><Label htmlFor="visit-window-end">Ends</Label><Input id="visit-window-end" type="datetime-local" value={end} onChange={(event) => setEnd(event.target.value)} required /></div>
        </fieldset>
      ) : null}
      <div className="space-y-2">
        <Label htmlFor="work-visit-reason">Internal reason</Label>
        <Textarea id="work-visit-reason" disabled={disabled} value={reason} onChange={(event) => setReason(event.target.value)} minLength={3} maxLength={500} required />
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {saved ? <p role="status" className="text-sm">{visitLabels[action]} recorded.</p> : (
        <Button type="submit" disabled={busy}>{busy ? "Saving…" : uncertain ? "Retry same update" : "Record visit update"}</Button>
      )}
    </form>
  );
}
