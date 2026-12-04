"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { initialActionState } from "@/lib/actions/state";
import { respondToInspection } from "./actions";

export function InspectionResponseForm({ deliveryId, operationId }: { deliveryId: string; operationId: string }) {
  const [state, action, pending] = useActionState(respondToInspection, initialActionState);
  return <form action={action} className="space-y-4">
    <input type="hidden" name="deliveryId" value={deliveryId} />
    <input type="hidden" name="operationId" value={operationId} />
    <p className="text-sm text-muted-foreground">Acknowledge receipt or explain a disagreement. This response records your review and does not authorize charges or deposit deductions.</p>
    <div className="space-y-2">
      <Label htmlFor="inspection-response">Comment</Label>
      <Textarea id="inspection-response" name="comment" maxLength={1000} disabled={pending} />
    </div>
    <div className="flex flex-wrap gap-2">
      <Button name="decision" value="acknowledged" type="submit" disabled={pending}>Acknowledge receipt</Button>
      <Button name="decision" value="disagreed" type="submit" variant="outline" disabled={pending}>Record disagreement</Button>
    </div>
    {state.message ? <p role={state.status === "error" ? "alert" : "status"} className="text-sm">{state.message}</p> : null}
  </form>;
}
