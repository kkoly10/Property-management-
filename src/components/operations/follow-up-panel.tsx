import Link from "next/link";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { getOperationalFollowUp } from "@/lib/operations/follow-ups";
import { followUpAnchor, waitingReasons, type FollowUpKind } from "@/lib/operations/follow-up-contract";
import { FollowUpForm } from "./follow-up-form";

export async function FollowUpPanel({ organizationId, kind, resourceId, requestId }: {
  organizationId: string;
  kind: FollowUpKind;
  resourceId: string;
  requestId?: string;
}) {
  const detail = await getOperationalFollowUp(organizationId, kind, resourceId);
  if (!detail) return null;
  if (!detail.isOpen && detail.revision === 0) return null;

  return (
    <WorkspacePanel title="Follow-up" actions={<Link href="/app/follow-ups" className="text-sm font-medium text-primary hover:underline">View queue</Link>}>
      <div id={followUpAnchor(resourceId)} className="scroll-mt-24">
        {detail.isOpen ? (
          <FollowUpForm key={detail.revision} detail={detail} actorId={detail.actorId} organizationId={organizationId} kind={kind}
            resourceId={resourceId} requestId={requestId} />
        ) : (
          <dl className="space-y-2 text-sm">
            <div><dt className="font-medium">Last follow-up date</dt><dd>{detail.dueOn ?? "No date set"}</dd></div>
            <div><dt className="font-medium">Last recorded dependency</dt><dd>{detail.waitingReason ? waitingReasons[detail.waitingReason] : "None recorded"}</dd></div>
          </dl>
        )}
      </div>
    </WorkspacePanel>
  );
}
