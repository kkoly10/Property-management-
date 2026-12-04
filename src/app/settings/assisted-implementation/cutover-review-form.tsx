"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { saveAssistedImplementation } from "./actions";

export function CutoverReviewForm({ organizationId, assessmentId, validationReceiptId, proofHash, operationKey }: {
  organizationId: string; assessmentId: string; validationReceiptId: string; proofHash: string; operationKey: string;
}) {
  const [state, action, pending] = useActionState(saveAssistedImplementation, { error: "" });
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="action" value="cutover-review" />
      <input type="hidden" name="organizationId" value={organizationId} />
      <input type="hidden" name="assessmentId" value={assessmentId} />
      <input type="hidden" name="validationReceiptId" value={validationReceiptId} />
      <input type="hidden" name="proofHash" value={proofHash} />
      <input type="hidden" name="operationKey" value={operationKey} />
      <label className="flex min-h-10 items-center gap-3 text-sm">
        <input required type="checkbox" name="confirmed" className="size-4 accent-primary" />
        I reviewed the linked tenancy, agreement, and opening balance evidence.
      </label>
      {state.error ? <p role="alert" className="text-sm text-destructive">{state.error}</p> : null}
      <Button type="submit" disabled={pending}>{pending ? "Recording…" : "Record cutover review"}</Button>
    </form>
  );
}
