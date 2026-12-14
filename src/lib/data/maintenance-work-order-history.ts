import "server-only";

import { z } from "zod";
import { getOperatorWorkOrderDetail } from "@/lib/data/maintenance";
import { queueCursorId, queueRecordId } from "@/lib/data/queue-cursor";
import { historicalWorkOrderStatus, historicalWorkOrderStatuses } from "@/lib/operations/work-order-history-path";
import { createClient } from "@/lib/supabase/server";

export const maintenanceWorkOrderHistoryView = "work-orders";
const pageSize = 25;
const createdTimestamp = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/);
const historyRow = z.object({
  id: z.uuid(), public_reference: z.string(), status: historicalWorkOrderStatus, created_at: createdTimestamp,
});
const historyDetail = historyRow.extend({
  scope: z.string(), canceled_reason: z.string().nullable(), scheduled_start: createdTimestamp.nullable(),
  scheduled_end: createdTimestamp.nullable(), completed_at: createdTimestamp.nullable(), completion_summary: z.string().nullable(),
});
const listFields = "id,public_reference,status,created_at";
const detailFields = `${listFields},scope,canceled_reason,scheduled_start,scheduled_end,completed_at,completion_summary`;

export async function getMaintenanceWorkOrderHistory(
  organizationId: string | null,
  requestId: string,
  input: { kind: "list"; after?: unknown } | { kind: "detail"; workOrderId: string },
) {
  const org = queueRecordId(organizationId)?.toLowerCase();
  const request = queueRecordId(requestId)?.toLowerCase();
  if (!org || !request) return { mode: "missing" } as const;
  const requestedOrder = input.kind === "detail" ? queueRecordId(input.workOrderId)?.toLowerCase() : null;
  if (input.kind === "detail" && !requestedOrder) return { mode: "missing" } as const;

  const unavailable = { mode: "unavailable" } as const;
  try {
    const detail = await getOperatorWorkOrderDetail(org, request);
    if (detail.mode === "error") return unavailable;
    if (detail.mode !== "ready" || detail.item?.maintenanceRequestId !== request || detail.item.organizationId !== org) {
      return { mode: "missing" } as const;
    }
    const header = { title: detail.item.title, propertyTimeZone: detail.item.propertyTimeZone };
    const after = input.kind === "list" ? queueCursorId(input.after, maintenanceWorkOrderHistoryView)?.toLowerCase() : undefined;
    const invalidCursor = { mode: "invalidCursor" as const, ...header };
    if (input.kind === "list" && input.after !== undefined && !after) return invalidCursor;

    const client = await createClient();
    const parent = await client.from("maintenance_requests").select("property_id")
      .eq("id", request).eq("organization_id", org).maybeSingle();
    if (parent.error) return unavailable;
    if (!parent.data) return { mode: "missing" } as const;
    const propertyId = queueRecordId(parent.data.property_id);
    if (!propertyId) return unavailable;
    const orders = (selection: string, count?: { count: "exact"; head: true }) => client.from("work_orders").select(selection, count)
      .eq("organization_id", org).eq("maintenance_request_id", request)
      .eq("property_id", propertyId).in("status", historicalWorkOrderStatuses);

    if (requestedOrder) {
      const exact = await orders(detailFields).eq("id", requestedOrder).maybeSingle();
      if (exact.error) return unavailable;
      if (!exact.data) return { mode: "missing" } as const;
      const order = historyDetail.parse(exact.data);
      if (order.id !== requestedOrder) return unavailable;
      return { mode: "detail" as const, ...header, order };
    }

    const page = orders(listFields);
    if (after) {
      const anchor = await orders("id,created_at").eq("id", after).maybeSingle();
      if (anchor.error) return unavailable;
      if (!anchor.data) return invalidCursor;
      const tuple = z.object({ id: z.uuid(), created_at: createdTimestamp }).parse(anchor.data);
      if (tuple.id !== after) return invalidCursor;
      const { id, created_at } = tuple;
      // Keep the database timestamp's full precision in the PostgREST keyset predicate.
      page.or(`created_at.lt.${created_at},and(created_at.eq.${created_at},id.lt.${id})`);
    }
    const [result, totals] = await Promise.all([
      page.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(pageSize + 1),
      orders("id", { count: "exact", head: true }),
    ]);
    if (result.error || totals.error) return unavailable;
    const total = z.int().nonnegative().parse(totals.count);
    const rows = z.array(historyRow).max(pageSize + 1).parse(result.data);
    const items = rows.slice(0, pageSize);
    const nextId = rows.length > pageSize ? items[pageSize - 1].id : null;
    return { mode: "list" as const, ...header, items, total, nextId, after: after ?? null };
  } catch {
    return unavailable;
  }
}
