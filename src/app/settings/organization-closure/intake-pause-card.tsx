import { randomUUID } from "node:crypto";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { ClosureCounts, WorkspaceClosureReview, WorkspaceIntakeControl } from "@/lib/data/organization-closure";
import { saveWorkspaceIntakeAction } from "./actions";

const blockers = [
  "occupiedTenancies", "scheduledTenancies", "scheduledRenewals", "pendingAgreements", "pendingDocumentSignatures",
] as const satisfies readonly (keyof ClosureCounts)[];

export function IntakePauseCard({ control, review, organizationStatus, counts }: {
  control: WorkspaceIntakeControl;
  review: WorkspaceClosureReview;
  organizationStatus: "trial" | "active" | "suspended" | "closing" | "closed";
  counts: ClosureCounts;
}) {
  const resuming = organizationStatus === "closing" && control.action === "pause";
  const open = organizationStatus === "trial" || organizationStatus === "active";
  if (!resuming && !open) return null;
  const clear = control.activeRentSchedules === 0 && blockers.every((key) => counts[key] === 0);
  const reviewed = review.case?.status === "reviewed";
  const actionable = resuming || (clear && reviewed);
  const action = resuming ? "resume" : "pause";

  return <Card>
    <CardHeader><CardTitle>{resuming ? "Workspace intake is paused" : "Pause new work for closure review"}</CardTitle></CardHeader>
    <CardContent className="space-y-3">
      <p className="text-sm text-muted-foreground">{resuming
        ? "Resume when the workspace should accept new work again. Published listings can become visible again."
        : "Pause listings, new leasing and signing work, inventory, and import commits while you review closure. You can resume intake later."}</p>
      {open && control.activeRentSchedules > 0 && <p className="text-sm font-medium">
        {control.activeRentSchedules.toLocaleString("en-US")} active rent {control.activeRentSchedules === 1 ? "schedule" : "schedules"} still need review.
      </p>}
      {open && !clear && <p className="text-sm font-medium">Resolve occupancy, rent schedules and pending signatures first.</p>}
      {open && clear && !reviewed && <p className="text-sm font-medium">Record the current readiness before pausing intake.</p>}
      {actionable && <form action={saveWorkspaceIntakeAction} className="space-y-3">
        <input type="hidden" name="organizationId" value={control.organizationId} />
        <input type="hidden" name="intakeVersion" value={control.version} />
        <input type="hidden" name="caseId" value={resuming ? "" : review.case?.caseId ?? ""} />
        <input type="hidden" name="caseVersion" value={resuming ? "" : review.case?.caseVersion ?? ""} />
        <input type="hidden" name="intakeAction" value={action} />
        <input type="hidden" name="operationId" value={randomUUID()} />
        <label className="flex items-start gap-2 text-sm">
          <input name="confirmed" type="checkbox" required className="mt-1" />
          {resuming ? "I confirm that the workspace can accept new work." : "I checked for external occupancy, rent and signing responsibilities."}
        </label>
        <Button type="submit" variant="outline">{resuming ? "Resume workspace intake" : "Pause workspace intake"}</Button>
      </form>}
    </CardContent>
  </Card>;
}
