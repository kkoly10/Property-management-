import { NextResponse } from "next/server";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { recordVisitSchema } from "@/lib/operations/work-order-visits";
import { getOrganizationContext } from "@/lib/organization/context";
import { originForRequestHost } from "@/lib/runtime/host";
import { createClient } from "@/lib/supabase/server";

const reply = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(request: Request, { params }: { params: Promise<{ workOrderId: string }> }) {
  const origin = request.headers.get("origin");
  const url = new URL(request.url);
  const requestOrigin = originForRequestHost(request.headers.get("host"), url.protocol) ?? url.origin;
  if (origin && origin !== requestOrigin) return reply({ error: "Return to this workspace to update the visit." }, 403);
  const workOrderId = queueRecordId((await params).workOrderId);
  const parsed = recordVisitSchema.safeParse(await request.json().catch(() => null));
  if (!workOrderId || !parsed.success) return reply({ error: "Check the visit details and try again." }, 400);
  const input = parsed.data;
  const context = await getOrganizationContext();
  if (context.state !== "active" || context.active.organizationId !== input.organizationId) {
    return reply({ error: "Open the visit in the active workspace and try again." }, 409);
  }
  const client = await createClient();
  const { data, error } = await client.rpc("record_work_order_visit_change", {
    p_organization_id: input.organizationId, p_work_order_id: workOrderId,
    p_expected_version: input.expectedVersion, p_operation_id: input.operationId, p_action: input.action,
    p_reason: input.reason, p_scheduled_start: input.scheduledStart, p_scheduled_end: input.scheduledEnd,
  });
  if (!error && data) return reply(data);
  if (error?.code === "P0002" || error?.code === "42501") return reply({ error: "This work-order visit is unavailable." }, 404);
  if (error?.code === "40001") return reply({ error: "The work order changed. Refresh to try again." }, 409);
  if (error?.code === "23505") return reply({ error: "This retry does not match the saved update. Refresh to view the visit." }, 409);
  switch (error?.message) {
    case "WORK_ORDER_NO_SHOW_UNAVAILABLE":
      return reply({ error: "Record a no-show only after the scheduled vendor visit ends." }, 422);
    case "WORK_ORDER_RESCHEDULE_UNAVAILABLE":
    case "WORK_ORDER_PARTS_UPDATE_UNAVAILABLE":
      return reply({ error: "This change is unavailable for the current work order status." }, 422);
    case "INVALID_SCHEDULE_WINDOW":
      return reply({ error: "Choose a future visit with an end after the start." }, 422);
  }
  return reply({ error: "The visit update could not be confirmed. Retry the same update." }, 503);
}
