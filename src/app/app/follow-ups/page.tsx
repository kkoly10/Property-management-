import Link from "next/link";
import { Bell } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getOrganizationContext } from "@/lib/organization/context";
import { followUpAnchor, followUpCursor, inspectionAppointmentAnchor, waitingReasons, type FollowUpCursor, type FollowUpItem } from "@/lib/operations/follow-up-contract";
import { getOperationalAttentionPage } from "@/lib/operations/follow-ups";

export const dynamic = "force-dynamic";

function nextQuery(item: FollowUpCursor) {
  return new URLSearchParams({ kind: item.kind, id: item.resourceId, ...(item.dueOn ? { due: item.dueOn } : {}) }).toString();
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

export default async function FollowUpsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [context, search] = await Promise.all([getOrganizationContext(), searchParams]);
  const searched = Boolean(search.kind || search.id || search.due);
  const cursor = followUpCursor.safeParse({ kind: search.kind, resourceId: search.id, dueOn: search.due ?? null });
  const result = context.state === "active" && (!searched || cursor.success)
    ? await getOperationalAttentionPage(context.active.organizationId, cursor.success ? cursor.data : null)
    : null;
  const invalidCursor = context.state === "active" && ((searched && !cursor.success) || result?.mode === "invalid_cursor");
  const page = result?.mode === "ready" ? result : null;
  const last = page?.items.at(-1);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Follow-ups" description="Open work orders, relationship conversations, verified prospect cases, and inspection appointments that need attention." />
      <WorkspacePanel title={page ? `${page.count} open case${page.count === 1 ? "" : "s"}` : "Attention queue"}>
        {context.state === "setup" ? <p className="text-sm text-muted-foreground">Connect Supabase to view live follow-ups.</p>
          : context.state !== "active" ? <p className="text-sm text-muted-foreground">Select an active workspace to view follow-ups.</p>
          : invalidCursor ? <p className="text-sm">This page link is invalid or no longer available. <Link href="/app/follow-ups" className="underline">Start at the first page</Link>.</p>
          : !page ? <p role="alert" className="text-sm">Follow-ups could not be loaded. Refresh to try again.</p>
          : !page.items.length ? <p className="text-sm text-muted-foreground">{searched ? "No more cases on this page." : "No open follow-ups."}</p>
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
      {!invalidCursor && (searched || (page?.hasMore && last)) ? (
        <nav aria-label="Follow-up pages" className="flex gap-2">
          {searched ? <Button variant="outline" asChild><Link href="/app/follow-ups">First page</Link></Button> : null}
          {page?.hasMore && last ? <Button variant="outline" asChild><Link href={`/app/follow-ups?${nextQuery(last)}`}>Next page</Link></Button> : null}
        </nav>
      ) : null}
    </div>
  );
}
