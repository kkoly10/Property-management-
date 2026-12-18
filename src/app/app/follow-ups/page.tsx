import Link from "next/link";
import { Bell } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { QueueFilters } from "@/components/crecy/queue-navigation";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getOrganizationContext } from "@/lib/organization/context";
import { followUpAnchor, followUpCursor, followUpFilter, inspectionAppointmentAnchor, waitingReasons, type FollowUpCursor, type FollowUpFilter, type FollowUpItem } from "@/lib/operations/follow-up-contract";
import { getOperationalAttentionPage } from "@/lib/operations/follow-ups";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";

const queuePath = "/app/follow-ups";
const queueCopy = {
  all: { label: "All open", count: "open", empty: "No open follow-ups." },
  overdue: { label: "Overdue", count: "overdue", empty: "No overdue follow-ups." },
  waiting: { label: "Waiting", count: "waiting", empty: "No follow-ups are waiting on a response or dependency." },
};
const filters = followUpFilter.options.map((value) => ({ value, label: queueCopy[value].label }));

function queueHref(filter: FollowUpFilter, cursor?: FollowUpCursor) {
  const query = new URLSearchParams();
  if (filter !== "all") {
    query.set("view", filter);
    if (cursor) query.set("afterView", filter);
  }
  if (cursor) {
    query.set("kind", cursor.kind);
    query.set("id", cursor.resourceId);
    if (cursor.dueOn) query.set("due", cursor.dueOn);
  }
  const search = query.toString();
  return search ? `${queuePath}?${search}` : queuePath;
}

function followUpHref(item: FollowUpItem) {
  switch (item.kind) {
    case "conversation": return `/app/messages/${item.resourceId}`;
    case "work_order": return `/app/maintenance/${item.requestId}?workOrder=${item.resourceId}#${followUpAnchor(item.resourceId)}`;
    case "inspection_appointment": return `/app/tenancies/${item.tenancyId}/inspections#${inspectionAppointmentAnchor(item.resourceId)}`;
    case "inquiry":
    case "tour": {
      const section = item.kind === "inquiry" ? "inquiries" : "tours";
      return `/app/rentals/${item.unitId}/${section}?ref=${encodeURIComponent(item.label)}`;
    }
  }
}

export const metadata: Metadata = { title: "Follow-ups" };

export default async function FollowUpsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [context, search] = await Promise.all([getOrganizationContext(), searchParams]);
  const filter = followUpFilter.safeParse(search.view ?? "all");
  const view = filter.success ? filter.data : null;
  const searched = [search.kind, search.id, search.due, search.afterView].some((value) => value !== undefined);
  const cursor = followUpCursor.safeParse({ kind: search.kind, resourceId: search.id, dueOn: search.due ?? null });
  const matchesView = search.afterView === view || (view === "all" && search.afterView === undefined);
  const rejectedCursor = searched && (!cursor.success || !matchesView);
  const result = context.state === "active" && view && !rejectedCursor
    ? await getOperationalAttentionPage(context.active.organizationId, cursor.success ? cursor.data : null, view)
    : null;
  const invalidCursor = rejectedCursor || result?.mode === "invalid_cursor";
  const page = result?.mode === "ready" ? result : null;
  const last = page?.items.at(-1);
  const copy = view ? queueCopy[view] : queueCopy.all;
  const firstPage = queueHref(view ?? "all");

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Follow-ups" description="Open work orders, relationship conversations, verified prospect cases, and inspection appointments that need attention." />
      {context.state === "active" ? <QueueFilters path={queuePath} view={view ?? ""} filters={filters} /> : null}
      <WorkspacePanel title={page ? `${page.count} ${copy.count} case${page.count === 1 ? "" : "s"}` : "Attention queue"}>
        {context.state === "setup" ? <p className="text-sm text-muted-foreground">Connect Supabase to view live follow-ups.</p>
          : context.state !== "active" ? <p className="text-sm text-muted-foreground">Select an active workspace to view follow-ups.</p>
          : !view ? <p className="text-sm">This follow-up filter is unavailable. <Link href={firstPage} className="underline">Show all open cases</Link>.</p>
          : invalidCursor ? <p className="text-sm">This page link is invalid or no longer available. <Link href={firstPage} className="underline">Start at the first page</Link>.</p>
          : !page ? <p role="alert" className="text-sm">Follow-ups could not be loaded. Refresh to try again.</p>
          : !page.items.length ? <p className="text-sm text-muted-foreground">{searched ? "No more cases on this page." : copy.empty}</p>
          : (
            <ul className="divide-y">
              {page.items.map((item) => {
                const href = followUpHref(item);
                return (
                  <li key={`${item.kind}:${item.resourceId}`} className="py-4 first:pt-0 last:pb-0">
                    <Link href={href} className="flex items-start gap-3 rounded focus-visible:outline-ring">
                      <Bell aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
                      <div className="min-w-0 flex-1">
                        <p className="font-medium hover:underline">{item.label}</p>
                        <p className="text-sm text-muted-foreground">{item.propertyName}{item.assigneeLabel ? ` · ${item.assigneeLabel}` : ""}</p>
                        {item.waitingReason ? <p className="text-sm text-muted-foreground">Waiting for {waitingReasons[item.waitingReason].toLowerCase()}</p> : null}
                      </div>
                      <div className="flex max-w-[45%] shrink-0 flex-wrap justify-end gap-1">
                        {!item.assigneeLabel ? <Badge variant="warning" className="max-w-full whitespace-normal text-right">
                          {item.kind === "inspection_appointment" && item.assignmentEnded ? "Unassigned · Staff access ended" : "Unassigned"}
                        </Badge> : null}
                        <Badge variant={!item.dueOn || item.overdue ? "warning" : "neutral"} className="max-w-full whitespace-normal text-right">
                          {item.kind === "inspection_appointment" ? <time dateTime={item.startsAt}>
                            {item.overdue ? "Overdue · " : ""}{item.scheduledLocal.replace("T", " ")} · {item.timeZone}
                          </time> : item.dueOn ? <time dateTime={item.dueOn}>{item.overdue ? "Overdue · " : ""}{item.dueOn}</time> : "Follow-up date needed"}
                        </Badge>
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
      </WorkspacePanel>
      {context.state === "active" && view && !invalidCursor && (searched || (page?.hasMore && last)) ? (
        <nav aria-label="Follow-up pages" className="flex gap-2">
          {searched ? <Button variant="outline" asChild><Link href={firstPage}>First page</Link></Button> : null}
          {page?.hasMore && last ? <Button variant="outline" asChild><Link rel="next" href={queueHref(view, last)}>Next page</Link></Button> : null}
        </nav>
      ) : null}
    </div>
  );
}
