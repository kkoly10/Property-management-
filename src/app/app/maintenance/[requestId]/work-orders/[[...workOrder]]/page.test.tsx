import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import MaintenanceWorkOrderHistoryPage from "./page";

const mocks = vi.hoisted(() => ({
  organization: vi.fn(), history: vi.fn(), approvals: vi.fn(), visits: vi.fn(), notFound: vi.fn(() => { throw new Error("not found"); }),
}));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: mocks.organization }));
vi.mock("@/lib/data/maintenance-work-order-history", () => ({
  getMaintenanceWorkOrderHistory: mocks.history,
  maintenanceWorkOrderHistoryView: "work-orders",
}));
vi.mock("@/lib/data/owner-approvals", () => ({ getOperatorOwnerApprovalWorkspace: mocks.approvals }));
vi.mock("@/components/operations/work-order-visit-panel", () => ({ WorkOrderVisitPanel: mocks.visits }));
vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));

const id = (number: number) => `50000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const organization = id(1);
const request = id(2);
const order = id(3);
const approval = id(4);
const path = `/app/maintenance/${request}/work-orders`;
const row = { id: order, public_reference: "WO-500000000000", status: "canceled", created_at: "2026-12-12T18:00:00Z" };
const metadata = { title: "Boiler leak", propertyTimeZone: "America/New_York" };
const renderPage = async (workOrder?: string[], query = {}) => render(await MaintenanceWorkOrderHistoryPage({
  params: Promise.resolve({ requestId: request, workOrder }),
  searchParams: Promise.resolve(query),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.organization.mockResolvedValue(organization);
  mocks.visits.mockReturnValue(<h2>Visit updates</h2>);
});
afterEach(cleanup);

it("links each older order explicitly and shows the independent historical total", async () => {
  mocks.history.mockResolvedValue({ mode: "list", ...metadata, items: [row], total: 32, after: null, nextId: order });
  await renderPage();
  expect(screen.getByRole("heading", { name: "Work order history" })).toBeVisible();
  expect(screen.getByText("Showing 1 of 32 historical work orders.")).toBeVisible();
  expect(screen.getByRole("link", { name: row.public_reference })).toHaveAttribute("href", `${path}/${order}`);
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `${path}?view=work-orders&after=work-orders.${order}`);
  expect(mocks.approvals).not.toHaveBeenCalled();
});

it("keeps evidence and its continuation bound to the old order with no work action", async () => {
  mocks.history.mockResolvedValue({ mode: "detail", ...metadata, order: {
    ...row, scope: "Original repair", canceled_reason: "Original vendor declined.",
    scheduled_start: null, scheduled_end: null, completion_summary: null, completed_at: null,
  } });
  mocks.approvals.mockResolvedValue({ mode: "ready", items: [], nextId: approval,
    latestReview: { round: 1, pending: 0, approved: 0, rejected: 0, canceled: 1, expired: 0 } });
  await renderPage([order], { visitBefore: "12", after: `approvals.${approval}` });
  expect(mocks.history).toHaveBeenCalledWith(organization, request, { kind: "detail", workOrderId: order });
  expect(mocks.approvals).toHaveBeenCalledWith(organization, order, approval);
  expect(mocks.visits.mock.calls[0][0]).toMatchObject({ organizationId: organization, workOrderId: order, requestId: request,
    beforeVersion: 12, historyPath: `${path}/${order}` });
  expect(screen.getByRole("heading", { name: `Work order ${row.public_reference}` })).toBeVisible();
  expect(screen.getByText("Original vendor declined.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `${path}/${order}?view=approvals&after=approvals.${approval}`);
  expect(screen.queryByRole("button", { name: /cancel|start|schedule|approve|assign/i })).toBeNull();
});

it("offers a first-page recovery without substituting another order for an unavailable record", async () => {
  mocks.history.mockResolvedValueOnce({ mode: "invalidCursor", ...metadata }).mockResolvedValueOnce({ mode: "missing" });
  await renderPage(undefined, { after: `work-orders.${order}` });
  expect(screen.getByRole("link", { name: "Start from the first page" })).toHaveAttribute("href", path);
  expect(screen.queryByRole("list", { name: "Historical work orders" })).toBeNull();
  await expect(renderPage([order])).rejects.toThrow("not found");
  expect(mocks.approvals).not.toHaveBeenCalled();
});
