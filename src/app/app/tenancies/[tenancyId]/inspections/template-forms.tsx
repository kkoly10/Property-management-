"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { initialActionState, type ActionState } from "@/lib/actions/state";
import { inspectionPurposeLabel, type ConditionChecklistTemplate } from "@/lib/tenancies/condition-inspection";
import { conditionTemplateAction } from "./template-actions";

const selectClass = "min-h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm";
type TemplateScope = { organizationId: string; tenancyId: string };
type InspectionOperation = TemplateScope & { inspectionId: string; operationId: string };

function TemplateScopeFields({ organizationId, tenancyId }: TemplateScope) {
  return <>
    <input type="hidden" name="organizationId" value={organizationId} />
    <input type="hidden" name="tenancyId" value={tenancyId} />
  </>;
}

function TemplateResult({ state }: { state: ActionState }) {
  if (!state.message) return null;
  return state.status === "error"
    ? <p role="alert" className="text-sm text-destructive">{state.message}</p>
    : <p role="status" className="text-sm">{state.message}</p>;
}

export function SaveChecklistTemplateForm({ organizationId, tenancyId, inspectionId, operationId, sourceVersion }: InspectionOperation & {
  sourceVersion: number;
}) {
  const [state, action, busy] = useActionState(conditionTemplateAction, initialActionState);
  return <form action={action} className="space-y-3">
    <TemplateScopeFields organizationId={organizationId} tenancyId={tenancyId} />
    <input type="hidden" name="inspectionId" value={inspectionId} />
    <input type="hidden" name="operationId" value={operationId} />
    <input type="hidden" name="sourceVersion" value={sourceVersion} />
    <input type="hidden" name="command" value="save" />
    <fieldset disabled={busy || state.status === "success"} className="flex flex-wrap items-end gap-2">
      <div className="grid gap-2">
        <Label htmlFor="checklist-template-name">Template name</Label>
        <Input id="checklist-template-name" name="name" maxLength={80} required />
      </div>
      <Button type="submit" variant="outline">{busy ? "Saving…" : "Save checklist template"}</Button>
    </fieldset>
    <TemplateResult state={state} />
  </form>;
}

function ArchiveTemplateForm({ organizationId, tenancyId, template }: TemplateScope & { template: ConditionChecklistTemplate }) {
  const [state, action, busy] = useActionState(conditionTemplateAction, initialActionState);
  return <form action={action} className="space-y-2">
    <TemplateScopeFields organizationId={organizationId} tenancyId={tenancyId} />
    <input type="hidden" name="command" value="archive" />
    <input type="hidden" name="templateId" value={template.id} />
    <Button variant="ghost" type="submit" disabled={busy} aria-label={`Archive ${template.name}`}>
      {busy ? "Archiving…" : "Archive"}
    </Button>
    <TemplateResult state={state} />
  </form>;
}

export function ChecklistTemplateDraftForm({ organizationId, tenancyId, inspectionId, operationId, templates }: InspectionOperation & {
  templates: ConditionChecklistTemplate[];
}) {
  const [state, action, busy] = useActionState(conditionTemplateAction, initialActionState);

  return <div className="space-y-4">
    <form action={action} className="space-y-3">
      <TemplateScopeFields organizationId={organizationId} tenancyId={tenancyId} />
      <input type="hidden" name="inspectionId" value={inspectionId} />
      <input type="hidden" name="operationId" value={operationId} />
      <input type="hidden" name="command" value="apply" />
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-2 sm:col-span-2">
          <Label htmlFor="checklist-template">Checklist template</Label>
          <select className={selectClass} id="checklist-template" name="templateId" required defaultValue="">
            <option value="" disabled>Select a template</option>
            {templates.map(template => <option value={template.id} key={template.id}>{template.name} ({template.itemCount} items)</option>)}
          </select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="checklist-template-purpose">Purpose</Label>
          <select className={selectClass} id="checklist-template-purpose" name="purpose">
            {Object.entries(inspectionPurposeLabel).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="checklist-template-date">Observed date</Label>
          <Input id="checklist-template-date" name="observedOn" type="date" required />
        </div>
      </fieldset>
      <TemplateResult state={state} />
      <Button type="submit" disabled={busy}>{busy ? "Creating…" : "Create draft from template"}</Button>
    </form>
    <details>
      <summary className="min-h-11 cursor-pointer text-sm font-medium">Manage templates</summary>
      <p className="text-sm text-muted-foreground">Archiving removes the template from new inspections. Existing drafts keep their items.</p>
      <ul className="divide-y">
        {templates.map(template => <li className="flex items-center justify-between gap-3 py-2" key={template.id}>
          <span className="break-words text-sm">{template.name}</span>
          <ArchiveTemplateForm organizationId={organizationId} tenancyId={tenancyId} template={template} />
        </li>)}
      </ul>
    </details>
  </div>;
}
