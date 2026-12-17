"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { initialActionState } from "@/lib/actions/state";
import { cancelImportAction } from "./cancel-import-action";

export function CancelImportForm({ organizationId, importJobId, revision, operationKey }: {
  organizationId: string;
  importJobId: string;
  revision: string;
  operationKey: string;
}) {
  const [result, action, pending] = useActionState(cancelImportAction, initialActionState);
  return <form className="space-y-3" action={action}>
    <input type="hidden" name="organizationId" value={organizationId} />
    <input type="hidden" name="importJobId" value={importJobId} />
    <input type="hidden" name="revision" value={revision} />
    <input type="hidden" name="operationKey" value={operationKey} />
    <label className="flex min-h-10 items-center gap-3 text-sm">
      <input type="checkbox" name="confirmed" required className="size-4 accent-primary" />
      Cancel this pending job and retain its source and review history.
    </label>
    {result.message ? <p role="alert" className="text-sm text-destructive">{result.message}</p> : null}
    <Button type="submit" variant="outline" disabled={pending}>{pending ? "Canceling…" : "Confirm import cancellation"}</Button>
  </form>;
}
