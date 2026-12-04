"use client";

import { useActionState } from "react";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { initialActionState } from "@/lib/actions/state";
import { recordFollowUpAction } from "@/lib/operations/follow-up-action";
import { followUpDetail, waitingReasons, type FollowUpKind } from "@/lib/operations/follow-up-contract";

export function FollowUpForm({ detail, organizationId, kind, resourceId, requestId, operationId }: {
  detail: z.infer<typeof followUpDetail>;
  organizationId: string;
  kind: FollowUpKind;
  resourceId: string;
  requestId?: string;
  operationId: string;
}) {
  const [state, action, pending] = useActionState(recordFollowUpAction, initialActionState);
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="organizationId" value={organizationId} />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="resourceId" value={resourceId} />
      {requestId ? <input type="hidden" name="requestId" value={requestId} /> : null}
      <input type="hidden" name="expectedRevision" value={detail.revision} />
      <input type="hidden" name="operationId" value={operationId} />
      {detail.assignmentEnded ? <p className="text-sm text-muted-foreground">The previous assignee no longer has access. Choose a new assignee.</p> : null}
      <fieldset className="space-y-4" disabled={pending}>
        <div className="space-y-2">
          <Label htmlFor="follow-up-assignee">Responsible teammate</Label>
          <NativeSelect id="follow-up-assignee" name="assignee" defaultValue={detail.assigneeMembershipId ?? ""}>
            <option value="">Unassigned</option>
            {detail.candidates.map((member) => (
              <option key={member.membershipId} value={member.membershipId}>
                {member.isCurrentUser ? "Me" : member.label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-2">
          <Label htmlFor="follow-up-date">Follow-up date</Label>
          <Input id="follow-up-date" type="date" name="dueOn" min="1900-01-01" max="2199-12-31" defaultValue={detail.dueOn ?? ""} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="follow-up-waiting">Waiting for</Label>
          <NativeSelect id="follow-up-waiting" name="waiting" defaultValue={detail.waitingReason ?? ""}>
            <option value="">No dependency</option>
            {Object.entries(waitingReasons).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </NativeSelect>
        </div>
        <Button size="sm" type="submit">{pending ? "Saving…" : "Save follow-up"}</Button>
      </fieldset>
      {state.message ? <p role={state.status === "error" ? "alert" : "status"} className="text-sm text-muted-foreground">{state.message}</p> : null}
    </form>
  );
}
