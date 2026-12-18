import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DashboardState } from "@/lib/data/dashboard";
import type { OperatorMaintenanceItem } from "@/lib/data/maintenance";
import DashboardPage from "./page";
import FollowUpsPage from "./follow-ups/page";
import OperatorMaintenancePage from "./maintenance/page";

const services = vi.hoisted(() => ({ organization: vi.fn(), activeId: vi.fn(), dashboard: vi.fn(), followUps: vi.fn(), maintenance: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: services.organization, getActiveOrganizationId: services.activeId }));
vi.mock("@/lib/data/dashboard", () => ({ getDashboardState: services.dashboard }));
vi.mock("@/lib/operations/follow-ups", () => ({ getOperationalAttentionPage: services.followUps }));
vi.mock("@/lib/data/maintenance", async (load) => ({
  ...await load<typeof import("@/lib/data/maintenance")>(), getOperatorMaintenanceWorkspace: services.maintenance,
}));

const organizationId = "10000000-0000-4000-8000-000000000001";
const requestId = "10000000-0000-4000-8000-000000000002";
const workOrderId = "10000000-0000-4000-8000-000000000003";
const conversationId = "10000000-0000-4000-8000-000000000004";
const inquiryId = "10000000-0000-4000-8000-000000000005";
const unitId = "10000000-0000-4000-8000-000000000006";
const tourId = "10000000-0000-4000-8000-000000000007";
const approvalId = "10000000-0000-4000-8000-000000000008";
const earlierApprovalId = "10000000-0000-4000-8000-000000000009";
const createdAt = "2026-12-01T10:00:00Z";
const noSearch = () => Promise.resolve({});

const dashboard: DashboardState = {
  mode: "ready", organizationName: "Fixture workspace",
  scope: { organizationId, propertyId: null, accountingBookId: null, propertyCount: 1, fromDate: "2026-11-01", toDate: "2026-12-01",
    cutoffAt: createdAt, timeZone: "UTC" },
  domains: { portfolio: true, finance: false, maintenance: true, owners: true, ownerApprovalQueue: false },
  filters: { properties: [], books: [] },
  metrics: { currency: [], totalUnits: 1, occupiedUnits: 1, openWorkOrders: 1, expiringLeases: 0,
    pendingOwnerApprovals: 0, openReconciliationExceptions: 0 },
  propertyPerformance: [], attention: [], activity: [],
};

const openRequest: OperatorMaintenanceItem = {
  maintenanceRequestId: requestId, organizationId, publicReference: "MR-1", propertyName: "Fixture property", unitCode: "A",
  category: "plumbing", title: "Leaking sink", description: "Needs triage", priorityRequested: null, officialPriority: "low",
  status: "new", accessPermission: null, preferredTimes: [], createdAt, targetAt: null, evidenceCount: 0, workOrder: null,
};

beforeEach(() => {
  vi.resetAllMocks();
  services.organization.mockResolvedValue({ state: "active", active: { organizationId, customerPath: "property_manager", roleCode: "property_manager" } });
  services.activeId.mockResolvedValue(organizationId);
});
afterEach(cleanup);

it("keeps the bounded dashboard alert count distinct from the workspace queue and preserves approval links", async () => {
  services.dashboard.mockResolvedValueOnce({
    ...dashboard,
    domains: { ...dashboard.domains, ownerApprovalQueue: true },
    metrics: { ...dashboard.metrics, pendingOwnerApprovals: 105 },
    attention: [{ kind: "owner_approval", title: "Owner approval requested", description: "Fixture property", occurredAt: createdAt,
      propertyId: requestId, currencyCode: null, amountMinor: null, href: `/app/owner-approvals/${approvalId}` }],
    activity: [{ actionCode: "owner_approval.responded", resourceType: "owner_approval_request", resourceId: earlierApprovalId,
      actorType: "user", occurredAt: createdAt, propertyId: requestId, propertyName: "Fixture property",
      href: `/app/owner-approvals/${earlierApprovalId}` }],
  }).mockResolvedValueOnce(dashboard);
  const { rerender } = render(await DashboardPage({ searchParams: noSearch() }));
  expect(screen.getByText("1 shown")).toBeVisible();
  expect(screen.queryByText("1 open")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Owner approval requested/ })).toHaveAttribute("href", `/app/owner-approvals/${approvalId}`);
  expect(screen.getByRole("link", { name: /Owner Approval Responded/ })).toHaveAttribute("href", `/app/owner-approvals/${earlierApprovalId}`);
  expect(screen.getByText("105", { exact: true })).toBeVisible();
  expect(screen.queryByRole("link", { name: /Owner approvals.*105/ })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Workspace approval queue" })).toHaveAttribute("href", "/app/owner-approvals?view=open");
  expect(screen.getByRole("link", { name: "Workspace follow-ups" })).toHaveAttribute("href", "/app/follow-ups");

  rerender(await DashboardPage({ searchParams: noSearch() }));
  expect(screen.getByRole("heading", { name: "No dashboard alerts" })).toBeVisible();
  expect(screen.queryByText("Queue is clear")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Workspace follow-ups" })).toHaveAttribute("href", "/app/follow-ups");
});

