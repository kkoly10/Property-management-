"use client";

import { useActionState, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { saveManagementAgreementEvidence } from "./actions";

type DocumentChoice = { id: string; documentId: string; title: string; filename: string; sha256: string };
type Interest = { id: string; startsOn: string; endsOn: string | null };
type Scope = { organizationId: string; propertyId: string; ownerId: string; bookId: string; recordId: string; operationId: string; revision: number };

export function ManagementAgreementEvidenceForm({ scope, action, documents = [], interests = [] }: {
  scope: Scope;
  action: "recorded" | "replaced" | "withdrawn";
  documents?: DocumentChoice[];
  interests?: Interest[];
}) {
  const [feedback, submit, pending] = useActionState(saveManagementAgreementEvidence, { error: "" });
  const [selectedId, setSelectedId] = useState("");
  const id = useId();
  const selected = documents.find((choice) => choice.id === selectedId);
  const withdrawal = action === "withdrawn";
  const disabled = pending || (!withdrawal && (documents.length === 0 || interests.length === 0));
  const label = action === "recorded" ? "Record reviewed agreement" : withdrawal ? "Withdraw this review" : "Record replacement evidence";

  return <form className="space-y-4" action={submit}>
    {Object.entries(scope).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
    <input type="hidden" name="action" value={action} />
    <fieldset disabled={disabled} className="space-y-4">
      {!withdrawal ? <>
        <input type="hidden" name="file" value={selected ? `${selected.id}:${selected.sha256}` : ""} />
        <div className="space-y-2"><Label htmlFor={`${id}-file`}>Signed agreement PDF</Label>
          <NativeSelect id={`${id}-file`} required value={selectedId} onChange={(event) => setSelectedId(event.target.value)}>
            <option value="">Choose a scanned PDF</option>
            {documents.map((document) => <option key={document.id} value={document.id}>{document.title} · {document.filename}</option>)}
          </NativeSelect>
          {selected ? <a className="inline-block text-sm underline" href={`/api/v1/documents/${selected.documentId}/download?versionId=${selected.id}`}>Review this exact PDF</a> : null}
        </div>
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
        <label className="flex gap-2 text-sm leading-relaxed"><input key={selectedId} type="checkbox" name="confirmed" className="mt-1 size-4 shrink-0" required />
          I reviewed this exact PDF. It was signed outside Crecy by the parties shown for this property, and the recorded dates match it.
        </label>
      </> : null}
      {action !== "recorded" ? <div className="space-y-2"><Label htmlFor={`${id}-reason`}>Reason</Label>
        <Textarea id={`${id}-reason`} name="reason" minLength={8} maxLength={300} required />
      </div> : null}
      <Button type="submit" variant={withdrawal ? "outline" : "default"} disabled={disabled || (!withdrawal && !selected)}>
        {pending ? "Saving review…" : label}
      </Button>
    </fieldset>
    {feedback.error ? <p role="alert" className="text-sm text-destructive">{feedback.error}</p> : null}
  </form>;
}
