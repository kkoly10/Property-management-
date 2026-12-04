"use client";

import { useActionState } from "react";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { initialActionState } from "@/lib/actions/state";
import type { inspectionEvidence } from "@/lib/tenancies/condition-inspection";
import { attachInspectionEvidence } from "./delivery-action";

export function InspectionEvidenceForm({ organizationId, tenancyId, inspectionId, choices }: {
  organizationId: string;
  tenancyId: string;
  inspectionId: string;
  choices: z.infer<typeof inspectionEvidence>["choices"];
}) {
  const [state, action, pending] = useActionState(attachInspectionEvidence, initialActionState);
  return <form action={action} className="space-y-3">
    <input type="hidden" name="organizationId" value={organizationId} />
    <input type="hidden" name="tenancyId" value={tenancyId} />
    <input type="hidden" name="inspectionId" value={inspectionId} />
    <div className="space-y-2">
      <Label htmlFor="inspection-evidence">Scanned version</Label>
      <NativeSelect id="inspection-evidence" name="versionId" required defaultValue="" disabled={pending}>
        <option value="" disabled>Select evidence</option>
        {choices.map((file) => <option key={file.versionId} value={file.versionId}>{file.title} · version {file.version}</option>)}
      </NativeSelect>
    </div>
    <Button type="submit" disabled={pending}>{pending ? "Attaching…" : "Attach evidence"}</Button>
    {state.message ? <p role={state.status === "error" ? "alert" : "status"} className="text-sm">{state.message}</p> : null}
  </form>;
}