it("retains read-only approval alerts and activity without approval actions", async () => {
  services.dashboard.mockResolvedValue({
    ...dashboard,
    metrics: { ...dashboard.metrics, pendingOwnerApprovals: 3 },
    attention: [{ kind: "owner_approval", title: "Owner approval requested", description: "Fixture property", occurredAt: createdAt,
      propertyId: requestId, currencyCode: "USD", amountMinor: 125000, href: null },
    { kind: "work_order", title: "Work order needs attention", description: "Workspace repair", occurredAt: createdAt,
      propertyId: requestId, currencyCode: null, amountMinor: null, href: `/app/maintenance/${requestId}` }],
    activity: [{ actionCode: "owner_approval.responded", resourceType: "owner_approval_request", resourceId: approvalId,
      actorType: "user", occurredAt: createdAt, propertyId: requestId, propertyName: "Fixture property", href: null }],
  });
  render(await DashboardPage({ searchParams: noSearch() }));
  const metrics = within(screen.getByRole("region", { name: "Summary metrics" }));
  expect(metrics.getByText("3", { exact: true })).toBeVisible();
  expect(screen.getByText("Owner approval requested", { exact: true })).toBeVisible();
  expect(screen.getByText(/\$1,250/)).toBeVisible();
  expect(screen.getByText("Owner Approval Responded", { exact: true })).toBeVisible();
  expect(screen.queryByRole("link", { name: /Owner approval requested|Owner Approval Responded|Workspace approval queue/ })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Work order needs attention/ })).toHaveAttribute("href", `/app/maintenance/${requestId}`);
});

