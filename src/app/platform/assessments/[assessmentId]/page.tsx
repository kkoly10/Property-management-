import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/crecy/page-header";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { Badge } from "@/components/ui/badge";
import { getAssessmentDetails } from "@/lib/data/enterprise-assessments";
import { getAssistedWorkspaceProgress } from "@/lib/data/assisted-implementation";
import {
  assessmentNeeds, assessmentPropertyRanges, assessmentRegions, assessmentStatuses, assessmentSystems, assessmentUnitRanges,
} from "@/lib/validation/enterprise-assessment";
import { AssessmentAccessState } from "../assessment-access-state";
import { AssessmentControl } from "./assessment-controls";

export default async function EnterpriseAssessment({
  params,
}: { params: Promise<{ assessmentId: string }> }) {
  const { assessmentId } = await params;
  if (!z.uuid().safeParse(assessmentId).success) notFound();
  const state = await getAssessmentDetails(assessmentId);
  if (state.mode !== "ready") return <AssessmentAccessState mode={state.mode} returnTo={`/platform/assessments/${assessmentId}`} />;

  const item = state.assessment;
  const progress = item.validationHandoffAt ? await getAssistedWorkspaceProgress(assessmentId) : null;
  const open = item.status !== "closed" && item.status !== "expired";
  const owner = item.assignees.find((actor) => actor.actorId === item.assignedActorId);
  const fields = [
    ["Contact", item.contactName],
    ["Work email", item.contactEmail],
    ["Operating regions", item.regions.map((region) => assessmentRegions[region]).join(", ")],
    ["Active units", assessmentUnitRanges[item.unitRange]],
    ["Properties", assessmentPropertyRanges[item.propertyRange]],
    ["Current system", assessmentSystems[item.currentSystem]],
    ["Review topics", item.needs.map((need) => assessmentNeeds[need]).join(", ") || "None selected"],
  ];

  return (
    <>
      <PageHeader
        context={<Link href="/platform/assessments" className="hover:underline">Implementation assessments</Link>}
        title={item.companyName}
        meta={<>Reference <span className="break-all font-mono">{item.assessmentId}</span></>}
        actions={<Badge variant="neutral">{assessmentStatuses[item.status]}</Badge>}
      />
      <WorkspacePanel title="Assessment details" bodyClassName="p-5 sm:p-6">
        <dl className="grid gap-4 sm:grid-cols-2">
          {fields.map(([label, value]) => <div key={label}><dt className="text-sm text-muted-foreground">{label}</dt><dd className="break-words font-medium">{value}</dd></div>)}
        </dl>
      </WorkspacePanel>
      <WorkspacePanel title="Review" bodyClassName="p-5 sm:p-6">
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            {item.canAssign ? owner?.label ?? "Needs assignment" : "Assigned to you"} · Review ends {new Date(item.expiresAt).toLocaleDateString()}
          </p>
          {open && item.canAssign ? (
            <AssessmentControl key={`${item.assessmentId}-assign-${item.revision}`} action="assign" operationKey={crypto.randomUUID()}
              assessmentId={item.assessmentId} revision={item.revision}
              assignedActorId={owner?.actorId} assignees={item.assignees} />
          ) : null}
          {item.acceptedAt ? (
            <div className="space-y-2 rounded-md border p-3 text-sm">
              <p className="font-medium">Accepted for validation on {new Date(item.acceptedAt).toLocaleDateString()}</p>
              <p className="text-muted-foreground">
                Share the validation instructions with an authorized workspace operator. They can map files and run
                validation in the import center of their own workspace. Leave the job in review until approved cutover.
              </p>
              {item.validationHandoffAt ? (
                <p>Handoff recorded {new Date(item.validationHandoffAt).toLocaleDateString()}</p>
              ) : null}
              <p>Ask the verified workspace owner to link the assessment in Assisted implementation settings.</p>
              {progress?.claimedAt ? <p>Workspace linked {new Date(progress.claimedAt).toLocaleDateString()}</p> : null}
              {progress?.validationRecordedAt ? (
                <p>
                  {progress.validationCurrent ? "Current validation recorded" : "Recorded validation has changed"}
                  {" · "}{new Date(progress.validationRecordedAt).toLocaleDateString()}
                </p>
              ) : null}
              {progress?.cutoverReviewedAt ? <p>Owner cutover review recorded {new Date(progress.cutoverReviewedAt).toLocaleDateString()}</p> : null}
            </div>
          ) : null}
          {open ? (
            <div className="flex flex-wrap gap-3">
              {item.status === "reviewing" && (!item.canAssign || owner) ? (
                <AssessmentControl key={`${item.assessmentId}-contact-${item.revision}`} action="contact" operationKey={crypto.randomUUID()}
                  assessmentId={item.assessmentId} revision={item.revision} />
              ) : null}
              {item.status === "contacted" && item.canAssign && owner ? (
                <AssessmentControl key={`${item.assessmentId}-accept-${item.revision}`} action="accept" operationKey={crypto.randomUUID()}
                  assessmentId={item.assessmentId} revision={item.revision} />
              ) : null}
              {item.status === "accepted" && (!item.canAssign || owner) ? (
                <AssessmentControl key={`${item.assessmentId}-handoff-${item.revision}`} action="handoff" operationKey={crypto.randomUUID()}
                  assessmentId={item.assessmentId} revision={item.revision} />
              ) : null}
              <AssessmentControl key={`${item.assessmentId}-close-${item.revision}`} action="close" operationKey={crypto.randomUUID()}
                assessmentId={item.assessmentId} revision={item.revision} />
            </div>
          ) : null}
        </div>
      </WorkspacePanel>
    </>
  );
}
