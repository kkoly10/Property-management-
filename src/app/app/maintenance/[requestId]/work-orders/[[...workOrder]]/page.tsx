import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { QueuePagination } from "@/components/crecy/queue-navigation";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { WorkOrderVisitPanel } from "@/components/operations/work-order-visit-panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getMaintenanceWorkOrderHistory, maintenanceWorkOrderHistoryView } from "@/lib/data/maintenance-work-order-history";
import { getOperatorOwnerApprovalWorkspace } from "@/lib/data/owner-approvals";
import { queueCursorId, queueRecordId } from "@/lib/data/queue-cursor";
import { formatWorkOrderVisitTime } from "@/lib/operations/work-order-visits";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { WorkOrderApprovalPanel } from "../../work-order-approval-panel";

export const dynamic = "force-dynamic";

export default async function MaintenanceWorkOrderHistoryPage({ params, searchParams }: {
  params: Promise<{ requestId: string; workOrder?: string[] }>;
  searchParams: Promise<{ after?: string | string[]; visitBefore?: string | string[] }>;
}) {
  const [{ requestId, workOrder }, query, organizationId] = await Promise.all([params, searchParams, getActiveOrganizationId()]);
  const request = queueRecordId(requestId)?.toLowerCase();
  const order = queueRecordId(workOrder?.[0])?.toLowerCase();
  if (!organizationId || !request || (workOrder && (!order || workOrder.length !== 1))) notFound();

  const requestPath = `/app/maintenance/${request}`;
  const historyPath = `${requestPath}/work-orders`;
  const history = await getMaintenanceWorkOrderHistory(organizationId, request,
    order ? { kind: "detail", workOrderId: order } : { kind: "list", after: query.after });
  if (history.mode === "missing") notFound();
  const record = history.mode === "detail"
    ? await renderHistoricalWorkOrder(organizationId, request, `${historyPath}/${history.order.id}`, history, query) : null;

  return <div className="mx-auto max-w-4xl space-y-6">
    <Button asChild variant="ghost" size="sm"><Link href={order ? historyPath : requestPath}>
      <ArrowLeft aria-hidden="true" className="h-4 w-4" />{order ? "Work order history" : "Maintenance request"}
    </Link></Button>
    <PageHeader title={history.mode === "detail" ? `Work order ${history.order.public_reference}` : "Work order history"}
      description={"title" in history ? history.title : undefined} />
    {history.mode === "unavailable" ? <Alert variant="destructive">
      <AlertTitle>Work order history unavailable</AlertTitle>
      <AlertDescription>Refresh and try again.</AlertDescription>
    </Alert> : history.mode === "invalidCursor" ? <Alert variant="info">
      <AlertTitle>This work order history page is unavailable</AlertTitle>
      <AlertDescription><Link href={historyPath} className="font-medium underline">Start from the first page</Link></AlertDescription>
    </Alert> : history.mode === "list" ? <>
      <p className="text-sm text-muted-foreground">Showing {history.items.length} of {history.total} historical work orders.</p>
      {history.items.length ? <ul aria-label="Historical work orders" className="divide-y rounded-xl border bg-card">
        {history.items.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <Link href={`${historyPath}/${item.id}`} className="font-medium text-primary hover:underline">{item.public_reference}</Link>
            <p className="mt-1 text-sm text-muted-foreground">
              Recorded <time dateTime={item.created_at}>{formatWorkOrderVisitTime(item.created_at, history.propertyTimeZone)}</time>
            </p>
          </div>
          <Badge variant="neutral">{item.status === "canceled" ? "Canceled" : "Closed"}</Badge>
        </li>)}
      </ul> : <p className="text-sm text-muted-foreground">{history.after ? "No work orders on this page." : "No canceled or closed work orders for this request."}</p>}
      <QueuePagination path={historyPath} view={maintenanceWorkOrderHistoryView} afterId={history.after} nextId={history.nextId} />
    </> : record}
  </div>;
}

type HistoricalDetail = Extract<Awaited<ReturnType<typeof getMaintenanceWorkOrderHistory>>, { mode: "detail" }>;

async function renderHistoricalWorkOrder(
  organizationId: string, requestId: string, path: string, detail: HistoricalDetail,
  query: { after?: string | string[]; visitBefore?: string | string[] },
) {
  const { order, propertyTimeZone } = detail;
  const after = queueCursorId(query.after, "approvals");
  const approvals = await getOperatorOwnerApprovalWorkspace(organizationId, order.id, after);
  const cursor = typeof query.visitBefore === "string" ? Number(query.visitBefore) : NaN;
  const beforeVersion = Number.isInteger(cursor) && cursor >= 2 && cursor <= 2147483647 ? cursor : null;
  return <>
    <WorkspacePanel title="Recorded work" actions={<Badge variant="neutral">{order.status === "canceled" ? "Canceled" : "Closed"}</Badge>}>
      <dl className="space-y-4 text-sm">
        <div><dt className="font-medium">Scope</dt><dd className="whitespace-pre-wrap break-words">{order.scope}</dd></div>
        {order.canceled_reason ? <div><dt className="font-medium">Cancellation reason</dt>
          <dd className="whitespace-pre-wrap break-words">{order.canceled_reason}</dd></div> : null}
        {order.scheduled_start ? <div><dt className="font-medium">Last recorded schedule</dt><dd>
          <time dateTime={order.scheduled_start}>{formatWorkOrderVisitTime(order.scheduled_start, propertyTimeZone)}</time>
          {order.scheduled_end && <> – <time dateTime={order.scheduled_end}>{formatWorkOrderVisitTime(order.scheduled_end, propertyTimeZone)}</time></>}
        </dd></div> : null}
        {order.completion_summary ? <div><dt className="font-medium">Completion notes</dt>
          <dd className="whitespace-pre-wrap break-words">{order.completion_summary}</dd></div> : null}
        {order.completed_at ? <div><dt className="font-medium">Recorded completion</dt>
          <dd><time dateTime={order.completed_at}>{formatWorkOrderVisitTime(order.completed_at, propertyTimeZone)}</time></dd></div> : null}
      </dl>
    </WorkspacePanel>
    <WorkOrderVisitPanel organizationId={organizationId} requestId={requestId} workOrderId={order.id}
      beforeVersion={beforeVersion} propertyTimeZone={propertyTimeZone} historyPath={path} />
    <WorkOrderApprovalPanel requestId={requestId} afterId={after} workspace={approvals} detailPath={path} propertyTimeZone={propertyTimeZone} />
  </>;
}
