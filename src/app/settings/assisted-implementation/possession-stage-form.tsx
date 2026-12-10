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
  return <form action={action} className="space-y-2">
    <input type="hidden" name="organizationId" value={organizationId} />
    <input type="hidden" name="importJobId" value={importJobId} />
    <input type="hidden" name="propertyId" value={propertyId} />
    {possessionAfter ? <input type="hidden" name="possessionAfter" value={possessionAfter} /> : null}
    <input type="hidden" name="reviewId" value={reviewId} />
    <input type="hidden" name="proofHash" value={proofHash} />
    <input type="hidden" name="version" value={version} />
    <input type="hidden" name="state" value={state} />
    <input type="hidden" name="operationKey" value={operationKey} />
    <label className="flex min-h-10 items-center gap-3 text-sm">
      <input required type="checkbox" name="confirmed" className="size-4 accent-primary" />
      {state === "held" ? "Pause scheduled starts for the imported tenancies at this property."
        : "Allow the ordinary scheduler to start these tenancies after its eligibility checks."}
    </label>
    {result.error ? <p role="alert" className="text-sm text-destructive">{result.error}</p> : null}
    <Button type="submit" disabled={pending} variant="outline">
      {pending ? "Recording…" : state === "held" ? "Hold scheduled possession" : "Release possession hold"}
    </Button>
  </form>;
}
