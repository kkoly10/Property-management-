"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ScopedOptionPicker, useScopedOptionPage } from "@/components/crecy/scoped-source-picker";
import { Button } from "@/components/ui/button";
import { inspectionEvidenceAttachment, matchesInspectionEvidenceAttachment, type InspectionEvidenceAttachment } from "@/lib/tenancies/condition-inspection";
import { parseInspectionEvidenceOptionsPage, type InspectionEvidenceOption, type InspectionEvidenceOptionsPage } from "@/lib/validation/inspection-evidence-options";
import { attachInspectionEvidence, type InspectionEvidenceResult } from "./delivery-action";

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

type Attempt = { form: FormData; selection: InspectionEvidenceAttachment; location: string };
type Feedback = { status: "idle" }
  | { status: "error"; message: string }
  | { status: "uncertain"; attempt: Attempt; rejection?: string }
  | { status: "confirmed"; selection: InspectionEvidenceAttachment };

function locationKey() {
  return window.location.pathname + window.location.search;
}

function evidenceHref({ tenancyId, inspectionId, versionId }: InspectionEvidenceAttachment) {
  const query = new URLSearchParams({ inspection: inspectionId, evidenceVersion: versionId });
  return `/app/tenancies/${tenancyId}/inspections?${query}#linked-inspection-evidence-${versionId}`;
}

function versionId(file: InspectionEvidenceOption) { return file.versionId; }

function updateEvidenceUrl(query: string, selectedId: string) {
  const url = new URL(window.location.href);
  if (query) url.searchParams.set("evidence", query);
  else url.searchParams.delete("evidence");
  if (selectedId) url.searchParams.set("evidenceVersion", selectedId);
  else url.searchParams.delete("evidenceVersion");
  window.history.replaceState(null, "", url);
}

export function InspectionEvidenceForm({ linkedCount, actorId, ...picker }: EvidencePickerProps & {
  linkedCount: number;
  actorId: string;
}) {
  const router = useRouter();
  const inFlight = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>({ status: "idle" });
  const [linkedVersion, setLinkedVersion] = useState("");
  const locked = pending || feedback.status === "uncertain";

  useEffect(() => {
    if (feedback.status === "uncertain" && !pending) retryButton.current?.focus();
  }, [feedback, pending]);

  async function submit(attempt: Attempt, retry = false) {
    const { selection } = attempt;
    if (inFlight.current || attempt.location !== locationKey() || selection.expectedActorId !== actorId
      || selection.organizationId !== picker.organizationId || selection.tenancyId !== picker.tenancyId
      || selection.inspectionId !== picker.inspectionId) return;
    inFlight.current = true;
    setPending(true);
    if (!retry) setFeedback({ status: "idle" });
    let result: InspectionEvidenceResult | undefined;
    try {
      result = await attachInspectionEvidence(attempt.form);
    } catch {
      // The exact attachment may have committed before the response was lost.
    } finally {
      inFlight.current = false;
      setPending(false);
    }
    if (attempt.location !== locationKey()) return;

    if (result?.status === "success" && matchesInspectionEvidenceAttachment(result.receipt, selection)) {
      setLinkedVersion(selection.versionId);
      setFeedback({ status: "confirmed", selection });
      const query = new URLSearchParams(window.location.search).get("evidence") ?? "";
      updateEvidenceUrl(query, "");
      router.refresh();
    } else if (result?.status === "error" && typeof result.message === "string") {
      setFeedback(retry ? { status: "uncertain", attempt, rejection: result.message } : result);
    } else {
      setFeedback({ status: "uncertain", attempt });
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || inFlight.current) return;
    const form = new FormData(event.currentTarget);
    const parsed = inspectionEvidenceAttachment.safeParse(Object.fromEntries(form));
    if (!parsed.success || parsed.data.versionId === linkedVersion) {
      setFeedback({ status: "error", message: "Select a scanned evidence version." });
      return;
    }
    void submit({ form, selection: parsed.data, location: locationKey() });
  }

  return <form method="post" onSubmit={onSubmit} className="space-y-3">
    <input type="hidden" name="organizationId" value={picker.organizationId} />
    <input type="hidden" name="expectedActorId" value={actorId} />
    <input type="hidden" name="tenancyId" value={picker.tenancyId} />
    <input type="hidden" name="inspectionId" value={picker.inspectionId} />
    <InspectionEvidencePicker key={`${linkedCount}/${picker.initialQuery}/${picker.requestedVersion ?? ""}/${linkedVersion}`}
      {...picker} linkedVersion={linkedVersion} pending={pending} locked={locked} />
    {feedback.status === "confirmed" ? <p role="status" className="text-sm">
      Evidence attached. <a href={evidenceHref(feedback.selection)} className="underline">View linked evidence</a>
    </p> : null}
    {feedback.status === "error" ? <p role="alert" className="text-sm">{feedback.message}</p> : null}
    {feedback.status === "uncertain" ? <div className="space-y-2 rounded-lg border p-3 text-sm">
      <p role="alert">The evidence attachment could not be confirmed.</p>
      {feedback.rejection ? <p role="status">The latest retry was rejected. {feedback.rejection}</p> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button ref={retryButton} type="button" variant="outline" disabled={pending}
          onClick={() => void submit(feedback.attempt, true)}>Retry same attachment</Button>
        <a href={evidenceHref(feedback.attempt.selection)} target="_blank" rel="noreferrer" className="underline">
          Check linked evidence (opens in a new tab)
        </a>
      </div>
    </div> : null}
  </form>;
}

function InspectionEvidencePicker({ organizationId, tenancyId, inspectionId, initialPage,
  initialQuery, requestedVersion, invalidSelection, pending, locked, linkedVersion }: EvidencePickerProps & {
  pending: boolean;
  locked: boolean;
  linkedVersion: string;
}) {
  const source = useScopedOptionPage(initialPage, versionId, initialQuery);
  const [selectedId, setSelectedId] = useState(requestedVersion === linkedVersion ? "" : requestedVersion ?? "");
  const [invalid, setInvalid] = useState(Boolean(invalidSelection));
  const options = source.options.filter((file) => file.versionId !== linkedVersion);
  const selected = source.failed ? null : options.find((file) => file.versionId === selectedId);
  const blocked = source.page?.scopeUnavailable;
  const unavailable = !blocked && (invalid || (selectedId && !selected && source.page && !source.loading && !source.failed));

  function browse(query: string, afterId?: string) {
    if (locked) return;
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
      source={{ ...source, options }} value={selected?.versionId ?? ""} disabled={locked} onBrowse={browse}
      awaiting={blocked ? "Evidence cannot be attached to this inspection. Reopen the report to check its status." : undefined}
      emptyMessage="No matching scanned versions." onSelect={(id) => {
        setSelectedId(id);
        setInvalid(false);
        updateEvidenceUrl(source.query, id);
      }} />
    {!blocked ? <p className="text-xs text-muted-foreground">Search by title or filename.</p> : null}
    <Button type="submit" disabled={locked || source.loading || !selected}>{pending ? "Attaching…" : "Attach evidence"}</Button>
  </>;
}
