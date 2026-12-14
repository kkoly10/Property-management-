import Link from "next/link";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { Button } from "@/components/ui/button";
import { formatWorkOrderVisitTime, visitHistorySchema, visitLabels } from "@/lib/operations/work-order-visits";
import { createClient } from "@/lib/supabase/server";
import { WorkOrderVisitForm } from "./work-order-visit-form";

export async function WorkOrderVisitPanel({ organizationId, workOrderId, requestId, beforeVersion, propertyTimeZone, historyPath }: {
  organizationId: string;
  workOrderId: string;
  requestId: string;
  beforeVersion: number | null;
  propertyTimeZone?: string;
  historyPath?: string;
}) {
  const client = await createClient();
  const { data, error } = await client.rpc("get_operator_work_order_visit_history", {
    p_organization_id: organizationId, p_work_order_id: workOrderId, p_before_version: beforeVersion,
  });
  const history = visitHistorySchema.safeParse(data);
  if (error || !history.success) return (
    <WorkspacePanel title="Visit updates"><p role="alert" className="text-sm">Visit updates could not be loaded.</p></WorkspacePanel>
  );

  const { availableActions, events, nextVersion, version } = history.data;
  if ((!availableActions.length || historyPath) && !events.length && !beforeVersion) return null;
  const [firstAction, ...moreActions] = availableActions;
  const path = historyPath ?? `/app/maintenance/${requestId}`;

  return (
    <div id="visit-updates" className="scroll-mt-24">
      <WorkspacePanel title="Visit updates" description="Recorded by the property team.">
        {events.length ? (
          <ol aria-label="Recorded work-order visits" className="divide-y">
            {events.map((event) => (
              <li key={event.id} className="space-y-1 py-3 text-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="font-semibold">{visitLabels[event.action]}</p>
                  <time dateTime={event.recordedAt} className="text-xs text-muted-foreground">{formatWorkOrderVisitTime(event.recordedAt)}</time>
                </div>
                {event.previousStart && (event.action === "no_show" || event.action === "reschedule") ? (
                  <p className="text-muted-foreground">Previous visit <time dateTime={event.previousStart}>{formatWorkOrderVisitTime(event.previousStart, propertyTimeZone)}</time></p>
                ) : null}
                {event.scheduledStart && event.action === "reschedule" ? (
                  <p>New visit <time dateTime={event.scheduledStart}>{formatWorkOrderVisitTime(event.scheduledStart, propertyTimeZone)}</time></p>
                ) : null}
                <p className="whitespace-pre-wrap break-words text-muted-foreground">{event.reason}</p>
              </li>
            ))}
          </ol>
        ) : beforeVersion ? <p className="text-sm text-muted-foreground">No older visit updates.</p> : null}
        {beforeVersion || nextVersion ? (
          <nav aria-label="Visit history pages" className="flex flex-wrap gap-2 py-3">
            {beforeVersion ? <Button asChild variant="outline" size="sm"><Link href={path + "#visit-updates"}>Latest updates</Link></Button> : null}
            {nextVersion ? <Button asChild variant="outline" size="sm"><Link rel="next" href={{ pathname: path, query: { visitBefore: nextVersion }, hash: "visit-updates" }}>Older updates</Link></Button> : null}
          </nav>
        ) : null}
        {firstAction && !beforeVersion && !historyPath ? (
          <WorkOrderVisitForm key={version} organizationId={organizationId} workOrderId={workOrderId}
            version={version} actions={[firstAction, ...moreActions]} />
        ) : null}
      </WorkspacePanel>
    </div>
  );
}
