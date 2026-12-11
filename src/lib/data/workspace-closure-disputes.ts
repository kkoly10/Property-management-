import "server-only";

import { z } from "zod";
import { getWorkspaceClosurePaymentBlockers } from "./workspace-closure-payment-blockers";

const disputeBlocker = z.strictObject({
  disputeId: z.uuid(), paymentId: z.uuid(), paymentReference: z.string(),
  status: z.enum(["warning_needs_response", "warning_under_review", "needs_response", "under_review"]),
  openedAt: z.iso.datetime({ offset: true }),
});
const blockerPage = z.strictObject({
  organizationId: z.uuid(), items: z.array(disputeBlocker).max(25), total: z.int().nonnegative(), nextId: z.uuid().nullable(),
}).refine(({ items, total, nextId }) => total >= items.length
  && (!nextId || (items.length === 25 && nextId === items.at(-1)?.disputeId)));

export function getWorkspaceClosureDisputeBlockers(afterId: string | null, invalidCursor: boolean) {
  return getWorkspaceClosurePaymentBlockers("dispute", blockerPage, afterId, invalidCursor);
}
