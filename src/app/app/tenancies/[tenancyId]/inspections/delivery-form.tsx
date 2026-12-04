"use client";

import { useActionState } from "react";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { initialActionState } from "@/lib/actions/state";
import type { inspectionDeliveryOptions } from "@/lib/tenancies/condition-inspection";
import { deliverInspection } from "./delivery-action";

export function InspectionDeliveryForm({ organizationId, tenancyId, inspectionId, recipients }: {
  organizationId: string;
  tenancyId: string;
  inspectionId: string;
  recipients: z.infer<typeof inspectionDeliveryOptions>;
}) {
  const [state, action, pending] = useActionState(deliverInspection, initialActionState);
  const eligible = recipients.filter((item) => !item.deliveredAt);
  const shared = recipients.filter((item) => item.deliveredAt);
  return <div className="space-y-4 border-t pt-4">
    <h3 className="font-semibold">Resident review</h3>
    {eligible.length ? <form action={action} className="space-y-3">
      <input type="hidden" name="organizationId" value={organizationId} />
      <input type="hidden" name="tenancyId" value={tenancyId} />
      <input type="hidden" name="inspectionId" value={inspectionId} />
      <p className="text-sm text-muted-foreground">Sharing makes the finalized checklist and notes available to the selected resident.</p>
      <div className="space-y-2">
        <Label htmlFor="inspection-recipient">Recipient</Label>
        <NativeSelect name="relationshipId" id="inspection-recipient" defaultValue="" required disabled={pending}>
          <option value="" disabled>Select a resident</option>
          {eligible.map((item) => <option key={item.relationshipId} value={item.relationshipId}>{item.label}</option>)}
        </NativeSelect>
      </div>
      <Button type="submit" disabled={pending}>{pending ? "Sharing…" : "Share report"}</Button>
      {state.message ? <p role={state.status === "error" ? "alert" : "status"} className="text-sm">{state.message}</p> : null}
    </form> : null}
    {!recipients.length ? <p className="text-sm text-muted-foreground">No verified residents are eligible for this report.</p> : null}
    {shared.length ? <ul className="divide-y">
      {shared.map((item) => <li key={item.relationshipId} className="space-y-1 py-3 text-sm">
        <p className="font-medium">{item.label}</p>
        <p className="text-muted-foreground">{item.decision === "disagreed" ? "Disagreement recorded" : item.decision === "acknowledged" ? "Receipt acknowledged" : "Awaiting response"}</p>
        {item.comment ? <p className="whitespace-pre-wrap break-words">{item.comment}</p> : null}
      </li>)}
    </ul> : null}
  </div>;
}
