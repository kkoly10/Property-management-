"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { saveAssistedImportStage } from "./actions";

const copy = {
  held: { label: "Hold for owner review", retryLabel: "Retry the same hold", confirm: "Hold this exact validation and source before committing." },
  approved: { label: "Approve for import commit", retryLabel: "Retry the same approval", confirm: "I reviewed this validation and its source for a separate import commit." },
  canceled: { label: "Cancel staged import", retryLabel: "Retry the same cancellation", confirm: "Cancel this uncommitted job and keep its validation and review history." },
} as const;

export function ImportStageForm({ organizationId, assessmentId, importJobId, operationKey, proofHash, version, nextState }: {
  organizationId: string; assessmentId: string; importJobId: string; operationKey: string;
  proofHash: string; version: number; nextState: keyof typeof copy;
}) {
  const [state, action, pending] = useActionState(saveAssistedImportStage, { error: "" });
  const saved = state.retry;
  const retry = saved?.organizationId === organizationId && saved.assessmentId === assessmentId
    && saved.importJobId === importJobId && saved.state === nextState ? saved : undefined;
  const { label, retryLabel, confirm } = copy[nextState];
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="organizationId" value={organizationId} />
      <input type="hidden" name="assessmentId" value={assessmentId} />
      <input type="hidden" name="importJobId" value={importJobId} />
      <input type="hidden" name="operationKey" value={retry?.operationKey ?? operationKey} />
      <input type="hidden" name="proofHash" value={retry?.proofHash ?? proofHash} />
      <input type="hidden" name="version" value={retry?.version ?? version} />
      <input type="hidden" name="state" value={nextState} />
      {retry ? <input type="hidden" name="confirmed" value={retry.confirmed} /> : <label className="flex min-h-10 items-center gap-3 text-sm">
        <input required type="checkbox" name="confirmed" className="size-4 shrink-0 accent-primary" />
        {confirm}
      </label>}
      {state.error && (!saved || retry) ? <p role="alert" className="text-sm text-destructive">{state.error}</p> : null}
      <Button type="submit" disabled={pending} variant={nextState === "canceled" ? "outline" : "default"}>
        {pending ? "Recording…" : retry ? retryLabel : label}
      </Button>
    </form>
  );
}
