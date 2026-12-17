import { getWorkspaceClosureDisputeBlockers } from "@/lib/data/workspace-closure-disputes";
import { WorkspaceClosurePaymentBlockerPage } from "../payment-blocker-page";

const states = {
  warning_needs_response: "Warning needs a response",
  warning_under_review: "Warning under review",
  needs_response: "Needs a response",
  under_review: "Under review",
};

export default async function WorkspaceClosureDisputeBlockersPage({ searchParams }: { searchParams: Promise<{ after?: string | string[] }> }) {
  return WorkspaceClosurePaymentBlockerPage({
    kind: "dispute", searchParams, read: getWorkspaceClosureDisputeBlockers,
    present: (item) => ({ id: item.disputeId, status: states[item.status], date: item.openedAt }),
  });
}
