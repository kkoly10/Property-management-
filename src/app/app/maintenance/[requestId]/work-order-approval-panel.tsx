import Link from "next/link";
import { QueuePagination } from "@/components/crecy/queue-navigation";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { OperatorWorkOrderApprovals } from "@/lib/data/owner-approvals";
import { formatWorkOrderVisitTime } from "@/lib/operations/work-order-visits";
import { ApprovalStatus, approvalsPath, approvalRoundLabel, approvalTypeLabel, formatApprovalAmount } from "../../owner-approvals/approval-display";

export function WorkOrderApprovalPanel({ requestId, afterId, workspace, detailPath, propertyTimeZone }: {
  requestId: string;
  /** The server renders in UTC, so approval times are shown in the property's own zone. */
  propertyTimeZone?: string;
  afterId: string | null;
  workspace?: OperatorWorkOrderApprovals;
  detailPath?: string;
}) {
  if (!workspace || (!workspace.items.length && !workspace.latestReview && !afterId && workspace.mode !== "error")) return null;
  const { latestReview } = workspace;
  const counts = latestReview ? [
    [latestReview.pending, "awaiting decision"], [latestReview.approved, "approved"], [latestReview.rejected, "rejected"],
    [latestReview.canceled, "canceled"], [latestReview.expired, "expired"],
  ].flatMap(([count, status]) => count ? [`${count} ${status}`] : []) : [];
  return (
    <WorkspacePanel title="Owner approvals" bodyClassName="p-0">
      {latestReview ? <div className="border-b px-5 py-4 text-sm sm:px-6">
        <h3 className="font-semibold">Latest review · Round {latestReview.round}</h3>
        <p className="mt-1 text-muted-foreground">{counts.join(" · ")}</p>
      </div> : null}
      {workspace.mode === "error" ? (
        <Alert variant="destructive" className="m-5">
          <AlertTitle>Approvals unavailable</AlertTitle>
          <AlertDescription>Try again from the first page. Request {workspace.requestId}.</AlertDescription>
        </Alert>
      ) : null}
      <ul aria-label="Approval records" className="divide-y">
        {workspace.items.map((approval) => {
          const round = approvalRoundLabel(approval.approvalRound, approval.latestRound);
          const amount = formatApprovalAmount(approval.amountMinor, approval.currencyCode);
          return (
            <li key={approval.approvalRequestId} className="grid gap-3 px-5 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:px-6">
              <div>
                <Link href={`${approvalsPath}/${approval.approvalRequestId}`} className="break-words font-semibold text-primary hover:underline">
                  {approval.ownerName}
                </Link>
                <p className="text-sm text-muted-foreground">{[approvalTypeLabel(approval.approvalType), amount, round].filter(Boolean).join(" · ")}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Requested {formatWorkOrderVisitTime(approval.requestedAt, propertyTimeZone)}
                  {approval.decidedAt ? ` · Decided ${formatWorkOrderVisitTime(approval.decidedAt, propertyTimeZone)}` : ""}
                </p>
                {approval.reason ? <p className="mt-2 break-words text-sm text-muted-foreground">{approval.reason}</p> : null}
              </div>
              <ApprovalStatus status={approval.status} />
            </li>
          );
        })}
      </ul>
      <QueuePagination path={detailPath ?? `/app/maintenance/${requestId}`} view="approvals" afterId={afterId} nextId={workspace.nextId} />
    </WorkspacePanel>
  );
}
