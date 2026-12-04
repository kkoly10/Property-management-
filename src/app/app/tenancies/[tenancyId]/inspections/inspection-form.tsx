"use client";

import { useActionState, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { initialActionState } from "@/lib/actions/state";
import { inspectionConditionLabel, inspectionPurposeLabel, type InspectionDetail } from "@/lib/tenancies/condition-inspection";
import { saveInspectionAction } from "./actions";

const fieldClass = "min-h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm";
type Item = InspectionDetail["checklist"][number] & { key: number };

export function InspectionForm({ organizationId, tenancyId, id, operationId, inspection }: {
  organizationId: string;
  tenancyId: string;
  id: string;
  operationId: string;
  inspection: InspectionDetail | null;
}) {
  const [items, setItems] = useState<Item[]>(() => inspection?.checklist.map((item, index) => ({ ...item, key: index }))
    ?? [{ key: 0, label: "", condition: "not_assessed", notes: "" }]);
  const nextKey = useRef(items.length);
  const [purpose, setPurpose] = useState(inspection?.purpose ?? "move_in");
  const [observedOn, setObservedOn] = useState(inspection?.observedOn ?? "");
  const [notes, setNotes] = useState(inspection?.notes ?? "");
  const [result, action, busy] = useActionState(saveInspectionAction, initialActionState);

  function updateItem(key: number, changes: Partial<Item>) {
    setItems(previous => previous.map(item => item.key === key ? { ...item, ...changes } : item));
  }

  function addItem() {
    const key = nextKey.current++;
    setItems(previous => [...previous, { key, label: "", condition: "not_assessed", notes: "" }]);
  }

  return <form action={action} className="space-y-4">
    <input name="organizationId" type="hidden" value={organizationId} />
    <input name="tenancyId" type="hidden" value={tenancyId} />
    <input name="id" type="hidden" value={id} />
    <input name="operationId" type="hidden" value={operationId} />
    <input name="expectedVersion" type="hidden" value={inspection?.version ?? 0} />
    <fieldset disabled={busy} className="space-y-4">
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
      {result.message ? <p role="alert" className="text-sm text-destructive">{result.message}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button name="command" value="draft" type="submit">{busy ? "Saving…" : "Save draft"}</Button>
        {inspection ? <Button name="command" value="finalize" type="submit" variant="outline">Finalize inspection</Button> : null}
      </div>
      {inspection ? <p className="text-sm text-muted-foreground">Finalizing locks the checklist and observations.</p> : null}
    </fieldset>
  </form>;
}
