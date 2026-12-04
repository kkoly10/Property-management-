"use client";

import { useActionState } from "react";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { initialActionState } from "@/lib/actions/state";
import { depositNoticeLabel, type depositNoticeOptions } from "@/lib/tenancies/condition-inspection";
import { shareInspectionDepositNotice } from "./delivery-action";

export function InspectionDepositNoticeForm({ organizationId, tenancyId, inspectionId, options }: {
  organizationId: string; tenancyId: string; inspectionId: string; options: z.infer<typeof depositNoticeOptions>;
}) {
  const [state, action, pending] = useActionState(shareInspectionDepositNotice, initialActionState);
  return <form action={action} className="space-y-3">
    <input type="hidden" name="organizationId" value={organizationId} />
    <input type="hidden" name="tenancyId" value={tenancyId} />
    <input type="hidden" name="inspectionId" value={inspectionId} />
    <p className="text-sm text-muted-foreground">Share a recorded external deposit activity with a resident who has this move-out inspection. Enter an explanation for the resident portal.</p>
    <div className="space-y-2">
      <Label htmlFor="deposit-notice-recipient">Resident</Label>
      <NativeSelect id="deposit-notice-recipient" name="deliveryId" defaultValue="" required disabled={pending}>
        <option disabled value="">Select a resident</option>
        {options.recipients.map((recipient) => <option key={recipient.deliveryId} value={recipient.deliveryId}>{recipient.label}</option>)}
      </NativeSelect>
    </div>
    <div className="space-y-2">
      <Label htmlFor="deposit-notice-entry">Deposit entry</Label>
      <NativeSelect id="deposit-notice-entry" name="entryId" defaultValue="" required disabled={pending}>
        <option disabled value="">Select an entry</option>
        {options.entries.map((entry) => <option key={entry.id} value={entry.id}>
          {depositNoticeLabel[entry.kind]} · {entry.effectiveOn} · entry {entry.version}
        </option>)}
      </NativeSelect>
    </div>
    <div className="space-y-2">
      <Label htmlFor="deposit-notice-explanation">Explanation for the resident</Label>
      <Textarea id="deposit-notice-explanation" name="explanation" minLength={10} maxLength={1000} required disabled={pending} />
    </div>
    <Button type="submit" disabled={pending}>{pending ? "Sharing…" : "Share deposit notice"}</Button>
    {state.message ? <p role={state.status === "error" ? "alert" : "status"} className="text-sm">{state.message}</p> : null}
  </form>;
}
