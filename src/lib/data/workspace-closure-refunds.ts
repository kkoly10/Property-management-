import "server-only";

import { z } from "zod";
import { getWorkspaceClosurePaymentBlockers } from "./workspace-closure-payment-blockers";

const refundBlocker = z.strictObject({
  refundId: z.uuid(), paymentId: z.uuid(), paymentReference: z.string(),
  status: z.enum(["requested", "pending"]),
  requestedAt: z.iso.datetime({ offset: true }),
});
const blockerPage = z.strictObject({
  organizationId: z.uuid(), items: z.array(refundBlocker).max(25), total: z.int().nonnegative(), nextId: z.uuid().nullable(),
}).refine(({ items, total, nextId }) => total >= items.length
  && (!nextId || (items.length === 25 && nextId === items.at(-1)?.refundId)));

export function getWorkspaceClosureRefundBlockers(afterId: string | null, invalidCursor: boolean) {
  return getWorkspaceClosurePaymentBlockers("refund", blockerPage, afterId, invalidCursor);
}
