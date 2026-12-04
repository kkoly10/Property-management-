import Link from "next/link";
import { ArrowRight, FileCheck2 } from "lucide-react";
import { EmptyState } from "@/components/crecy/empty-state";
import { PageHeader } from "@/components/crecy/page-header";
import { QueueFilters, QueuePagination } from "@/components/crecy/queue-navigation";
import { OwnerShell } from "@/components/owner/owner-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { getOwnerApprovalWorkspace } from "@/lib/data/owner-approvals";
import { queueCursorId } from "@/lib/data/queue-cursor";

export const dynamic = "force-dynamic";

const path = "/owner/approvals";
const label = (value: string) => value.replaceAll("_", " ");
const filters = [{ value: "pending", label: "Pending" }, { value: "history", label: "History" }];
const formatDate = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });

export default async function OwnerApprovalsPage({ searchParams }: { searchParams: Promise<{ view?: string; after?: string }> }) {
  const params = await searchParams;
  const view = params.view === "history" ? "history" : "pending";
  const afterId = queueCursorId(params.after, view);
  const workspace = await getOwnerApprovalWorkspace(view, afterId);

  return (
    <OwnerShell chromeTitle="Owner decisions" chromeDescription="Work-order approvals and decisions">
      <div className="space-y-6">
        <PageHeader
          title="Approvals"
          description={workspace.mode !== "error"
            ? `${workspace.summary.pending} pending approval${workspace.summary.pending === 1 ? "" : "s"}`
            : "Work-order approval requests and decisions"}
        />
        <QueueFilters path={path} view={view} filters={filters} />
        {workspace.mode === "setup" ? (
          <Alert variant="info">
            <AlertTitle>Approval preview</AlertTitle>
            <AlertDescription>Decision controls require a connected owner account.</AlertDescription>
          </Alert>
        ) : null}
        {workspace.mode === "error" ? (
          <Alert variant="destructive">
            <AlertTitle>Approvals unavailable</AlertTitle>
            <AlertDescription>
              Try again from the <Link className="font-semibold underline" href={{ pathname: path, query: { view } }}>first page</Link>. Request {workspace.requestId}.
            </AlertDescription>
          </Alert>
        ) : workspace.items.length ? (
          <ul aria-label="Owner approvals" className="divide-y overflow-hidden rounded-xl border bg-card">
            {workspace.items.map((item) => (
              <li key={item.approvalRequestId}>
                <Link href={`${path}/${item.approvalRequestId}`} className="group flex items-center justify-between gap-4 px-5 py-4 hover:bg-[var(--brand-subtle)]">
                  <div className="min-w-0">
                    <p className="font-semibold group-hover:text-primary">{item.scope}</p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {item.ownerName} · {item.propertyName}{item.unitCode ? ` · Unit ${item.unitCode}` : ""} · {item.workOrderReference}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <Badge variant={item.status === "pending" ? "warning" : item.status === "approved" ? "success" : "neutral"}>
                        {label(item.status)}
                      </Badge>
                      {item.amountMinor !== null && item.currencyCode ? (
                        <span data-financial-value>{new Intl.NumberFormat("en-US", { style: "currency", currency: item.currencyCode }).format(item.amountMinor / 100)}</span>
                      ) : null}
                      <time dateTime={item.requestedAt}>{formatDate.format(new Date(item.requestedAt))}</time>
                    </div>
                  </div>
                  <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={FileCheck2} title={view === "pending" ? "No pending approvals" : "No approval history"} />
        )}
        <QueuePagination path={path} view={view} afterId={afterId} nextId={workspace.nextId} />
      </div>
    </OwnerShell>
  );
}