it("keeps dashboard filters on reports and labels workspace-wide destinations", async () => {
  const propertyId = requestId;
  const accountingBookId = workOrderId;
  const fromDate = "2026-11-01";
  const toDate = "2026-12-01";
  services.dashboard.mockResolvedValueOnce({
    ...dashboard,
    scope: { ...dashboard.scope, propertyId, accountingBookId },
    domains: { ...dashboard.domains, finance: true },
    metrics: {
      ...dashboard.metrics,
      currency: [{ currencyCode: "USD", collectedMinor: 2500, overdueMinor: 1000 }],
      expiringLeases: 2,
    },
  }).mockResolvedValueOnce(dashboard);

  const { rerender } = render(await DashboardPage({
    searchParams: Promise.resolve({ propertyId, bookId: accountingBookId, from: fromDate, to: toDate }),
  }));
  const summary = within(screen.getByRole("region", { name: "Summary metrics" }));
  expect(services.dashboard).toHaveBeenCalledWith(organizationId, { propertyId, accountingBookId, fromDate, toDate });
  expect(summary.getByText("Leases expiring")).toBeVisible();
  expect(summary.queryByRole("link", { name: /Leases expiring/ })).not.toBeInTheDocument();
  expect(summary.queryByRole("link", { name: /Units within recorded tenancy dates|Open work orders/ })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Workspace payments" })).toHaveAttribute("href", "/app/payments");
  expect(screen.getByRole("link", { name: "All properties" })).toHaveAttribute("href", "/app/properties");
  expect(screen.queryByRole("link", { name: "Review ledger" })).not.toBeInTheDocument();

  rerender(await DashboardPage({ searchParams: noSearch() }));
  const workspaceSummary = within(screen.getByRole("region", { name: "Summary metrics" }));
  expect(workspaceSummary.getByRole("link", { name: /Units within recorded tenancy dates/ })).toHaveAttribute("href", "/app/properties");
  expect(workspaceSummary.getByRole("link", { name: /Open work orders/ })).toHaveAttribute("href", "/app/maintenance");
});

it("describes the recorded tenancy date count and distinguishes zero units in both property layouts", async () => {
  const label = "Units within recorded tenancy dates";
  const properties = [
    { propertyId: requestId, propertyName: "Cedar Court", totalUnits: 8, occupiedUnits: 3, value: "38%", detail: "3 of 8 non-retired units" },
    { propertyId: unitId, propertyName: "Oak Court", totalUnits: 4, occupiedUnits: 0, value: "0%", detail: "0 of 4 non-retired units" },
    { propertyId: workOrderId, propertyName: "Elm Court", totalUnits: 0, occupiedUnits: 0, value: "No non-retired units", detail: null },
    { propertyId: inquiryId, propertyName: "Pine Court", totalUnits: null, occupiedUnits: null, value: "Restricted", detail: null },
  ];
  services.dashboard.mockResolvedValueOnce({
    ...dashboard,
    metrics: { ...dashboard.metrics, totalUnits: 12, occupiedUnits: 3 },
    propertyPerformance: properties.map(({ propertyId, propertyName, totalUnits, occupiedUnits }) => ({
      propertyId, propertyName, totalUnits, occupiedUnits, currencyCode: "USD", overdueMinor: 0, openWorkOrders: 0,
    })),
  }).mockResolvedValueOnce({ ...dashboard, metrics: { ...dashboard.metrics, totalUnits: 0, occupiedUnits: 0 } });

  const { rerender } = render(await DashboardPage({ searchParams: noSearch() }));
  const summary = within(screen.getByRole("region", { name: "Summary metrics" }));
  const metric = summary.getByRole("link", { name: new RegExp(`^${label}`) });
  expect(within(metric).getByText("25%")).toBeVisible();
  expect(within(metric).getByText("3 of 12 non-retired units")).toBeVisible();
  const region = within(screen.getByRole("region", { name: "Property performance" }));
  expect(region.getByRole("columnheader", { name: label })).toBeInTheDocument();
  for (const { propertyName, value, detail } of properties) {
    const mobile = region.getByRole("link", { name: new RegExp(`^${propertyName} USD ${label}`) });
    const desktop = within(region.getByRole("row", { name: new RegExp(`^${propertyName} USD`) }));
    expect(within(mobile).getByText(value, { exact: true })).toBeInTheDocument();
    expect(desktop.getByText(value, { exact: true })).toBeInTheDocument();
    if (detail) {
      expect(within(mobile).getByText(detail)).toBeInTheDocument();
      expect(desktop.getByText(detail)).toBeInTheDocument();
    }
  }
  expect(metric).not.toHaveTextContent(/occupied|handover|rentable/i);
  expect(region.queryByText(/occupied|handover|rentable/i)).not.toBeInTheDocument();

  rerender(await DashboardPage({ searchParams: noSearch() }));
  const emptyMetric = summary.getByRole("link", { name: new RegExp(`^${label}`) });
  expect(within(emptyMetric).getByText("No non-retired units")).toBeVisible();
  expect(within(emptyMetric).queryByText("Restricted")).not.toBeInTheDocument();
});

it("hides the recorded tenancy date summary when portfolio access is restricted", async () => {
  services.dashboard.mockResolvedValueOnce({
    ...dashboard,
    domains: { ...dashboard.domains, portfolio: false },
    metrics: { ...dashboard.metrics, totalUnits: 14, occupiedUnits: 7 },
  });
  render(await DashboardPage({ searchParams: noSearch() }));
  const summary = within(screen.getByRole("region", { name: "Summary metrics" }));
  const metric = summary.getByText("Units within recorded tenancy dates", { exact: true }).parentElement!;
  expect(summary.queryByRole("link", { name: /^Units within recorded tenancy dates/ })).not.toBeInTheDocument();
  expect(within(metric).getByText("Restricted")).toBeVisible();
  expect(within(metric).getByText("Portfolio access required")).toBeVisible();
  expect(within(metric).queryByText("7 of 14 non-retired units")).not.toBeInTheDocument();
});

it("shows unassigned undated follow-ups and preserves their exact scope and destination", async () => {
  const undated = { propertyName: "Fixture property", assigneeLabel: null, waitingReason: null, overdue: false, dueOn: null,
    requestId: null, unitId: null };
  services.followUps.mockResolvedValue({ mode: "ready", count: 4, hasMore: false, items: [
    { ...undated, kind: "work_order", resourceId: workOrderId, requestId, label: "WO-1", overdue: true, dueOn: "2026-12-01" },
    { ...undated, kind: "conversation", resourceId: conversationId, label: "Resident conversation" },
    { ...undated, kind: "inquiry", resourceId: inquiryId, unitId, label: "INQ-DCBA98765432", waitingReason: "resident" },
    { ...undated, kind: "tour", resourceId: tourId, unitId, label: "TOUR-ACBD98765432" },
  ] });
  render(await FollowUpsPage({ searchParams: noSearch() }));

  expect(services.followUps).toHaveBeenCalledExactlyOnceWith(organizationId, null, "all");
  const repair = screen.getByRole("link", { name: /WO-1/ });
  expect(repair).toHaveAttribute("href", `/app/maintenance/${requestId}?workOrder=${workOrderId}#follow-up-${workOrderId}`);
  expect(within(repair).getByText("Unassigned")).toBeVisible();
  expect(within(repair).getByText("Overdue · 2026-12-01")).toBeVisible();
  expect(within(repair).queryByText("Follow-up date needed")).not.toBeInTheDocument();
  const conversation = screen.getByRole("link", { name: /Resident conversation/ });
  expect(conversation).toHaveAttribute("href", `/app/messages/${conversationId}`);
  const inquiry = screen.getByRole("link", { name: /INQ-DCBA98765432/ });
  expect(inquiry).toHaveAttribute("href", `/app/rentals/${unitId}/inquiries?ref=INQ-DCBA98765432`);
  const tour = screen.getByRole("link", { name: /TOUR-ACBD98765432/ });
  expect(tour).toHaveAttribute("href", `/app/rentals/${unitId}/tours?ref=TOUR-ACBD98765432`);
  for (const item of [conversation, inquiry, tour]) {
    expect(within(item).getByText("Unassigned")).toBeVisible();
    expect(within(item).getByText("Follow-up date needed")).toHaveClass("text-warning");
    expect(within(item).queryByText(/Overdue/)).not.toBeInTheDocument();
  }
});

it("keeps a waiting page and its independent total tied to the selected filter", async () => {
  const anchor = { kind: "inquiry", resourceId: inquiryId, dueOn: null } as const;
  services.followUps.mockResolvedValueOnce({ mode: "ready", count: 41, hasMore: true, items: [
    { ...anchor, propertyName: "Fixture property", assigneeLabel: null, waitingReason: "resident", overdue: false,
      requestId: null, unitId, label: "INQ-DCBA98765432" },
  ] }).mockResolvedValueOnce({ mode: "ready", count: 41, hasMore: false, items: [] });
  const { rerender } = render(await FollowUpsPage({ searchParams: Promise.resolve({ view: "waiting" }) }));
  expect(services.followUps).toHaveBeenNthCalledWith(1, organizationId, null, "waiting");
  const filters = within(screen.getByRole("navigation", { name: "Queue filters" }));
  expect(filters.getByRole("link", { name: "Waiting" })).toHaveAttribute("aria-current", "page");
  expect(filters.getByRole("link", { name: "Overdue" })).toHaveAttribute("href", "/app/follow-ups?view=overdue");
  expect(screen.getByText("41 waiting cases")).toBeVisible();
  const next = screen.getByRole("link", { name: "Next page" });
  expect(next).toHaveAttribute("href", `/app/follow-ups?view=waiting&afterView=waiting&kind=inquiry&id=${inquiryId}`);
  expect(next).toHaveAttribute("rel", "next");

  rerender(await FollowUpsPage({
    searchParams: Promise.resolve({ view: "waiting", afterView: "waiting", kind: anchor.kind, id: anchor.resourceId }),
  }));
  expect(services.followUps).toHaveBeenNthCalledWith(2, organizationId, anchor, "waiting");
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", "/app/follow-ups?view=waiting");
  expect(screen.getByText("41 waiting cases")).toBeVisible();
});

it("refuses a continuation from another filter and offers only the selected first page", async () => {
  render(await FollowUpsPage({
    searchParams: Promise.resolve({ view: "waiting", afterView: "overdue", kind: "inquiry", id: inquiryId }),
  }));
  expect(services.followUps).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: "Start at the first page" })).toHaveAttribute("href", "/app/follow-ups?view=waiting");
  expect(screen.queryByRole("navigation", { name: "Follow-up pages" })).not.toBeInTheDocument();
});

