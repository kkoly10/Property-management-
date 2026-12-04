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
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="action" value={validation ? "validation" : "claim"} />
      <input type="hidden" name="organizationId" value={organizationId} />
      <input type="hidden" name="operationKey" value={operationKey} />
      {requestedImport ? <input type="hidden" name="requestedImport" value={requestedImport} /> : null}
      {validation ? <>
        <input type="hidden" name="assessmentId" value={validation.assessmentId} />
        <input type="hidden" name="importJobId" value={validation.importJobId} />
        <input type="hidden" name="validationHash" value={validation.validationHash} />
        <input type="hidden" name="revision" value={validation.revision} />
      </> : (
        <label className="grid gap-1.5 text-sm font-medium">
          Assessment reference
          <Input name="assessmentId" required minLength={36} maxLength={36} autoComplete="off" className="max-w-sm" />
        </label>
      )}
      {state.error ? <p role="alert" className="text-sm text-destructive">{state.error}</p> : null}
      <Button type="submit" disabled={pending}>
        {pending ? "Saving…" : validation ? "Record exact validation" : "Link assessment to workspace"}
      </Button>
    </form>
  );
}
