import { maintenanceCategories } from "@/lib/operations/resident-maintenance-copy";
import Link from "next/link";
import {
  ArrowRight,
  Camera,
  CircleAlert,
  CircleCheckBig,
  ShieldCheck,
} from "lucide-react";
import { EmptyState } from "@/components/crecy/empty-state";
import { MetricStrip, type MetricStripItem } from "@/components/crecy/metric-strip";
import { OperatorAttentionRail, type OperatorAttentionItem } from "@/components/crecy/operator-attention-rail";
import { PageHeader } from "@/components/crecy/page-header";
import { QueueFilters, QueuePagination } from "@/components/crecy/queue-navigation";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { queueCursorId } from "@/lib/data/queue-cursor";
import { getOperatorMaintenanceWorkspace, responsibleLabel, workOrderAssignee, type OperatorMaintenanceItem, type OperatorMaintenanceView } from "@/lib/data/maintenance";
import { getActiveOrganizationId, getOrganizationContext } from "@/lib/organization/context";
import { formatWorkOrderVisitTime } from "@/lib/operations/work-order-visits";
import type { Metadata } from "next";
import { homeLabel, unitLabel } from "@/lib/format/home-label";

export const dynamic = "force-dynamic";

const label = (value: string) => value.replaceAll("_", " ");
const categoryLabel = (value: string) => (maintenanceCategories["en-US"] as Record<string, string>)[value] ?? label(value);

function MissingTarget({ item }: { item: OperatorMaintenanceItem }) {
  if (item.targetAt || ["closed", "canceled", "completed"].includes(item.status)) return null;
  return <Badge variant="warning" className="mt-1">Target date needed</Badge>;
}

function priority(value: string): OperatorAttentionItem["priority"] {
  if (value === "emergency") return "critical";
  if (value === "high") return "high";
  if (value === "medium") return "medium";
  if (value === "low") return "low";
  return "neutral";
}

function queueItem(item: OperatorMaintenanceItem): OperatorAttentionItem {
  return {
    title: item.title,
    href: `/app/maintenance/${item.maintenanceRequestId}`,
    priority: priority(item.officialPriority),
    meta: (
      <>
        {homeLabel(item.propertyName, item.unitCode)} · {categoryLabel(item.category)}
        <span aria-hidden="true"> · </span>
        {item.description}
        <span aria-hidden="true"> · </span>
        <span className="inline-flex items-center gap-1">
          <Camera aria-hidden="true" className="h-3.5 w-3.5" />
          {item.evidenceCount}
        </span>
      </>
    ),
    status: (
      <Badge variant={item.status === "new" ? "warning" : "info"}>
        {label(item.status)}
      </Badge>
    ),
  };
}

const filters = [
  { value: "open", label: "Open" },
  { value: "mine", label: "My work" },
  { value: "untriaged", label: "Needs triage" },
  { value: "assigned", label: "Assigned" },
  { value: "overdue", label: "Overdue" },
  { value: "history", label: "History" },
] as const satisfies ReadonlyArray<{ value: OperatorMaintenanceView; label: string }>;

export const metadata: Metadata = { title: "Maintenance" };