it("keeps legacy unfiltered continuation URLs working and refuses unknown filters", async () => {
  services.followUps.mockResolvedValueOnce({ mode: "ready", count: 4, hasMore: false, items: [] });
  const { rerender } = render(await FollowUpsPage({ searchParams: Promise.resolve({ kind: "inquiry", id: inquiryId }) }));
  expect(services.followUps).toHaveBeenCalledExactlyOnceWith(organizationId,
    { kind: "inquiry", resourceId: inquiryId, dueOn: null }, "all");
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", "/app/follow-ups");

  rerender(await FollowUpsPage({ searchParams: Promise.resolve({ view: "all,waiting" }) }));
  expect(services.followUps).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("link", { name: "Show all open cases" })).toHaveAttribute("href", "/app/follow-ups");
});

it("flags an active maintenance request with no target apart from the overdue count", async () => {
  services.maintenance.mockResolvedValue({ mode: "ready", summary: { open: 2, untriaged: 1, assigned: 0, overdue: 0, history: 0 },
    nextId: null, items: [openRequest, { ...openRequest, maintenanceRequestId: workOrderId, title: "Completed fixture", status: "completed" }] });
  render(await OperatorMaintenancePage({ searchParams: noSearch() }));
  const register = screen.getByRole("region", { name: "Maintenance requests" });
  expect(within(register).getAllByText("Target date needed")).toHaveLength(2);
  const open = within(register).getByRole("link", { name: /^Leaking sink.*Target date needed/ });
  expect(open).toHaveAttribute("href", `/app/maintenance/${requestId}`);
  expect(within(register).queryByRole("link", { name: /^Completed fixture.*Target date needed/ })).not.toBeInTheDocument();
  expect(screen.getByText("Past a recorded operating target")).toBeVisible();
});

