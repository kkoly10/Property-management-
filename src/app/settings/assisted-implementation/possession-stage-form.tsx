"use client";

import { Button } from "@/components/ui/button";
import { saveAssistedPossessionStage } from "./actions";
import { possessionRecoveryHref } from "./possession-navigation";
import { ActionReceiptFeedback, useActionReceipt } from "@/components/crecy/action-receipt-feedback";

export function PossessionStageForm({ organizationId, actorId, importJobId, propertyId, possessionAfter, reviewId, proofHash, version, state, operationKey }: {
  organizationId: string;
  actorId: string;
  importJobId: string;
  propertyId: string;
  possessionAfter?: string;
  reviewId: string;
  proofHash: string;
  version: number;
  state: "held" | "released";
  operationKey: string;
}) {
  const scope = `${organizationId}/${actorId}/${importJobId}/${propertyId}/${reviewId}/${version}/${state}/${proofHash}`;
  const stage = useActionReceipt(scope, possessionRecoveryHref(propertyId, importJobId, possessionAfter), saveAssistedPossessionStage);
  const holding = state === "held";
  const label = holding ? "Hold scheduled possession" : "Release possession hold";
  const retryLabel = holding ? "Retry the same hold" : "Retry the same release";
  return <form method="post" onSubmit={stage.onSubmit} className="space-y-2">
    <input type="hidden" name="organizationId" value={organizationId} />
    <input type="hidden" name="expectedActorId" value={actorId} />
    <input type="hidden" name="importJobId" value={importJobId} />
    <input type="hidden" name="propertyId" value={propertyId} />
    {possessionAfter ? <input type="hidden" name="possessionAfter" value={possessionAfter} /> : null}
    <input type="hidden" name="reviewId" value={reviewId} />
    <input type="hidden" name="proofHash" value={proofHash} />
    <input type="hidden" name="version" value={version} />
    <input type="hidden" name="state" value={state} />
    <input type="hidden" name="operationKey" value={operationKey} />
    <label className="flex min-h-10 items-center gap-3 text-sm">
      <input key={scope} required type="checkbox" name="confirmed" disabled={stage.locked} className="size-4 accent-primary" />
      {holding ? "Pause scheduled starts for the imported tenancies at this property."
        : "Allow the ordinary scheduler to start these tenancies after its eligibility checks."}
    </label>
    <Button type="submit" disabled={stage.locked} variant="outline">
      {stage.pending && stage.feedback?.status !== "uncertain" ? "Recording…" : label}
    </Button>
    <ActionReceiptFeedback {...stage} uncertainMessage="We couldn’t confirm the property stage." retryLabel={retryLabel} />
  </form>;
}
