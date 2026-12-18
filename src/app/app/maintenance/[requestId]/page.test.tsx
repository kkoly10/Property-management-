import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import OperatorMaintenanceDetailPage from "./page";

const mocks = vi.hoisted(() => ({
  organization: vi.fn(), detail: vi.fn(), history: vi.fn(), approvals: vi.fn(),
  notFound: vi.fn(() => { throw new Error("not found"); }),
  redirect: vi.fn((href: string) => { throw new Error(`redirect ${href}`); }),
}));
vi.mock("next/navigation", () => ({ notFound: mocks.notFound, redirect: mocks.redirect }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: mocks.organization }));
vi.mock("@/lib/data/maintenance", () => ({
  getOperatorWorkOrderDetail: mocks.detail, getOperatorVendorDirectory: async () => ({ mode: "ready", vendors: [] }),
  getVendorDirectoryAccess: async () => ({ canManage: true }),
  getUnassignedMaintenanceDisposition: vi.fn(), getMaintenanceAssignees: async () => null, workOrderAssignee: () => "In-house",
}));
vi.mock("@/lib/data/maintenance-work-order-history", () => ({ getMaintenanceWorkOrderHistory: mocks.history }));
vi.mock("@/lib/data/owner-approvals", () => ({ getOperatorOwnerApprovalWorkspace: mocks.approvals }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/components/operations/follow-up-panel", () => ({
  FollowUpPanel: ({ resourceId }: { resourceId: string }) => <div id={`follow-up-${resourceId}`}>Manage follow-up</div>,
}));
vi.mock("@/components/operations/work-order-visit-panel", () => ({ WorkOrderVisitPanel: () => null }));
vi.mock("@/components/operations/vendor-settlement-panel", () => ({ VendorSettlementPanel: () => null }));
vi.mock("./work-order-actions", () => ({ WorkOrderActions: () => <button>Manage work order</button> }));
vi.mock("./work-order-approval-panel", () => ({ WorkOrderApprovalPanel: () => null }));

const organizationId = "50000000-0000-4000-8000-000000000001";
const requestId = "50000000-0000-4000-8000-000000000002";
const originalOrderId = "50000000-0000-4000-8000-000000000003";
const replacementOrderId = "50000000-0000-4000-8000-000000000004";
const originalHistoryPath = `/app/maintenance/${requestId}/work-orders/${originalOrderId}`;
const current = {
  organizationId, maintenanceRequestId: requestId, title: "Boiler leak", propertyName: "Fixture property", unitCode: "B",
  category: "plumbing", createdAt: "2026-12-12T18:00:00Z", status: "scheduled", officialPriority: "medium",
  workOrder: {
    workOrderId: replacementOrderId, publicReference: "WO-REPLACEMENT", status: "scheduled", version: 4,
    scope: "Replace valve", ownerApprovalRequired: false, estimatedCostMinor: null, actualCostMinor: null, cost: null,
  },
};
const load = (workOrder?: string | string[]) => OperatorMaintenanceDetailPage({
  params: Promise.resolve({ requestId }), searchParams: Promise.resolve({ workOrder }),
});

beforeEach(() => {
  mocks.organization.mockResolvedValue(organizationId);
  mocks.detail.mockResolvedValue({ mode: "ready", item: current });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it.each([undefined, replacementOrderId])("keeps current controls when the exact order is current or omitted (%s)", async (workOrder) => {
  render(await load(workOrder));

  expect(screen.getByRole("heading", { name: "Work order WO-REPLACEMENT" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Manage work order" })).toBeVisible();
  expect(screen.getByText("Manage follow-up")).toHaveAttribute("id", `follow-up-${replacementOrderId}`);
  expect(mocks.history).not.toHaveBeenCalled();
});

it.each(["canceled", "closed"])("opens the exact %s historical order before reading current actions", async (status) => {
  if (status === "closed") mocks.detail.mockResolvedValue({ mode: "ready", item: {
    ...current, workOrder: { ...current.workOrder, workOrderId: originalOrderId, status },
  } });
  mocks.history.mockResolvedValue({ mode: "detail", order: { id: originalOrderId, status } });

  await expect(load(originalOrderId)).rejects.toThrow(`redirect ${originalHistoryPath}`);
  expect(mocks.history).toHaveBeenCalledExactlyOnceWith(organizationId, requestId, { kind: "detail", workOrderId: originalOrderId });
  expect(mocks.approvals).not.toHaveBeenCalled();
});

it.each([{ value: "" }, { value: "invalid" }, { value: [originalOrderId, replacementOrderId] }])(
  "rejects an invalid supplied order ($value) before reading the request", async ({ value }) => {
    await expect(load(value)).rejects.toThrow("not found");
    expect(mocks.detail).not.toHaveBeenCalled();
  },
);

it("rejects an unavailable exact order or a request outside the active workspace without substituting controls", async () => {
  mocks.history.mockResolvedValue({ mode: "missing" });
  await expect(load(originalOrderId)).rejects.toThrow("not found");
  expect(mocks.history).toHaveBeenCalledExactlyOnceWith(organizationId, requestId, { kind: "detail", workOrderId: originalOrderId });

  mocks.history.mockClear();
  mocks.detail.mockResolvedValue({ mode: "ready", item: { ...current, organizationId: originalOrderId } });
  await expect(load(replacementOrderId)).rejects.toThrow("not found");
  expect(mocks.history).not.toHaveBeenCalled();
  expect(mocks.approvals).not.toHaveBeenCalled();
});

it("renders exact-history read failure without showing the replacement", async () => {
  mocks.history.mockResolvedValue({ mode: "unavailable" });
  render(await load(originalOrderId));

  expect(screen.getByRole("alert")).toHaveTextContent("Work order history unavailable");
  expect(screen.queryByRole("complementary", { name: "Maintenance actions" })).not.toBeInTheDocument();
  expect(mocks.approvals).not.toHaveBeenCalled();
});
