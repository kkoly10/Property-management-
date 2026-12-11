"use client";

import { Button } from "@/components/ui/button";
import { saveAssistedImportStage } from "./actions";
import { assistedImplementationPath } from "./possession-navigation";
import { ActionReceiptFeedback, useActionReceipt } from "@/components/crecy/action-receipt-feedback";

const copy = {
  held: { label: "Hold for owner review", retryLabel: "Retry the same hold", confirm: "Hold this exact validation and source before committing." },
  approved: { label: "Approve for import commit", retryLabel: "Retry the same approval", confirm: "I reviewed this validation and its source for a separate import commit." },
  canceled: { label: "Cancel staged import", retryLabel: "Retry the same cancellation", confirm: "Cancel this uncommitted job and keep its validation and review history." },
} as const;

export function ImportStageForm({ organizationId, actorId, assessmentId, importJobId, operationKey, proofHash, version, nextState }: {
  organizationId: string; actorId: string; assessmentId: string; importJobId: string; operationKey: string;
  proofHash: string; version: number; nextState: keyof typeof copy;
}) {
  const scope = `${organizationId}/${actorId}/${assessmentId}/${importJobId}/${nextState}/${version}/${proofHash}`;
  const stage = useActionReceipt(scope, `${assistedImplementationPath}?importJob=${importJobId}`, saveAssistedImportStage);
  const { label, retryLabel, confirm } = copy[nextState];
  return (
    <form method="post" onSubmit={stage.onSubmit} className="space-y-3">
      <input type="hidden" name="organizationId" value={organizationId} />
      <input type="hidden" name="expectedActorId" value={actorId} />
      <input type="hidden" name="assessmentId" value={assessmentId} />
      <input type="hidden" name="importJobId" value={importJobId} />
      <input type="hidden" name="operationKey" value={operationKey} />
      <input type="hidden" name="proofHash" value={proofHash} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="state" value={nextState} />
      <label className="flex min-h-10 items-center gap-3 text-sm">
        <input key={scope} required type="checkbox" name="confirmed" disabled={stage.locked} className="size-4 shrink-0 accent-primary" />
        {confirm}
      </label>
      <Button type="submit" disabled={stage.locked} variant={nextState === "canceled" ? "outline" : "default"}>
        {stage.pending && stage.feedback?.status !== "uncertain" ? "Recording…" : label}
      </Button>
      <ActionReceiptFeedback {...stage} uncertainMessage="We couldn’t confirm the import stage." retryLabel={retryLabel} />
    </form>
  );
}
