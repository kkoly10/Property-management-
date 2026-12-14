import { z } from "zod";
import { queueRecordId } from "@/lib/data/queue-cursor";

export const historicalWorkOrderStatuses = ["canceled", "closed"] as const;
export const historicalWorkOrderStatus = z.enum(historicalWorkOrderStatuses);

export function historicalWorkOrderHref(request: unknown, order: unknown, status: unknown) {
  if (!historicalWorkOrderStatus.safeParse(status).success) return null;
  const requestId = queueRecordId(request)?.toLowerCase();
  const workOrderId = queueRecordId(order)?.toLowerCase();
  return requestId && workOrderId ? `/app/maintenance/${requestId}/work-orders/${workOrderId}` : null;
}
