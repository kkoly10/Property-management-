import { getWorkspaceClosureRefundBlockers } from "@/lib/data/workspace-closure-refunds";
import { WorkspaceClosurePaymentBlockerPage } from "../payment-blocker-page";

const states = { requested: "Refund requested", pending: "Refund pending" };

export default async function WorkspaceClosureRefundBlockersPage({ searchParams }: { searchParams: Promise<{ after?: string | string[] }> }) {
  return WorkspaceClosurePaymentBlockerPage({
    kind: "refund", searchParams, read: getWorkspaceClosureRefundBlockers,
    present: (item) => ({ id: item.refundId, status: states[item.status], date: item.requestedAt }),
  });
}
