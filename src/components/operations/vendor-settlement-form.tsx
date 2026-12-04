"use client";

import { useActionState, useId } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { initialActionState } from "@/lib/actions/state";
import { updateVendorSettlement } from "@/lib/operations/vendor-settlement-action";

export function VendorSettlementForm({ organizationId, workOrderId, requestId, operationId, costDate, settlementId }: {
  organizationId: string;
  workOrderId: string;
  requestId: string;
  operationId: string;
  costDate: string;
  settlementId?: string;
}) {
  const [state, action, pending] = useActionState(updateVendorSettlement, initialActionState);
  const id = useId();
  return <form action={action} className="space-y-3">
    <input type="hidden" name="organizationId" value={organizationId} />
    <input type="hidden" name="workOrderId" value={workOrderId} />
    <input type="hidden" name="requestId" value={requestId} />
    <input type="hidden" name="operationId" value={operationId} />
    <input type="hidden" name="action" value={settlementId ? "reverse" : "record"} />
    <fieldset className="space-y-3" disabled={pending}>
      {settlementId ? <>
        <input name="settlementId" type="hidden" value={settlementId} />
        <div className="space-y-2">
          <Label htmlFor={id + "-reason"}>Correction reason</Label>
          <Input id={id + "-reason"} name="reason" minLength={8} maxLength={300} required />
        </div>
      </> : <>
        <p className="text-sm text-muted-foreground">Use this form after paying the full posted amount outside Crecy.</p>
        <div className="space-y-2">
          <Label htmlFor={id + "-date"}>Date paid</Label>
          <Input id={id + "-date"} name="settledOn" type="date" min={costDate} required />
        </div>
        <div className="space-y-2">
          <Label htmlFor={id + "-method"}>Payment method</Label>
          <NativeSelect id={id + "-method"} name="method" defaultValue="bank_transfer">
            <option value="bank_transfer">Bank transfer</option><option value="check">Check</option><option value="cash">Cash</option>
          </NativeSelect>
        </div>
        <div className="space-y-2">
          <Label htmlFor={id + "-reference"}>Bank or receipt reference</Label>
          <Input id={id + "-reference"} name="reference" minLength={3} maxLength={120} required />
        </div>
      </>}
      <Button type="submit" variant={settlementId ? "outline" : "default"}>
        {pending ? "Saving…" : settlementId ? "Record correction" : "Record external payment"}
      </Button>
    </fieldset>
    {state.message ? <p role={state.status === "error" ? "alert" : "status"} className="text-sm">{state.message}</p> : null}
  </form>;
}
