"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { saveAssistedImplementation } from "./actions";

type Continuation = {
  returnImportJobId: string; returnPropertyId?: string; returnTenancyAfter?: string; returnPropertyAfter?: string;
};

export function CutoverReviewForm({ organizationId, assessmentId, validationReceiptId, proofHash, operationKey, continuation }: {
  organizationId: string; assessmentId: string; validationReceiptId: string; proofHash: string; operationKey: string;
  continuation?: Continuation;
}) {
  const [state, action, pending] = useActionState(saveAssistedImplementation, { error: "" });
  const retry = state.retry?.action === "cutover-review" ? state.retry : undefined;
  const navigation = retry ?? continuation;
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="action" value="cutover-review" />
      <input type="hidden" name="organizationId" value={retry?.organizationId ?? organizationId} />
      <input type="hidden" name="assessmentId" value={retry?.assessmentId ?? assessmentId} />
      <input type="hidden" name="validationReceiptId" value={retry?.validationReceiptId ?? validationReceiptId} />
      <input type="hidden" name="proofHash" value={retry?.proofHash ?? proofHash} />
      <input type="hidden" name="operationKey" value={retry?.operationKey ?? operationKey} />
      {navigation?.returnImportJobId ? <input type="hidden" name="returnImportJobId" value={navigation.returnImportJobId} /> : null}
      {navigation?.returnPropertyId ? <input type="hidden" name="returnPropertyId" value={navigation.returnPropertyId} /> : null}
      {navigation?.returnTenancyAfter ? <input type="hidden" name="returnTenancyAfter" value={navigation.returnTenancyAfter} /> : null}
      {navigation?.returnPropertyAfter ? <input type="hidden" name="returnPropertyAfter" value={navigation.returnPropertyAfter} /> : null}
      {retry ? <input type="hidden" name="confirmed" value={retry.confirmed} /> : <label className="flex min-h-10 items-center gap-3 text-sm">
        <input required type="checkbox" name="confirmed" className="size-4 accent-primary" disabled={pending} />
        I reviewed the linked tenancy, agreement, and opening balance evidence.
      </label>}
      {state.error ? <p role="alert" className="text-sm text-destructive">{state.error}</p> : null}
      <Button type="submit" disabled={pending}>{pending ? "Recording…" : retry ? "Record cutover review again" : "Record cutover review"}</Button>
    </form>
  );
}