export default async function OperatorMaintenancePage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; after?: string }>;
}) {
  const [organizationId, params, context] = await Promise.all([getActiveOrganizationId(), searchParams, getOrganizationContext()]);
  // A technician lands on their own jobs; everyone else lands on the whole queue.
  const technician = context.active?.roleCode === "maintenance_technician";
  const view = filters.find((filter) => filter.value === params.view)?.value ?? (technician ? "mine" : "open");
  const afterId = queueCursorId(params.after, view);
  const workspace = await getOperatorMaintenanceWorkspace(organizationId, view, afterId);
  const showOverview = !technician && view === "open" && !afterId && workspace.mode !== "error";
  const unassigned = workspace.items.filter((item) => item.status === "new").slice(0, 5);
  const activeWork = workspace.items.filter((item) => (
    item.workOrder && !["completed", "closed", "canceled"].includes(item.workOrder.status)
  )).slice(0, 5);
  const path = "/app/maintenance";

  const metrics: MetricStripItem[] = technician ? [
    {
      label: "My open jobs",
      value: workspace.summary.mine,
      detail: "Assigned to you and not finished",
      emphasis: workspace.summary.mine > 0 ? "brand" : "default",
    },
    {
      label: "Open at my buildings",
      value: workspace.summary.open,
      detail: "Every unresolved request you can see",
    },
    {
      label: "Overdue",
      value: workspace.summary.overdue,
      detail: "Past a recorded operating target",
      emphasis: workspace.summary.overdue > 0 ? "danger" : "default",
    },
  ] : [
    {
      label: "Open requests",
      value: workspace.summary.open,
      detail: "Current unresolved resident issues",
      emphasis: workspace.summary.open > 0 ? "brand" : "default",
    },
    {
      label: "Needs triage",
      value: workspace.summary.untriaged,
      detail: "No work order has been opened yet",
      emphasis: workspace.summary.untriaged > 0 ? "warning" : "default",
    },
    {
      label: "Overdue",
      value: workspace.summary.overdue,
      detail: "Past a recorded operating target",
      emphasis: workspace.summary.overdue > 0 ? "danger" : "default",
    },
    {
      label: "Assigned work",
      value: workspace.summary.assigned,
      detail: "Requests with an active work order",
    },
  ];

  return (
    <div className="mx-auto max-w-[1480px] space-y-7">
      <PageHeader
        context="Operations"
        title={technician ? "My work" : "Maintenance"}
        description={technician
          ? "The repairs assigned to you. Open a job to book the visit, start it, and finish it with a summary and photos."
          : "Triage resident reports, open work orders, coordinate vendors, and keep completion evidence tied to the official record."}
        meta={workspace.mode === "ready" ? `${workspace.summary.open + workspace.summary.history} ${workspace.summary.open + workspace.summary.history === 1 ? "request" : "requests"} in this workspace scope` : undefined}
        actions={technician ? undefined : <Button asChild variant="outline" size="sm"><Link href="/app/maintenance/on-call">On-call schedule</Link></Button>}
      />

      {workspace.mode === "setup" ? (
        <Alert variant="info">
          <ShieldCheck aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>Maintenance preview</AlertTitle>
          <AlertDescription>This sample shows the operator intake queue until Supabase is connected.</AlertDescription>
        </Alert>
      ) : null}

      {workspace.mode === "error" ? (
        <Alert variant="destructive">
          <CircleAlert aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>Maintenance unavailable</AlertTitle>
          <AlertDescription>Try again from the <Link className="font-semibold underline" href={{ pathname: path, query: { view } }}>first page</Link>. Request {workspace.requestId}.</AlertDescription>
        </Alert>
      ) : null}

      {workspace.mode !== "error" ? <MetricStrip items={metrics} /> : null}

      {showOverview ? <div className="grid gap-6 xl:grid-cols-[minmax(0,1.25fr)_minmax(340px,.75fr)]">
        <WorkspacePanel
          title="Intake & triage"
          description={`${workspace.summary.untriaged} waiting for an official work order.`}
          actions={<Button asChild variant="outline" size="sm"><Link href={path + "?view=untriaged"}>View triage</Link></Button>}
          bodyClassName="px-4 sm:px-5"
        >
          {unassigned.length ? (
            <OperatorAttentionRail items={unassigned.map(queueItem)} />
          ) : (
            <EmptyState
              icon={CircleCheckBig}
              title={workspace.summary.untriaged ? "No triage items on this page" : "Triage queue is clear"}
              className="py-10"
            />
          )}
        </WorkspacePanel>

        <WorkspacePanel
          title="Work in motion"
          description={`${workspace.summary.assigned} requests have active work orders.`}
          actions={<Button asChild variant="outline" size="sm"><Link href={path + "?view=assigned"}>View assigned</Link></Button>}
          bodyClassName="p-0"
        >
          {activeWork.length ? (
            <div className="divide-y">
              {activeWork.map((item) => {
                const workOrder = item.workOrder!;
                return (
                  <Link
                    key={item.maintenanceRequestId}
                    href={`/app/maintenance/${item.maintenanceRequestId}`}
                    className="group block px-5 py-4 transition-colors hover:bg-[var(--brand-subtle)]"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold tracking-[-0.01em] group-hover:text-primary">{item.title}</p>
                        <p className="mt-1 text-xs text-muted-foreground">{homeLabel(item.propertyName, item.unitCode)}</p>
                      </div>
                      <Badge variant={workOrder.status === "completed" || workOrder.status === "closed" ? "success" : "info"}>
                        {label(workOrder.status)}
                      </Badge>
                    </div>
                    <div className="mt-3 grid gap-1 text-xs text-muted-foreground">
                      <span>{workOrderAssignee(workOrder)}</span>
                      {workOrder.scheduledStart ? <time dateTime={workOrder.scheduledStart}>{formatWorkOrderVisitTime(workOrder.scheduledStart, item.propertyTimeZone)}</time> : <span>Schedule pending</span>}
                    </div>
                  </Link>
                );
              })}
            </div>
          ) : (
            <EmptyState
              title={workspace.summary.assigned ? "No assigned items on this page" : "No assigned work yet"}
              className="py-10"
            />
          )}
        </WorkspacePanel>
      </div> : null}

      <WorkspacePanel
        title="Request register"
        description="Resident-requested urgency and official operator priority."
        bodyClassName="p-0"
      >
        <div className="border-b px-5 py-4"><QueueFilters path={path} view={view} filters={filters} /></div>
        {workspace.items.length ? (
          /* Six columns at 860px left a phone showing only the request title, with the property,
             the official priority and the work-order state all past the right edge. Narrow
             containers keep the title, the work-order state and the link, and fold the property and
             the priority into the title cell so nothing an operator triages on is lost. */
          <div role="region" aria-label="Maintenance requests" tabIndex={0} className="@container overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40">
            <div className="divide-y @xl:hidden">
              {workspace.items.map((item) => (
                <Link
                  key={item.maintenanceRequestId}
                  href={"/app/maintenance/" + item.maintenanceRequestId}
                  data-mobile-record
                  className="group block px-5 py-4 transition-colors hover:bg-[var(--brand-subtle)] active:bg-[var(--brand-subtle)] sm:px-6"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold tracking-[-0.01em]">{item.title}</p>
                      <p className="mt-1 text-xs leading-5 text-muted-foreground">
                        {homeLabel(item.propertyName, item.unitCode)}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">{item.publicReference} · {categoryLabel(item.category)}</p>
                    </div>
                    <ArrowRight aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
                  </div>

                  <div className="mt-4 grid grid-cols-2 gap-3 border-t pt-3">
                    <div>
                      <p className="text-[0.7rem] font-medium uppercase tracking-wide text-muted-foreground">Official priority</p>
                      <p className="mt-1 text-sm font-semibold">{label(item.officialPriority)}</p>
                    </div>
                    <div>
                      <p className="text-[0.7rem] font-medium uppercase tracking-wide text-muted-foreground">Work order</p>
                      <div className="mt-1">
                        {item.workOrder ? <Badge variant="info">{label(item.workOrder.status)}</Badge> : <Badge variant={item.status === "new" ? "warning" : "neutral"}>{item.status === "new" ? "Needs triage" : label(item.status)}</Badge>}
                        <MissingTarget item={item} />
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 flex items-center justify-between gap-3 text-xs text-muted-foreground">
                    <span>{[responsibleLabel(item), workOrderAssignee(item.workOrder)].filter(Boolean).join(" · ")}</span>
                    <span className="inline-flex items-center gap-1"><Camera aria-hidden="true" className="h-3.5 w-3.5" />{item.evidenceCount} evidence</span>
                  </div>
                </Link>
              ))}
            </div>

            <table className="hidden w-full border-collapse text-left text-sm @xl:table @xl:min-w-[860px]">
              <thead className="border-b bg-[var(--surface-subtle)]/70 text-xs font-medium text-muted-foreground">
                <tr>
                  <th scope="col" className="px-5 py-3 sm:px-6">Request</th>
                  <th scope="col" className="hidden px-4 py-3 @xl:table-cell">Property</th>
                  <th scope="col" className="hidden px-4 py-3 @xl:table-cell">Requested</th>
                  <th scope="col" className="hidden px-4 py-3 @xl:table-cell">Official</th>
                  <th scope="col" className="px-4 py-3">Work order</th>
                  <th scope="col" className="w-12 px-4 py-3"><span className="sr-only">Open</span></th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {workspace.items.map((item) => (
                  <tr key={item.maintenanceRequestId} className="group transition-colors hover:bg-[var(--brand-subtle)]">
                    <td className="px-5 py-4 sm:px-6">
                      <Link href={`/app/maintenance/${item.maintenanceRequestId}`} className="font-semibold tracking-[-0.01em] group-hover:text-primary">
                        {item.title}
                      </Link>
                      <p className="mt-1 text-xs text-muted-foreground">{item.publicReference} · {categoryLabel(item.category)}</p>
                      {/* Shown only while the Property and Official columns are collapsed, so the
                          same facts are never announced twice. */}
                      <p className="mt-1 text-xs text-muted-foreground @xl:hidden">{homeLabel(item.propertyName, item.unitCode)}</p>
                      <p className="mt-1 text-xs font-medium text-foreground @xl:hidden">Priority: {label(item.officialPriority)}</p>
                    </td>
                    <td className="hidden px-4 py-4 @xl:table-cell">
                      <p className="font-medium">{item.propertyName}</p>
                      <p className="mt-1 text-xs text-muted-foreground">{unitLabel(item.unitCode)}</p>
                    </td>
                    <td className="hidden px-4 py-4 text-muted-foreground @xl:table-cell">{item.priorityRequested ? label(item.priorityRequested) : "Not set"}</td>
                    <td className="hidden px-4 py-4 @xl:table-cell">
                      <span className="font-semibold">{label(item.officialPriority)}</span>
                    </td>
                    <td className="px-4 py-4">
                      {item.workOrder ? (
                        <div>
                          <Badge variant="info">{label(item.workOrder.status)}</Badge>
                          <p className="mt-1 text-xs text-muted-foreground">{workOrderAssignee(item.workOrder)}</p>
                        </div>
                      ) : (
                        <Badge variant={item.status === "new" ? "warning" : "neutral"}>{item.status === "new" ? "Needs triage" : label(item.status)}</Badge>
                      )}
                      {responsibleLabel(item) ? <p className="mt-1 text-xs text-muted-foreground">{responsibleLabel(item)}</p> : null}
                      <MissingTarget item={item} />
                    </td>
                    <td className="px-4 py-4 text-right">
                      <Link
                        href={`/app/maintenance/${item.maintenanceRequestId}`}
                        aria-label={`Open ${item.title}`}
                        className="inline-flex text-muted-foreground transition-colors hover:text-primary"
                      >
                        <ArrowRight aria-hidden="true" className="h-4 w-4" />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : workspace.mode !== "error" ? (
          <EmptyState icon={CircleCheckBig} title={view === "mine" ? "Nothing is assigned to you right now" : "No maintenance requests in this view"} />
        ) : null}
        <QueuePagination path={path} view={view} afterId={afterId} nextId={workspace.nextId} />
      </WorkspacePanel>
    </div>
  );
}
