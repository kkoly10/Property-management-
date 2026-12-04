"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { initialActionState } from "@/lib/actions/state";
import { createInspectionRepair } from "./delivery-action";

export function InspectionRepairForm({ organizationId, tenancyId, inspectionId, findings }: {
  organizationId: string; tenancyId: string; inspectionId: string;
  findings: { index: number; label: string }[];
}) {
  const [state, action, pending] = useActionState(createInspectionRepair, initialActionState);
  return <form action={action} className="space-y-3">
    <input type="hidden" name="organizationId" value={organizationId} />
    <input type="hidden" name="tenancyId" value={tenancyId} />
    <input type="hidden" name="inspectionId" value={inspectionId} />
    <fieldset className="space-y-3" disabled={pending}>
      <div className="space-y-2">
        <Label htmlFor="repair-finding">Finding</Label>
        <NativeSelect id="repair-finding" name="itemIndex" defaultValue="" required>
          <option value="" disabled>Select a finding</option>
          {findings.map((finding) => <option key={finding.index} value={finding.index}>{finding.label}</option>)}
        </NativeSelect>
      </div>
      <div className="space-y-2">
        <Label htmlFor="inspection-repair-title">Title</Label>
        <Input id="inspection-repair-title" name="title" minLength={3} maxLength={160} required />
      </div>
      <div className="space-y-2">
        <Label htmlFor="inspection-repair-description">Repair instructions</Label>
        <Textarea id="inspection-repair-description" name="description" minLength={10} maxLength={4000} required />
      </div>
      <Button type="submit">{pending ? "Creating…" : "Create maintenance request"}</Button>
    </fieldset>
    {state.message ? <p role={state.status === "error" ? "alert" : "status"} className="text-sm">{state.message}</p> : null}
  </form>;
}
