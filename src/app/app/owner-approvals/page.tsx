import Link from "next/link";
import { ArrowRight, FileCheck2 } from "lucide-react";
import { EmptyState } from "@/components/crecy/empty-state";
import { PageHeader } from "@/components/crecy/page-header";
import { QueueFilters, QueuePagination } from "@/components/crecy/queue-navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { getOperatorOwnerApprovalPage } from "@/lib/data/owner-approvals";
import { queueCursorId } from "@/lib/data/queue-cursor";
import { getOrganizationContext } from "@/lib/organization/context";
import { ApprovalStatus, approvalsPath, approvalTypeLabel, formatApprovalAmount } from "./approval-display";
import type { Metadata } from "next";
import { homeLabel } from "@/lib/format/home-label";

export const dynamic = "force-dynamic";

const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

export const metadata: Metadata = { title: "Owner approvals" };

export default async function OperatorOwnerApprovalsPage({ searchParams }: {
  searchParams: Promise<{ view?: string; after?: string }>;
}) {
  const [context, query] = await Promise.all([getOrganizationContext(), searchParams]);
  const view = query.view === "history" ? "history" : "open";
  const afterId = queueCursorId(query.after, view);
  const organization = context.state === "active" ? context.active : null;
  const firstPage = { pathname: approvalsPath, query: { view } };
  const invalidPage = Boolean(query.after && !afterId);
  const workspace = (organization || context.state === "setup") && !invalidPage
    ? await getOperatorOwnerApprovalPage(organization?.organizationId ?? null, view, afterId) : null;
  const hasCounts = workspace && workspace.mode !== "error";
  const filters = [
    { value: "open", label: hasCounts ? `Open (${workspace.summary.open})` : "Open" },
    { value: "history", label: hasCounts ? `History (${workspace.summary.history})` : "History" },
  ];

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Owner approvals" context={organization?.displayName}
        description="Review pending work-order approvals and recorded decisions across your properties." />
      <QueueFilters path={approvalsPath} view={view} filters={filters} />
      {invalidPage || workspace?.invalidCursor ? (
        <Alert variant="info">
          <AlertTitle>Approval page unavailable</AlertTitle>
          <AlertDescription><Link className="font-semibold underline" href={firstPage}>Return to the first page</Link> to see current approvals.</AlertDescription>
        </Alert>
      ) : !workspace ? (
        <EmptyState icon={FileCheck2} title="Select a workspace to view owner approvals" />
      ) : workspace.mode === "error" ? (
        <Alert variant="destructive">
          <AlertTitle>Approvals unavailable</AlertTitle>
          <AlertDescription>Try again from the <Link className="font-semibold underline" href={firstPage}>first page</Link>. Request {workspace.requestId}.</AlertDescription>
        </Alert>
      ) : workspace.items.length ? (
        <ul aria-label={view === "open" ? "Open approvals" : "Approval history"} className="divide-y overflow-hidden rounded-xl border bg-card">
          {workspace.items.map((item) => {
            const amount = formatApprovalAmount(item.amountMinor, item.currencyCode);
            return <li key={item.approvalRequestId}>
              <Link href={`${approvalsPath}/${item.approvalRequestId}`} className="group flex items-center justify-between gap-4 px-5 py-4 hover:bg-[var(--brand-subtle)]">
                <div className="min-w-0">
                  <p className="font-semibold group-hover:text-primary">{item.workOrderReference} · {approvalTypeLabel(item.approvalType)}</p>
                  <p className="mt-1 break-words text-sm text-muted-foreground">
                    {item.ownerName} · {homeLabel(item.propertyName, item.unitCode)}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <ApprovalStatus status={item.status} />
                    {amount ? <span data-financial-value>{amount}</span> : null}
                    <time dateTime={item.requestedAt}>{date.format(new Date(item.requestedAt))}</time>
                  </div>
                </div>
                <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>;
          })}
        </ul>
      ) : (
        <EmptyState icon={FileCheck2} title={view === "open" ? "No pending approvals" : "No approval history"} />
      )}
      {hasCounts ? <QueuePagination path={approvalsPath} view={view} afterId={afterId} nextId={workspace.nextId} /> : null}
    </div>
  );
}
