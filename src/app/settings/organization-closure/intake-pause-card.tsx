import { randomUUID } from "node:crypto";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { ClosureCounts, WorkspaceClosureReview, WorkspaceIntakeControl } from "@/lib/data/organization-closure";
import { IntakeActionForm } from "./intake-action-form";

const blockers = [
  "occupiedTenancies", "scheduledTenancies", "scheduledRenewals", "pendingAgreements", "pendingDocumentSignatures",
] as const satisfies readonly (keyof ClosureCounts)[];

export function IntakePauseCard({ control, review, organizationStatus, counts, expectedActorId }: {
  control: WorkspaceIntakeControl;
  review: WorkspaceClosureReview;
  organizationStatus: "trial" | "active" | "suspended" | "closing" | "closed";
  counts: ClosureCounts;
  expectedActorId: string;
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
      {actionable && <IntakeActionForm organizationId={control.organizationId} expectedActorId={expectedActorId}
        version={control.version} caseId={resuming ? "" : review.case?.caseId ?? ""}
        caseVersion={resuming ? "" : review.case?.caseVersion ?? ""} action={action} operationId={randomUUID()}
      />}
    </CardContent>
  </Card>;
}
