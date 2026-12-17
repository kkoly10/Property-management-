"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { updateAssessment } from "./actions";

type Props = {
  assessmentId: string;
  revision: number;
  operationKey: string;
  action: "assign" | "contact" | "accept" | "handoff" | "close";
  assignedActorId?: string | null;
  assignees?: { actorId: string; label: string }[];
};

const labels = {
  assign: "Save assignment", contact: "Mark contacted", accept: "Accept for validation",
  handoff: "Record validation handoff", close: "Close assessment",
};

export function AssessmentControl({ assessmentId, revision, operationKey, action, assignedActorId, assignees }: Props) {
  const [state, submit, pending] = useActionState(updateAssessment, { error: "" });
  const retry = state.retry;
  const requestedAssignee = retry?.assignedActorId
    ? assignees?.find((actor) => actor.actorId === retry.assignedActorId)?.label ?? "Previously selected staff member"
    : "Unassigned";
  return (
    <form action={submit} className="space-y-3">
      <input type="hidden" name="assessmentId" value={retry?.assessmentId ?? assessmentId} />
      <input type="hidden" name="revision" value={retry?.expectedRevision ?? revision} />
      <input type="hidden" name="operationKey" value={retry?.operationKey ?? operationKey} />
      <input type="hidden" name="action" value={retry?.action ?? action} />
      {retry ? <>
        <input type="hidden" name="assignedActorId" value={retry.assignedActorId ?? ""} />
        {action === "assign" ? <p className="text-sm">Requested assignment · {requestedAssignee}</p> : null}
      </> : action === "assign" && assignees ? (
        <label className="grid gap-1.5 text-sm font-medium">
          Responsible staff member
          <select name="assignedActorId" defaultValue={assignedActorId ?? ""} disabled={pending}
            className="min-h-11 w-full max-w-sm rounded-md border bg-background px-3 text-base">
            <option value="">Unassigned</option>
            {assignees.map((actor) => <option key={actor.actorId} value={actor.actorId}>{actor.label}</option>)}
          </select>
        </label>
      ) : null}
      {state.error ? <p role="alert" className="text-sm text-destructive">{state.error}</p> : null}
      <Button variant={action === "close" ? "outline" : "default"} type="submit" disabled={pending}>
        {pending ? "Saving…" : retry ? `${labels[action]} again` : labels[action]}
      </Button>
    </form>
  );
}
