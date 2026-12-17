"use client";

import { useActionState, useId, useState } from "react";
import { ScopedOptionPicker, useScopedOptionPage } from "@/components/crecy/scoped-source-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { parseManagementAgreementOptionsPage, type ManagementAgreementOption, type ManagementAgreementOptionsPage,
  type ManagementAgreementOptionsScope } from "@/lib/validation/management-agreement-options";
import { saveManagementAgreementEvidence } from "./actions";
import { updateEvidencePickerUrl, type EvidencePickerState } from "./evidence-picker-state";

type Interest = { id: string; startsOn: string; endsOn: string | null };
type Scope = ManagementAgreementOptionsScope & { recordId: string; operationId: string; revision: number };
function optionId(item: ManagementAgreementOption) { return item.id; }

export function ManagementAgreementEvidenceForm({ scope, action, initialPage = null, pickerState, interests = [], reviewId }: {
  scope: Scope;
  action: "recorded" | "replaced" | "withdrawn";
  initialPage?: ManagementAgreementOptionsPage | null;
  pickerState?: EvidencePickerState;
  interests?: Interest[];
  reviewId?: string;
}) {
  const [feedback, submit, pending] = useActionState(saveManagementAgreementEvidence, { error: "" });
  const source = useScopedOptionPage(initialPage, optionId, pickerState?.query);
  const [selectedId, setSelectedId] = useState(pickerState?.selectedId ?? "");
  const [afterId, setAfterId] = useState(pickerState?.afterId);
  const [invalidSelection, setInvalidSelection] = useState(pickerState?.invalidSelection ?? false);
  const id = useId();
  const selected = source.failed ? null : source.options.find((choice) => choice.id === selectedId);
  const unavailable = invalidSelection || (selectedId && !selected && source.page && !source.loading && !source.failed);
  const withdrawal = action === "withdrawn";
  const disabled = pending || (!withdrawal && (source.loading || !selected || interests.length === 0));
  const label = action === "recorded" ? "Record reviewed agreement" : withdrawal ? "Withdraw this review" : "Record replacement evidence";

  function browse(query: string, cursor?: string) {
    if (action === "withdrawn") return;
    const input = { query, afterId: cursor, selectedId: selectedId || undefined };
    setAfterId(cursor);
    updateEvidencePickerUrl(input, action, reviewId);
    void source.load(input, async (signal) => {
      const { organizationId, propertyId, ownerId, bookId } = scope;
      const response = await fetch(`/api/v1/owners/${ownerId}/management-agreements/evidence-options`, {
        method: "POST", headers: { "content-type": "application/json" }, signal,
        body: JSON.stringify({ organizationId, propertyId, bookId, ...input }),
      });
      return response.ok ? parseManagementAgreementOptionsPage(await response.json()) : null;
    });
  }

  return <form className="space-y-4" action={submit}>
    {Object.entries(scope).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
    <input type="hidden" name="action" value={action} />
    <fieldset disabled={pending} className="min-w-0 space-y-4">
      {!withdrawal ? <>
        <input type="hidden" name="file" value={selected ? `${selected.id}:${selected.sha256}` : ""} />
        {unavailable ? <p role="status" className="text-sm">The selected PDF version is unavailable. Choose the current scanned version.</p> : null}
        <ScopedOptionPicker id={`${id}-file`} label="Signed agreement PDF" placeholder="Choose a scanned PDF"
          source={source} value={selected?.id ?? ""} optionId={optionId}
          itemLabel={(file) => `${file.title} · ${file.filename} · SHA-256 ${file.sha256.slice(0, 12)}…`}
          onBrowse={browse} emptyMessage={selected ? "No PDFs match this search. Your selected version is still shown." : "No clean matching PDF is available."} onSelect={(versionId) => {
            setSelectedId(versionId);
            setInvalidSelection(false);
            updateEvidencePickerUrl({ query: source.query, afterId, selectedId: versionId }, action, reviewId);
          }} />
        <p className="text-xs text-muted-foreground">Search by title or filename.</p>
        {selected ? <a className="inline-block text-sm underline" href={`/api/v1/documents/${selected.documentId}/download?versionId=${selected.id}`}>Review this exact PDF</a> : null}
        {!interests.length ? <p className="text-sm text-muted-foreground">An ownership interest is required for a new review.</p> : null}
        <div className="space-y-2"><Label htmlFor={`${id}-interest`}>Owner’s property interest</Label>
          <NativeSelect id={`${id}-interest`} required name="interestId" defaultValue={interests.length === 1 ? interests[0].id : ""}>
            <option value="">Choose the effective ownership period</option>
            {interests.map((interest) => <option key={interest.id} value={interest.id}>{interest.startsOn} to {interest.endsOn ?? "ongoing"}</option>)}
          </NativeSelect>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-2"><Label htmlFor={`${id}-signed`}>Signed on</Label><Input id={`${id}-signed`} name="signedOn" type="date" required /></div>
          <div className="space-y-2"><Label htmlFor={`${id}-start`}>Effective from</Label><Input id={`${id}-start`} name="startsOn" type="date" required /></div>
          <div className="space-y-2"><Label htmlFor={`${id}-end`}>Effective through</Label><Input id={`${id}-end`} name="endsOn" type="date" /></div>
        </div>
        <label className="flex gap-2 text-sm leading-relaxed"><input key={selected?.id} type="checkbox" name="confirmed" className="mt-1 size-4 shrink-0" required />
          I reviewed this exact PDF. It was signed outside Crecy by the parties shown for this property, and the recorded dates match it.
        </label>
      </> : null}
      {action !== "recorded" ? <div className="space-y-2"><Label htmlFor={`${id}-reason`}>Reason</Label>
        <Textarea id={`${id}-reason`} name="reason" minLength={8} maxLength={300} required />
      </div> : null}
      <Button type="submit" variant={withdrawal ? "outline" : "default"} disabled={disabled}>
        {pending ? "Saving review…" : label}
      </Button>
    </fieldset>
    {feedback.error ? <p role="alert" className="text-sm text-destructive">{feedback.error}</p> : null}
  </form>;
}
