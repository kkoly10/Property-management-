import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkOrderApprovalPanel } from "../maintenance/[requestId]/work-order-approval-panel";
import type { OwnerApprovalItem } from "@/lib/data/owner-approvals";
import OperatorOwnerApprovalDetailPage from "./[approvalId]/page";
import OperatorOwnerApprovalsPage from "./page";

const mock = vi.hoisted(() => ({ context: vi.fn(), active: vi.fn(), page: vi.fn(), detail: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({
  getOrganizationContext: mock.context, getActiveOrganizationId: mock.active,
}));
vi.mock("@/lib/data/owner-approvals", () => ({
  getOperatorOwnerApprovalPage: mock.page, getOperatorOwnerApprovalDetail: mock.detail,
}));

const organizationId = "91000000-0000-4000-8000-000000000001";
const approvalId = "91000000-0000-4000-8000-000000000002";
const olderId = "91000000-0000-4000-8000-000000000003";
const maintenanceRequestId = "91000000-0000-4000-8000-000000000004";
const archived = {
  approvalRequestId: approvalId,
  ownerEntityId: "91000000-0000-4000-8000-000000000005",
  ownerName: "Synthetic Owner",
  propertyName: "Oak Court",
  unitCode: "101",
  workOrderId: "91000000-0000-4000-8000-000000000006",
  workOrderReference: "WO-OLD-EXACT",
  workOrderStatus: "canceled",
  scope: "Original plumbing scope for the archived work order.",
  approvalType: "work_order_estimate",
  amountMinor: 15000,
  currencyCode: "USD",
  evidenceCount: 1,
  status: "canceled",
  reason: null,
  requestedAt: "2025-06-01T12:00:00+00:00",
  decidedAt: null,
  version: 2,
} satisfies OwnerApprovalItem;

beforeEach(() => {
  vi.resetAllMocks();
  mock.context.mockResolvedValue({ state: "active", active: { organizationId, displayName: "Fixture office" } });
  mock.active.mockResolvedValue(organizationId);
});
afterEach(cleanup);

it("uses exact totals, a history-scoped cursor and the retained approval ID", async () => {
  mock.page.mockResolvedValue({ mode: "ready", summary: { open: 220, history: 4 }, items: [archived], nextId: olderId });
  render(await OperatorOwnerApprovalsPage({ searchParams: Promise.resolve({ view: "history", after: `history.${approvalId}` }) }));
  expect(mock.page).toHaveBeenCalledWith(organizationId, "history", approvalId);
  expect(screen.getByRole("link", { name: "Open (220)" })).toHaveAttribute("href", "/app/owner-approvals?view=open");
  expect(screen.getByRole("link", { name: "History (4)" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: /WO-OLD-EXACT/ })).toHaveAttribute("href", `/app/owner-approvals/${approvalId}`);
  expect(screen.getByRole("link", { name: "Next page" }))
    .toHaveAttribute("href", `/app/owner-approvals?view=history&after=history.${olderId}`);
});

it("returns a wrong-view cursor to the selected first page", async () => {
  render(await OperatorOwnerApprovalsPage({ searchParams: Promise.resolve({ view: "history", after: `open.${approvalId}` }) }));
  expect(mock.page).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: /Return to the first page/ })).toHaveAttribute("href", "/app/owner-approvals?view=history");
});

it("shows the exact archived work order and keeps maintenance navigation separately scoped", async () => {
  mock.detail.mockResolvedValueOnce({ mode: "ready", item: { ...archived, approvalRound: 1, latestRound: 2 }, maintenanceRequestId }).mockResolvedValueOnce({
    mode: "ready", item: archived, maintenanceRequestId: null,
  });
  const params = Promise.resolve({ approvalId });
  const mounted = render(await OperatorOwnerApprovalDetailPage({ params }));
  expect(mock.detail).toHaveBeenCalledWith(organizationId, approvalId);
  expect(screen.getByRole("heading", { name: "Approval for WO-OLD-EXACT" })).toBeVisible();
  expect(screen.getByText("Round 1 · Earlier round", { exact: true })).toBeVisible();
  expect(screen.getByText(archived.scope)).toBeVisible();
  expect(screen.getByRole("link", { name: "Open historical work order" }))
    .toHaveAttribute("href", `/app/maintenance/${maintenanceRequestId}/work-orders/${archived.workOrderId}`);
  expect(screen.queryByRole("button", { name: /approve|reject/i })).not.toBeInTheDocument();
  mounted.rerender(await OperatorOwnerApprovalDetailPage({ params }));
  expect(screen.getByRole("heading", { name: "Approval for WO-OLD-EXACT" })).toBeVisible();
  expect(screen.queryByText("Review round")).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Open maintenance request" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Open historical work order" })).not.toBeInTheDocument();
});

it("links a closed order from an approved decision without changing the approval record", async () => {
  mock.detail.mockResolvedValue({ mode: "ready", item: { ...archived, status: "approved", workOrderStatus: "closed" }, maintenanceRequestId });
  render(await OperatorOwnerApprovalDetailPage({ params: Promise.resolve({ approvalId }) }));
  expect(screen.getByRole("link", { name: "Open historical work order" }))
    .toHaveAttribute("href", `/app/maintenance/${maintenanceRequestId}/work-orders/${archived.workOrderId}`);
  expect(screen.getByText("approved", { exact: true })).toBeVisible();
});

it("keeps the parent request link when only the approval is canceled", async () => {
  mock.detail.mockResolvedValue({ mode: "ready", item: { ...archived, workOrderStatus: "scheduled" }, maintenanceRequestId });
  render(await OperatorOwnerApprovalDetailPage({ params: Promise.resolve({ approvalId }) }));
  expect(screen.getByRole("link", { name: "Open maintenance request" })).toHaveAttribute("href", `/app/maintenance/${maintenanceRequestId}`);
  expect(screen.queryByRole("link", { name: "Open historical work order" })).not.toBeInTheDocument();
});

it("shows the latest review totals alongside an earlier decision on a maintenance history page", () => {
  render(<WorkOrderApprovalPanel requestId={maintenanceRequestId} afterId={olderId} workspace={{
    mode: "ready", items: [{ ...archived, approvalRound: 1, latestRound: 2, status: "rejected", reason: "Use an alternate valve" }],
    nextId: null, latestReview: { round: 2, pending: 1, approved: 1, rejected: 0, canceled: 0, expired: 0 },
  }} />);
  expect(screen.getByRole("heading", { name: "Latest review · Round 2" })).toBeVisible();
  expect(screen.getByText("1 awaiting decision · 1 approved")).toBeVisible();
  expect(screen.getByText(/Round 1 · Earlier round/)).toBeVisible();
  expect(screen.getByText("Use an alternate valve")).toBeVisible();
  expect(screen.getByRole("link", { name: "Synthetic Owner" })).toHaveAttribute("href", `/app/owner-approvals/${approvalId}`);
});
