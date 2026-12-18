import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { getOperatorOwnerApprovalDetail } from "@/lib/data/owner-approvals";
import { historicalWorkOrderHref } from "@/lib/operations/work-order-history-path";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { ApprovalStatus, approvalsPath, approvalRoundLabel, approvalTypeLabel, formatApprovalAmount } from "../approval-display";
import { homeLabel } from "@/lib/format/home-label";

export const dynamic = "force-dynamic";

const timestamp = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

export default async function OperatorOwnerApprovalDetailPage({ params }: {
  params: Promise<{ approvalId: string }>;
}) {
  const [organizationId, { approvalId }] = await Promise.all([getActiveOrganizationId(), params]);
  const detail = await getOperatorOwnerApprovalDetail(organizationId, approvalId);
  if (!detail.item && detail.mode !== "error") notFound();
  const item = detail.item;
  const view = item?.status === "pending" ? "open" : "history";
  const round = approvalRoundLabel(item?.approvalRound, item?.latestRound);
  const historicalHref = item && historicalWorkOrderHref(detail.maintenanceRequestId, item.workOrderId, item.workOrderStatus);
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <Link href={{ pathname: approvalsPath, query: { view } }}><ArrowLeft aria-hidden="true" className="h-4 w-4" />Owner approvals</Link>
      </Button>
      {item ? <>
        <PageHeader title={`Approval for ${item.workOrderReference}`}
          context={`${homeLabel(item.propertyName, item.unitCode)}`}
          actions={<ApprovalStatus status={item.status} />} />
        <WorkspacePanel title="Work order" bodyClassName="space-y-3 p-5 sm:p-6">
          <p className="text-xs font-medium capitalize text-muted-foreground">{item.workOrderStatus.replaceAll("_", " ")}</p>
          <p className="whitespace-pre-wrap break-words text-sm leading-6">{item.scope}</p>
          {detail.maintenanceRequestId ? <Button asChild variant="outline" size="sm">
            <Link href={historicalHref ?? `/app/maintenance/${detail.maintenanceRequestId}`}>
              {historicalHref ? "Open historical work order" : "Open maintenance request"}
            </Link>
          </Button> : null}
        </WorkspacePanel>
        <WorkspacePanel title="Approval record" bodyClassName="space-y-5 p-5 sm:p-6">
          <dl className="grid gap-4 sm:grid-cols-2">
            <div><dt className="text-xs text-muted-foreground">Owner</dt><dd className="break-words font-medium">{item.ownerName}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Approval type</dt><dd className="font-medium">{approvalTypeLabel(item.approvalType)}</dd></div>
            {round ? <div><dt className="text-xs text-muted-foreground">Review round</dt><dd className="font-medium">{round}</dd></div> : null}
            <div><dt className="text-xs text-muted-foreground">Requested amount</dt>
              <dd className="font-medium">{formatApprovalAmount(item.amountMinor, item.currencyCode) ?? "No amount supplied"}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Requested</dt>
              <dd className="font-medium"><time dateTime={item.requestedAt}>{timestamp.format(new Date(item.requestedAt))} UTC</time></dd></div>
            {item.decidedAt ? <div><dt className="text-xs text-muted-foreground">Decided</dt>
              <dd className="font-medium"><time dateTime={item.decidedAt}>{timestamp.format(new Date(item.decidedAt))} UTC</time></dd></div> : null}
            {item.evidenceCount > 0 ? <div><dt className="text-xs text-muted-foreground">Evidence files</dt>
              <dd className="font-medium">{item.evidenceCount}</dd></div> : null}
          </dl>
          {item.reason ? <div><h3 className="text-xs text-muted-foreground">Decision note</h3>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm">{item.reason}</p></div> : null}
        </WorkspacePanel>
      </> : (
        <Alert variant="destructive">
          <AlertTitle>Approval unavailable</AlertTitle>
          <AlertDescription>Refresh and try again. Request {detail.requestId}.</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
