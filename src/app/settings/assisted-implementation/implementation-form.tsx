"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { saveAssistedImplementation } from "./actions";

type Validation = { assessmentId: string; importJobId: string; validationHash: string; revision: number };

export function ImplementationForm({
  organizationId, operationKey, validation, requestedImport,
}: { organizationId: string; operationKey: string; validation?: Validation; requestedImport?: string }) {
  const [state, action, pending] = useActionState(saveAssistedImplementation, { error: "" });
  const claimRetry = !validation && state.retry?.action === "claim" ? state.retry : undefined;
  const validationRetry = validation && state.retry?.action === "validation" ? state.retry : undefined;
  const retry = claimRetry ?? validationRetry;
  const currentValidation = validationRetry ?? validation;
  const importDestination = claimRetry ? claimRetry.requestedImport : requestedImport;
  const submitLabel = currentValidation ? (retry ? "Record exact validation again" : "Record exact validation")
    : (retry ? "Link the same assessment" : "Link assessment to workspace");
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="action" value={currentValidation ? "validation" : "claim"} />
      <input type="hidden" name="organizationId" value={retry?.organizationId ?? organizationId} />
      <input type="hidden" name="operationKey" value={retry?.operationKey ?? operationKey} />
      {importDestination ? <input type="hidden" name="requestedImport" value={importDestination} /> : null}
      {currentValidation ? <>
        <input type="hidden" name="assessmentId" value={currentValidation.assessmentId} />
        <input type="hidden" name="importJobId" value={currentValidation.importJobId} />
        <input type="hidden" name="validationHash" value={currentValidation.validationHash} />
        <input type="hidden" name="revision" value={currentValidation.revision} />
      </> : claimRetry ? <>
        <input type="hidden" name="assessmentId" value={claimRetry.assessmentId} />
        <p className="break-all text-sm">Assessment reference <span className="font-mono">{claimRetry.assessmentId}</span></p>
      </> : (
        <label className="grid gap-1.5 text-sm font-medium">
          Assessment reference
          <Input name="assessmentId" required minLength={36} maxLength={36} autoComplete="off" className="max-w-sm" disabled={pending} />
        </label>
      )}
      {state.error ? <p role="alert" className="text-sm text-destructive">{state.error}</p> : null}
      <Button type="submit" disabled={pending}>
        {pending ? "Saving…" : submitLabel}
      </Button>
    </form>
  );
}
