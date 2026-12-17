import { getWorkspaceClosurePendingPaymentBlockers } from "@/lib/data/workspace-closure-pending-payments";
import { WorkspaceClosurePaymentBlockerPage } from "../payment-blocker-page";

const states = { created: "Payment created", pending: "Payment pending" };

export default async function WorkspaceClosurePendingPaymentBlockersPage({ searchParams }: {
  searchParams: Promise<{ after?: string | string[] }>;
}) {
  return WorkspaceClosurePaymentBlockerPage({
    kind: "payment", searchParams, read: getWorkspaceClosurePendingPaymentBlockers,
    present: (item) => ({ id: item.paymentId, status: states[item.status], date: item.createdAt }),
  });
}