it("shows overdue due dates as dates and other times in the workspace time zone", async () => {
  services.organization.mockResolvedValue({ state: "active", active: {
    organizationId, customerPath: "property_manager", roleCode: "property_manager", defaultTimeZone: "America/New_York",
  } });
  services.dashboard.mockResolvedValue({
    ...dashboard,
    scope: { ...dashboard.scope, cutoffAt: "2026-12-18T04:56:00Z" },
    attention: [{ kind: "overdue_balance", title: "Overdue resident balance", description: "Fixture property · 1 charge",
      occurredAt: "2026-11-01T00:00:00+00:00", propertyId: requestId, currencyCode: "USD", amountMinor: 185000, href: "/app/money" }],
    activity: [{ actionCode: "payment.recorded", resourceType: "payment", resourceId: approvalId,
      actorType: "user", occurredAt: "2026-12-18T04:53:00Z", propertyId: requestId, propertyName: "Fixture property", href: null }],
  });
  render(await DashboardPage({ searchParams: noSearch() }));
  expect(screen.getByText(/Nov 1, 2026/)).toBeVisible();
  expect(screen.queryByText(/12:00\s?AM/)).not.toBeInTheDocument();
  expect(screen.getByText(/Dec 17, 11:56\s?PM EST/)).toBeVisible();
  expect(screen.getByText(/Dec 17, 11:53\s?PM EST/)).toBeVisible();
  expect(screen.queryByText(/UTC/)).not.toBeInTheDocument();
});
