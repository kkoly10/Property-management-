import { Badge } from "@/components/ui/badge";

export const approvalsPath = "/app/owner-approvals";

export function approvalTypeLabel(type: string) {
  if (type === "work_order_estimate") return "Estimate";
  if (type === "work_order_actual_cost") return "Actual cost";
  return "Other approval";
}

export function approvalRoundLabel(round?: number, latestRound?: number) {
  if (round === undefined || latestRound === undefined) return null;
  return round === latestRound ? `Round ${round} · Latest` : `Round ${round} · Earlier round`;
}

export function ApprovalStatus({ status }: { status: string }) {
  return <Badge className="capitalize" variant={status === "pending" ? "warning" : status === "approved" ? "success" : "neutral"}>
    {status}
  </Badge>;
}

export function formatApprovalAmount(amountMinor: number | null, currencyCode: string | null) {
  return amountMinor !== null && currencyCode
    ? new Intl.NumberFormat("en-US", { style: "currency", currency: currencyCode }).format(amountMinor / 100) : null;
}
