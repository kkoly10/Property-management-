"use client";

import { useActionState, useEffect, useState } from "react";
import { ScopedOptionPicker, useScopedOptionPage } from "@/components/crecy/scoped-source-picker";
import { Button } from "@/components/ui/button";
import { initialActionState } from "@/lib/actions/state";
import { parseInspectionEvidenceOptionsPage, type InspectionEvidenceOption, type InspectionEvidenceOptionsPage } from "@/lib/validation/inspection-evidence-options";
import { attachInspectionEvidence } from "./delivery-action";

type InspectionScope = {
  organizationId: string;
  tenancyId: string;
  inspectionId: string;
};
type EvidencePickerProps = InspectionScope & {
  initialPage: InspectionEvidenceOptionsPage | null;
  initialQuery: string;
  requestedVersion?: string;
  invalidSelection?: boolean;
};

function versionId(file: InspectionEvidenceOption) { return file.versionId; }

function updateEvidenceUrl(query: string, selectedId: string) {
  const url = new URL(window.location.href);
  if (query) url.searchParams.set("evidence", query);
  else url.searchParams.delete("evidence");
  if (selectedId) url.searchParams.set("evidenceVersion", selectedId);
  else url.searchParams.delete("evidenceVersion");
  window.history.replaceState(null, "", url);
}

export function InspectionEvidenceForm({ linkedCount, ...picker }: EvidencePickerProps & { linkedCount: number }) {
  const [state, action, pending] = useActionState(attachInspectionEvidence, initialActionState);
  useEffect(() => {
    if (state.status !== "success") return;
    const url = new URL(window.location.href);
    if (url.searchParams.has("evidenceVersion")) updateEvidenceUrl(url.searchParams.get("evidence") ?? "", "");
  }, [state]);
  return <form action={action} className="space-y-3">
    <input type="hidden" name="organizationId" value={picker.organizationId} />
    <input type="hidden" name="tenancyId" value={picker.tenancyId} />
    <input type="hidden" name="inspectionId" value={picker.inspectionId} />
    <InspectionEvidencePicker key={`${linkedCount}/${picker.initialQuery}/${picker.requestedVersion ?? ""}`} {...picker} pending={pending} />
    {state.message ? <p role={state.status === "error" ? "alert" : "status"} className="text-sm">{state.message}</p> : null}
  </form>;
}

function InspectionEvidencePicker({ organizationId, tenancyId, inspectionId, initialPage,
  initialQuery, requestedVersion, invalidSelection, pending }: EvidencePickerProps & { pending: boolean }) {
  const source = useScopedOptionPage(initialPage, versionId, initialQuery);
  const [selectedId, setSelectedId] = useState(requestedVersion ?? "");
  const [invalid, setInvalid] = useState(Boolean(invalidSelection));
  const selected = source.failed ? null : source.options.find((file) => file.versionId === selectedId);
  const blocked = source.page?.scopeUnavailable;
  const unavailable = !blocked && (invalid || (selectedId && !selected && source.page && !source.loading && !source.failed));

  function browse(query: string, afterId?: string) {
    const input = { query, afterId, selectedId: selectedId || undefined };
    updateEvidenceUrl(query, selectedId);
    void source.load(input, async (signal) => {
      const response = await fetch(`/api/v1/tenancies/${tenancyId}/inspections/${inspectionId}/evidence-options`, {
        method: "POST", headers: { "content-type": "application/json" }, signal, body: JSON.stringify({ organizationId, ...input }),
      });
      return response.ok ? parseInspectionEvidenceOptionsPage(await response.json()) : null;
    });
  }

  return <>
    {unavailable ? <p role="status" className="text-sm">The selected evidence version is unavailable. Choose a scanned version.</p> : null}
    <ScopedOptionPicker id="inspection-evidence" name="versionId" label="Scanned version" placeholder="Select evidence"
      itemLabel={(file) => `${file.title} · version ${file.version} · ${file.filename}`} optionId={versionId}
      source={source} value={selected?.versionId ?? ""} disabled={pending} onBrowse={browse}
      awaiting={blocked ? "Evidence cannot be attached to this inspection. Reopen the report to check its status." : undefined}
      emptyMessage="No matching scanned versions." onSelect={(id) => {
        setSelectedId(id);
        setInvalid(false);
        updateEvidenceUrl(source.query, id);
      }} />
    {!blocked ? <p className="text-xs text-muted-foreground">Search by title or filename.</p> : null}
    <Button type="submit" disabled={pending || source.loading || !selected}>{pending ? "Attaching…" : "Attach evidence"}</Button>
  </>;
}
