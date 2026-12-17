"use client";

import { useActionState, useState } from "react";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { initialActionState } from "@/lib/actions/state";
import { unassignedDispositionLabels } from "@/lib/validation/maintenance";
import { closeUnassignedMaintenanceAction } from "./close-unassigned-maintenance-action";

export function CloseUnassignedMaintenanceForm({ organizationId, requestId, version, operationKey }: {
  organizationId: string;
  requestId: string;
  version: number;
  operationKey: string;
}) {
  const [result, action, pending] = useActionState(closeUnassignedMaintenanceAction, initialActionState);
  const [disposition, setDisposition] = useState("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  return (
    <WorkspacePanel title="Close without a work order" description="Record how this request was resolved and retain the original report." bodyClassName="p-5">
      <form action={action} className="space-y-4">
        <input type="hidden" name="organizationId" value={organizationId} />
        <input type="hidden" name="requestId" value={requestId} />
        <input type="hidden" name="version" value={version} />
        <input type="hidden" name="operationKey" value={operationKey} />
        <div className="space-y-1.5">
          <Label htmlFor="maintenance-disposition">Outcome</Label>
          <NativeSelect id="maintenance-disposition" name="disposition" value={disposition} onChange={(event) => setDisposition(event.target.value)} required>
            <option value="" disabled>Choose an outcome</option>
            {Object.entries(unassignedDispositionLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="maintenance-disposition-reason">Internal note</Label>
          <Textarea id="maintenance-disposition-reason" name="reason" value={reason} onChange={(event) => setReason(event.target.value)} minLength={3} maxLength={500} rows={3} required />
        </div>
        <label className="flex min-h-10 items-center gap-3 text-sm">
          <input type="checkbox" name="confirmed" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} required className="size-4 accent-primary" />
          Close this request and keep it in history.
        </label>
        {result.message ? <p role="alert" className="text-sm text-destructive">{result.message}</p> : null}
        <Button type="submit" variant="outline" disabled={pending}>{pending ? "Closing…" : "Confirm request closure"}</Button>
      </form>
    </WorkspacePanel>
  );
}
