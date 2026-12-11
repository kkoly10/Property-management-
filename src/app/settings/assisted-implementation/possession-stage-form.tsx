"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { saveAssistedPossessionStage } from "./actions";

export function PossessionStageForm({ organizationId, importJobId, propertyId, possessionAfter, reviewId, proofHash, version, state, operationKey }: {
  organizationId: string;
  importJobId: string;
  propertyId: string;
  possessionAfter?: string;
  reviewId: string;
  proofHash: string;
  version: number;
  state: "held" | "released";
  operationKey: string;
}) {
  const [result, action, pending] = useActionState(saveAssistedPossessionStage, { error: "" });
  const saved = result.retry;
  const retry = saved?.organizationId === organizationId && saved.importJobId === importJobId && saved.propertyId === propertyId
    && saved.reviewId === reviewId && saved.proofHash === proofHash && saved.version === version && saved.state === state ? saved : undefined;
  const after = retry ? retry.possessionAfter : possessionAfter;
  const holding = state === "held";
  const label = holding ? "Hold scheduled possession" : "Release possession hold";
  const retryLabel = holding ? "Retry the same hold" : "Retry the same release";
  return <form action={action} className="space-y-2">
    <input type="hidden" name="organizationId" value={organizationId} />
    <input type="hidden" name="importJobId" value={importJobId} />
    <input type="hidden" name="propertyId" value={propertyId} />
    {after ? <input type="hidden" name="possessionAfter" value={after} /> : null}
    <input type="hidden" name="reviewId" value={reviewId} />
    <input type="hidden" name="proofHash" value={proofHash} />
    <input type="hidden" name="version" value={version} />
    <input type="hidden" name="state" value={state} />
    <input type="hidden" name="operationKey" value={retry?.operationKey ?? operationKey} />
    {retry ? <input type="hidden" name="confirmed" value={retry.confirmed} /> : <label className="flex min-h-10 items-center gap-3 text-sm">
      <input required type="checkbox" name="confirmed" className="size-4 accent-primary" />
      {holding ? "Pause scheduled starts for the imported tenancies at this property."
        : "Allow the ordinary scheduler to start these tenancies after its eligibility checks."}
    </label>}
    {result.error && (!saved || retry) ? <p role="alert" className="text-sm text-destructive">{result.error}</p> : null}
    <Button type="submit" disabled={pending} variant="outline">
      {pending ? "Recording…" : retry ? retryLabel : label}
    </Button>
  </form>;
}
