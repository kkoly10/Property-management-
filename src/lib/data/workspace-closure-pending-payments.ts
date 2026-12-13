import "server-only";

import { z } from "zod";
import { getWorkspaceClosurePaymentBlockers } from "./workspace-closure-payment-blockers";

const paymentBlocker = z.strictObject({
  paymentId: z.uuid(), paymentReference: z.string(), status: z.enum(["created", "pending"]),
  createdAt: z.iso.datetime({ offset: true }),
});
const blockerPage = z.strictObject({
  organizationId: z.uuid(), items: z.array(paymentBlocker).max(25), total: z.int().nonnegative(), nextId: z.uuid().nullable(),
}).refine(({ items, total, nextId }) => total >= items.length
  && (!nextId || (items.length === 25 && nextId === items.at(-1)?.paymentId)));

export function getWorkspaceClosurePendingPaymentBlockers(afterId: string | null, invalidCursor: boolean) {
  return getWorkspaceClosurePaymentBlockers("payment", blockerPage, afterId, invalidCursor);
}
