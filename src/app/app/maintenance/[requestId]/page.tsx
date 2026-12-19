import { getStaffPhotos } from "@/lib/data/staff-photos";
import { maintenanceCategories } from "@/lib/operations/resident-maintenance-copy";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  ArrowLeft,
  Camera,
  CircleAlert,
  Receipt,
  ShieldCheck,
} from "lucide-react";
import { MetricStrip, type MetricStripItem } from "@/components/crecy/metric-strip";
import { PageHeader } from "@/components/crecy/page-header";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { WorkOrderVisitPanel } from "@/components/operations/work-order-visit-panel";
import { queueCursorId, queueRecordId } from "@/lib/data/queue-cursor";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getMaintenanceAssignees, getMaintenanceRequestPhotos, getOperatorVendorDirectory, getVendorDirectoryAccess, getOperatorWorkOrderDetail, getUnassignedMaintenanceDisposition, workOrderAssignee } from "@/lib/data/maintenance";
import { getMaintenanceWorkOrderHistory } from "@/lib/data/maintenance-work-order-history";
import { getOperatorOwnerApprovalWorkspace } from "@/lib/data/owner-approvals";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { historicalWorkOrderHref, historicalWorkOrderStatus } from "@/lib/operations/work-order-history-path";
import { formatWorkOrderVisitTime } from "@/lib/operations/work-order-visits";
import { createClient } from "@/lib/supabase/server";
import { unassignedDispositionLabels } from "@/lib/validation/maintenance";
import { AssignVendorForm } from "./assign-vendor-form";
import { CloseUnassignedMaintenanceForm } from "./close-unassigned-maintenance-form";
import { RecordCostForm } from "./record-cost-form";
import { RequestPhotos } from "./request-photos";
import { ResponsiblePersonPanel } from "./responsible-person-panel";
import { VendorSettlementPanel } from "@/components/operations/vendor-settlement-panel";
import { FollowUpPanel } from "@/components/operations/follow-up-panel";
import { ResidentNotePanel } from "./resident-note-panel";
import { WorkOrderActions } from "./work-order-actions";
import { UrgentPagePanel } from "./urgent-page-panel";
import { getMaintenancePage } from "@/lib/data/on-call";

/** Mirrors the completion command: photos are required unless the organization set the rule to false. */
async function completionEvidenceRequired(organizationId: string | null) {
  if (!organizationId) return true;
  try {
    const { data } = await (await createClient()).from("organizations").select("settings").eq("id", organizationId).maybeSingle();
    const value = (data?.settings as Record<string, unknown> | null | undefined)?.work_order_completion_evidence_required;
    return value !== false && value !== "false";
  } catch {
    // Unreadable settings: show the stricter rule; the command still decides.
    return true;
  }
}
import { WorkOrderApprovalPanel } from "./work-order-approval-panel";
import { homeLabel } from "@/lib/format/home-label";

export const dynamic = "force-dynamic";

const label = (value: string) => value.replaceAll("_", " ");
const categoryLabel = (value: string) => (maintenanceCategories["en-US"] as Record<string, string>)[value] ?? label(value);
const money = (amountMinor: number, currencyCode: string) => new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: currencyCode,
}).format(amountMinor / 100);

function priorityEmphasis(priority: string): MetricStripItem["emphasis"] {
  if (priority === "emergency") return "danger";
  if (priority === "high" || priority === "medium") return "warning";
  return "default";
}

