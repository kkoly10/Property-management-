"use client";

import { ActionReceiptFeedback, useActionReceipt } from "@/components/crecy/action-receipt-feedback";
import { Button } from "@/components/ui/button";
import { workspaceClosureSettingsPath } from "@/lib/validation/workspace-archive-filename";
import { saveWorkspaceIntakeAction } from "./actions";

export function IntakeActionForm({ organizationId, expectedActorId, version, caseId, caseVersion, action, operationId }: {
  organizationId: string; expectedActorId: string; version: number; caseId: string; caseVersion: number | "";
  action: "pause" | "resume"; operationId: string;
}) {
  const scope = `${organizationId}/${expectedActorId}/${version}/${caseId}/${caseVersion}/${action}`;
  const attempt = useActionReceipt(scope, workspaceClosureSettingsPath, saveWorkspaceIntakeAction,
    { operationField: "operationId", refreshCurrent: true });
  const resuming = action === "resume";

  return <form method="post" onSubmit={attempt.onSubmit} className="space-y-3">
    <input type="hidden" name="organizationId" value={organizationId} />
    <input type="hidden" name="expectedActorId" value={expectedActorId} />
    <input type="hidden" name="intakeVersion" value={version} />
    <input type="hidden" name="caseId" value={caseId} />
    <input type="hidden" name="caseVersion" value={caseVersion} />
    <input type="hidden" name="intakeAction" value={action} />
    <input type="hidden" name="operationId" value={operationId} />
    <label className="flex items-start gap-2 text-sm">
      <input key={scope} name="confirmed" type="checkbox" required disabled={attempt.locked} className="mt-1" />
      {resuming ? "I confirm that the workspace can accept new work." : "I checked for external occupancy, rent and signing responsibilities."}
    </label>
    <Button type="submit" variant="outline" disabled={attempt.locked}>{attempt.pending ? "Recording…"
      : resuming ? "Resume workspace intake" : "Pause workspace intake"}</Button>
    <ActionReceiptFeedback {...attempt} uncertainMessage="We couldn’t confirm the intake change."
      confirmedMessage="Workspace intake updated." retryLabel={resuming ? "Retry the same resume" : "Retry the same pause"} />
  </form>;
}