export default async function OperatorMaintenanceDetailPage({
  params, searchParams,
}: {
  params: Promise<{ requestId: string }>;
  searchParams: Promise<{ after?: string; visitBefore?: string; workOrder?: string | string[] }>;
}) {
  const organizationId = await getActiveOrganizationId();
  const [{ requestId: pathRequestId }, query] = await Promise.all([params, searchParams]);
  const hasExactWorkOrder = query.workOrder !== undefined;
  const exactWorkOrderId = queueRecordId(query.workOrder)?.toLowerCase();
  const requestId = hasExactWorkOrder ? queueRecordId(pathRequestId)?.toLowerCase() : pathRequestId;
  if (!requestId || (hasExactWorkOrder && (!organizationId || !exactWorkOrderId))) notFound();
  const [detail, directory, vendorAccess, evidenceRequired] = await Promise.all([
    getOperatorWorkOrderDetail(organizationId, requestId),
    getOperatorVendorDirectory(organizationId),
    getVendorDirectoryAccess(organizationId),
    completionEvidenceRequired(organizationId),
  ]);

  if (detail.mode === "ready" && !detail.item) notFound();
  const item = detail.item;

  if (detail.mode === "error" || !item) {
    return (
      <div className="mx-auto max-w-[1480px] space-y-6">
        <Link href="/app/maintenance" className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          Maintenance
        </Link>
        <Alert variant="destructive">
          <CircleAlert aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>Maintenance request unavailable</AlertTitle>
          <AlertDescription>Refresh and try again. Request {detail.requestId}.</AlertDescription>
        </Alert>
      </div>
    );
  }

  const workOrder = item.workOrder;
  if (exactWorkOrderId) {
    if (detail.mode !== "ready" || item.maintenanceRequestId !== requestId || item.organizationId !== organizationId) notFound();
    if (workOrder?.workOrderId !== exactWorkOrderId || historicalWorkOrderStatus.safeParse(workOrder.status).success) {
      const history = await getMaintenanceWorkOrderHistory(organizationId, requestId, { kind: "detail", workOrderId: exactWorkOrderId });
      if (history.mode === "unavailable") {
        return <Alert variant="destructive">
          <AlertTitle>Work order history unavailable</AlertTitle>
          <AlertDescription>Refresh and try again.</AlertDescription>
        </Alert>;
      }
      const historyHref = history.mode === "detail" && history.order.id === exactWorkOrderId
        ? historicalWorkOrderHref(requestId, exactWorkOrderId, history.order.status) : null;
      if (!historyHref) notFound();
      redirect(historyHref);
    }
  }
  const canAssign = item.status === "new" || item.status === "triaged"
    || (item.status === "canceled" && item.canAssignWorkOrder !== false);
  // What this person may do here. An older read has neither flag, which means the page behaves as it
  // always did. A technician works a request assigned to them, in-house; everything else on this page
  // is dispatching, and each command refuses it from them.
  const canManage = item.canManage !== false;
  const technician = !canManage && item.canWork === true && !workOrder?.vendorId;
  const disposition = detail.mode === "ready" && organizationId && !workOrder
    ? await getUnassignedMaintenanceDisposition(organizationId, item.maintenanceRequestId)
    : null;
  const visitCursor = Number(query.visitBefore);
  const visitBefore = typeof query.visitBefore === "string" && Number.isInteger(visitCursor)
    && visitCursor >= 2 && visitCursor <= 2147483647 ? visitCursor : null;
  const afterApprovalId = queueCursorId(query.after, "approvals");
  const showEstimate = canManage && workOrder?.ownerApprovalRequired && ["draft", "assigned", "accepted", "scheduled"].includes(workOrder.status);
  const showCost = canManage && workOrder && ["awaiting_approval", "completed", "closed"].includes(workOrder.status) && !workOrder.cost;
  const [approvalWorkspace, reviewAuth, assignees, photos, staffPhotos, urgentPage] = await Promise.all([
    workOrder && canManage ? getOperatorOwnerApprovalWorkspace(organizationId, workOrder.workOrderId, afterApprovalId) : undefined,
    detail.mode === "ready" && (showEstimate || showCost || (!workOrder && canAssign && (canManage || technician)))
      ? createClient().then((client) => client.auth.getUser()).catch(() => null) : null,
    detail.mode === "ready" && organizationId ? getMaintenanceAssignees(organizationId, item.maintenanceRequestId).catch(() => null) : null,
    detail.mode === "ready" && organizationId && item.evidenceCount > 0
      ? getMaintenanceRequestPhotos(organizationId, item.maintenanceRequestId).catch(() => null) : null,
    detail.mode === "ready" && organizationId ? getStaffPhotos(organizationId).catch(() => null) : null,
    detail.mode === "ready" && organizationId && item.priorityRequested === "emergency"
      ? getMaintenancePage(organizationId, item.maintenanceRequestId).catch(() => null) : null,
  ]);
  const reviewActorId = reviewAuth?.error ? null : reviewAuth?.data.user?.id ?? null;
  const assignment = workOrderAssignee(workOrder);
  const costAmount = workOrder?.cost?.amountMinor
    ?? workOrder?.actualCostMinor
    ?? workOrder?.estimatedCostMinor
    ?? null;
  const costCurrency = workOrder?.cost?.currencyCode ?? workOrder?.currencyCode ?? null;

  const metrics: MetricStripItem[] = [
    {
      label: "Request status",
      value: label(item.status),
      detail: item.publicReference,
      emphasis: item.status === "new" ? "warning" : "brand",
    },
    {
      label: "Official priority",
      value: label(item.officialPriority),
      detail: item.priorityRequested ? `Resident requested ${label(item.priorityRequested)}` : "No resident priority supplied",
      emphasis: priorityEmphasis(item.officialPriority),
    },
    {
      label: "Work order",
      value: workOrder ? label(workOrder.status) : "Not opened",
      detail: assignment,
      emphasis: workOrder ? "brand" : "warning",
    },
    {
      label: "Cost / approval",
      value: costAmount != null && costCurrency ? money(costAmount, costCurrency) : "—",
      detail: workOrder?.ownerApprovalRequired
        ? `Owner approval ${workOrder.ownerApprovalStatus ?? "pending"}`
        : workOrder ? "No owner approval required" : "Available after work order creation",
      emphasis: costAmount != null ? "finance" : "default",
    },
  ];

  return (
    <div className="mx-auto max-w-[1480px] space-y-7">
      <PageHeader
        context={
          <Link href="/app/maintenance" className="inline-flex items-center gap-1.5 hover:text-foreground">
            <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
            Maintenance
          </Link>
        }
        title={item.title}
        description={`${homeLabel(item.propertyName, item.unitCode)} · ${categoryLabel(item.category)}`}
        meta={`Reported ${formatWorkOrderVisitTime(item.createdAt, item.propertyTimeZone)}`}
        actions={
          <div className="flex flex-wrap gap-2">
            {detail.mode === "ready" ? <Button asChild variant="outline" size="sm">
              <Link href={`/app/maintenance/${item.maintenanceRequestId}/work-orders`}>Work order history</Link>
            </Button> : null}
            <Badge variant={item.status === "new" ? "warning" : "info"}>{label(item.status)}</Badge>
            <Badge variant="neutral">Priority · {label(item.officialPriority)}</Badge>
          </div>
        }
      />

      {urgentPage?.paged && organizationId ? (
        <UrgentPagePanel
          requestId={item.maintenanceRequestId}
          organizationId={organizationId}
          canAnswer={canManage || item.canWork === true}
          page={{
            pagedNames: urgentPage.pagedNames,
            pagedAtLabel: formatWorkOrderVisitTime(urgentPage.pagedAt, item.propertyTimeZone),
            onCall: urgentPage.onCall,
            acknowledgedBy: urgentPage.acknowledgedAt ? urgentPage.acknowledgedBy ?? "A team member" : null,
            acknowledgedAtLabel: urgentPage.acknowledgedAt ? formatWorkOrderVisitTime(urgentPage.acknowledgedAt, item.propertyTimeZone) : null,
            escalatedCount: urgentPage.escalatedAt ? urgentPage.escalatedCount : null,
          }}
        />
      ) : null}

      {detail.mode === "setup" ? (
        <Alert variant="info">
          <ShieldCheck aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>Work order preview</AlertTitle>
          <AlertDescription>This sample shows the assignment and status controls until Supabase is connected.</AlertDescription>
        </Alert>
      ) : null}

      <MetricStrip items={metrics} />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.22fr)_minmax(360px,.78fr)]">
        <div className="space-y-6">
          <WorkspacePanel
            title="Resident report"
            description="The original issue and access context remain visible beside the official operator state."
            bodyClassName="p-5 sm:p-6"
          >
            <p className="text-sm leading-7">{item.description}</p>
            <dl className="mt-5 grid border-y sm:grid-cols-3">
              <div className="py-3 sm:pr-4">
                <dt className="text-xs text-muted-foreground">Requested priority</dt>
                <dd className="mt-1 text-sm font-semibold">{item.priorityRequested ? label(item.priorityRequested) : "Not set"}</dd>
              </div>
              <div className="border-t py-3 sm:border-t-0 sm:border-l sm:px-4">
                <dt className="text-xs text-muted-foreground">Access instructions</dt>
                <dd className="mt-1 text-sm font-semibold">{item.accessPermission ?? "None recorded"}</dd>
              </div>
              <div className="border-t py-3 sm:border-t-0 sm:border-l sm:pl-4">
                <dt className="text-xs text-muted-foreground">Resident evidence</dt>
                <dd className="mt-1 flex items-center gap-1.5 text-sm font-semibold">
                  <Camera aria-hidden="true" className="h-3.5 w-3.5" />
                  {item.evidenceCount} photo{item.evidenceCount === 1 ? "" : "s"}
                </dd>
              </div>
            </dl>
            {item.evidenceCount > 0 ? (
              <RequestPhotos requestId={item.maintenanceRequestId} photos={photos} timeZone={item.propertyTimeZone} />
            ) : null}
          </WorkspacePanel>

          {workOrder ? (
            <WorkspacePanel
              title={`Work order ${workOrder.publicReference}`}
              description={assignment}
              actions={
                workOrder.ownerApprovalRequired
                  ? <Badge variant={workOrder.ownerApprovalStatus === "approved" ? "success" : "warning"}>Owner approval {workOrder.ownerApprovalStatus ?? "pending"}</Badge>
                  : undefined
              }
              bodyClassName="p-0"
            >
              <dl className="divide-y">
                <div className="grid gap-2 px-5 py-4 sm:grid-cols-[170px_minmax(0,1fr)] sm:px-6">
                  <dt className="text-xs font-medium text-muted-foreground">Scope</dt>
                  <dd className="text-sm leading-6">{workOrder.scope}</dd>
                </div>
                <div className="grid gap-2 px-5 py-4 sm:grid-cols-[170px_minmax(0,1fr)] sm:px-6">
                  <dt className="text-xs font-medium text-muted-foreground">Schedule</dt>
                  <dd className="text-sm">
                    {workOrder.scheduledStart ? <>
                      <time dateTime={workOrder.scheduledStart}>{formatWorkOrderVisitTime(workOrder.scheduledStart, item.propertyTimeZone)}</time>
                      {" – "}
                      {workOrder.scheduledEnd ? <time dateTime={workOrder.scheduledEnd}>{formatWorkOrderVisitTime(workOrder.scheduledEnd, item.propertyTimeZone)}</time> : "open-ended"}
                    </> : "Not scheduled"}
                  </dd>
                </div>
                <div className="grid gap-2 px-5 py-4 sm:grid-cols-[170px_minmax(0,1fr)] sm:px-6">
                  <dt className="text-xs font-medium text-muted-foreground">Cost record</dt>
                  <dd className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                    {workOrder.estimatedCostMinor !== null && workOrder.currencyCode
                      ? <span>Estimate {money(workOrder.estimatedCostMinor, workOrder.currencyCode)}</span>
                      : null}
                    {workOrder.actualCostMinor !== null && workOrder.currencyCode
                      ? <span>Actual {money(workOrder.actualCostMinor, workOrder.currencyCode)}</span>
                      : null}
                    {workOrder.cost
                      ? <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--finance-accent)]"><Receipt aria-hidden="true" className="h-3.5 w-3.5" />Posted {money(workOrder.cost.amountMinor, workOrder.cost.currencyCode)}</span>
                      : null}
                    {workOrder.estimatedCostMinor === null && workOrder.actualCostMinor === null && !workOrder.cost
                      ? <span className="text-muted-foreground">No cost recorded</span>
                      : null}
                  </dd>
                </div>
                {workOrder.completionSummary ? (
                  <div className="grid gap-2 px-5 py-4 sm:grid-cols-[170px_minmax(0,1fr)] sm:px-6">
                    <dt className="text-xs font-medium text-muted-foreground">Completion notes <span className="font-normal">(staff only)</span></dt>
                    <dd className="text-sm leading-6">{workOrder.completionSummary}</dd>
                  </div>
                ) : null}
                {workOrder.residentNote ? (
                  <div className="grid gap-2 px-5 py-4 sm:grid-cols-[170px_minmax(0,1fr)] sm:px-6">
                    <dt className="text-xs font-medium text-muted-foreground">Note for the resident</dt>
                    <dd className="whitespace-pre-line text-sm leading-6">{workOrder.residentNote}</dd>
                  </div>
                ) : null}
                {workOrder.canceledReason ? (
                  <div className="grid gap-2 px-5 py-4 sm:grid-cols-[170px_minmax(0,1fr)] sm:px-6">
                    <dt className="text-xs font-medium text-muted-foreground">Cancellation</dt>
                    <dd className="text-sm leading-6">{workOrder.canceledReason}</dd>
                  </div>
                ) : null}
              </dl>
            </WorkspacePanel>
          ) : null}

          <WorkOrderApprovalPanel requestId={requestId} afterId={afterApprovalId} workspace={approvalWorkspace} propertyTimeZone={item.propertyTimeZone} />
        </div>

        <aside aria-label="Maintenance actions" className="order-first space-y-6 xl:order-none xl:sticky xl:top-28 xl:self-start">
          {item.assignee !== undefined ? (
            <ResponsiblePersonPanel key={`${item.maintenanceRequestId}:${assignees?.version ?? 0}`}
              organizationId={item.organizationId} requestId={item.maintenanceRequestId}
              assignee={item.assignee} assignees={assignees} disabled={detail.mode !== "ready"}
              membersWithPhoto={staffPhotos?.photos?.membersWithPhoto ?? []} />
          ) : null}
          {workOrder ? (
            <>
              {canManage || technician ? <WorkOrderActions
                key={`${workOrder.workOrderId}:${workOrder.version}`}
                workOrderId={workOrder.workOrderId}
                organizationId={item.organizationId}
                status={workOrder.status}
                version={workOrder.version}
                disabled={detail.mode !== "ready"}
                technician={technician}
                evidenceRequired={evidenceRequired}
                costRecorded={workOrder.actualCostMinor !== null}
              /> : null}
              {(canManage || technician) && ["awaiting_approval", "completed", "closed"].includes(workOrder.status) ? (
                <ResidentNotePanel key={`note:${workOrder.workOrderId}:${workOrder.residentNote ?? ""}`}
                  workOrderId={workOrder.workOrderId} organizationId={item.organizationId}
                  note={workOrder.residentNote} status={workOrder.status} disabled={detail.mode !== "ready"} />
              ) : null}
              {detail.mode === "ready" && organizationId && canManage ? (
                <FollowUpPanel organizationId={organizationId} kind="work_order" resourceId={workOrder.workOrderId}
                  requestId={item.maintenanceRequestId} />
              ) : null}
              {detail.mode === "ready" && organizationId ? (
                <WorkOrderVisitPanel organizationId={organizationId} workOrderId={workOrder.workOrderId}
                  requestId={item.maintenanceRequestId} beforeVersion={visitBefore} propertyTimeZone={item.propertyTimeZone} />
              ) : null}
              {detail.mode === "ready" && organizationId && workOrder.cost && canManage ? (
                <VendorSettlementPanel organizationId={organizationId} workOrderId={workOrder.workOrderId} requestId={item.maintenanceRequestId} />
              ) : null}
              {showEstimate ? (
                <RecordCostForm
                  key={`${workOrder.workOrderId}:estimate:${workOrder.version}`}
                  workOrderId={workOrder.workOrderId}
                  organizationId={item.organizationId}
                  actorId={reviewActorId}
                  version={workOrder.version}
                  mode="estimate"
                  defaultCurrencyCode={workOrder.currencyCode}
                  suggestedAmountMinor={workOrder.estimatedCostMinor}
                  disabled={detail.mode !== "ready"}
                />
              ) : null}
              {showCost ? (
                <RecordCostForm
                  workOrderId={workOrder.workOrderId}
                  organizationId={item.organizationId}
                  actorId={reviewActorId}
                  version={workOrder.version}
                  mode={workOrder.status === "awaiting_approval" ? "cost-approval" : "cost"}
                  defaultCurrencyCode={workOrder.currencyCode}
                  suggestedAmountMinor={workOrder.actualCostMinor ?? workOrder.estimatedCostMinor}
                  disabled={detail.mode !== "ready"}
                />
              ) : null}
            </>
          ) : canAssign && (canManage || technician) ? (
            <AssignVendorForm
              maintenanceRequestId={item.maintenanceRequestId}
              organizationId={item.organizationId}
              actorId={reviewActorId}
              vendors={technician ? [] : directory.vendors}
              disabled={detail.mode !== "ready"}
              inHouseOnly={technician}
              canAddVendor={vendorAccess.canManage}
            />
          ) : null}
          {disposition?.canClose && organizationId ? <CloseUnassignedMaintenanceForm
            key={disposition.version}
            organizationId={organizationId}
            requestId={item.maintenanceRequestId}
            version={disposition.version}
            operationKey={crypto.randomUUID()}
          /> : null}
          {disposition?.receipt ? <WorkspacePanel
            title="Closed without a work order"
            description={`Recorded ${formatWorkOrderVisitTime(disposition.receipt.recordedAt, item.propertyTimeZone)}`}
            bodyClassName="space-y-2 p-5"
          >
            <p className="text-sm font-semibold">{unassignedDispositionLabels[disposition.receipt.disposition]}</p>
            {disposition.receipt.reason ? <p className="whitespace-pre-wrap break-words text-sm">{disposition.receipt.reason}</p> : null}
          </WorkspacePanel> : null}
        </aside>
      </div>
    </div>
  );
}
