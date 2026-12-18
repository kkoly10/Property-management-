import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ResidentDirectoryRow } from "@/lib/data/leasing";
import ResidentsPage from "./page";

const mock = vi.hoisted(() => ({ directory: vi.fn(), active: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: mock.active }));
vi.mock("@/lib/data/leasing", async (load) => ({
  ...await load<typeof import("@/lib/data/leasing")>(), getResidentDirectory: mock.directory,
}));
vi.mock("./invite-resident-button", () => ({ InviteResidentButton: () => null }));

const organizationId = "32000000-0000-4000-8000-000000000001";
const personId = "32000000-0000-4000-8000-000000000002";
const currentId = "32000000-0000-4000-8000-000000000003";
const scheduledId = "32000000-0000-4000-8000-000000000004";
const example: ResidentDirectoryRow = {
  personId, tenancyId: currentId, organizationId, name: "Fixture Resident", email: null, phoneE164: null,
  householdName: "Fixture household", propertyName: "Cedar Court", unitCode: "101", tenancyStatus: "active",
  leaseStart: "2026-10-01", leaseEnd: "2026-12-31", rentAmountMinor: 124500, currencyCode: "USD",
  invitationState: "active", invitationDelivery: null,
};
const summary = { all: 1202, current: 901, scheduled: 301 };

beforeEach(() => {
  vi.resetAllMocks();
  mock.active.mockResolvedValue(organizationId);
});
afterEach(cleanup);

it("narrows to the residents of one lease when opened from a new lease", async () => {
  mock.directory.mockResolvedValue({ mode: "ready", summary, invalidCursor: false, residents: [example], next: null });
  render(await ResidentsPage({ searchParams: Promise.resolve({ tenancy: currentId, view: "scheduled", after: "x" }) }));
  expect(mock.directory).toHaveBeenCalledWith(organizationId, { view: "all", after: null, tenancyId: currentId });
  expect(screen.getByText(/Showing the residents on one lease/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Show all residents" })).toHaveAttribute("href", "/app/residents?view=all");
  expect(screen.queryByRole("link", { name: "All (1202)" })).not.toBeInTheDocument();
});

it("explains a failed read without a request code", async () => {
  mock.directory.mockResolvedValue({ mode: "error", summary, invalidCursor: false, residents: [], next: null, requestId: "abc-123" });
  render(await ResidentsPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByText("We couldn't load your residents")).toBeVisible();
  expect(screen.queryByText(/abc-123|Request/)).not.toBeInTheDocument();
});

it("shows complete scoped totals and an exact tenancy link for both episodes of the same resident", async () => {
  mock.directory.mockResolvedValue({ mode: "ready", summary, invalidCursor: false,
    residents: [example, { ...example, tenancyId: scheduledId, tenancyStatus: "scheduled", unitCode: "202" }],
    next: { personId, tenancyId: scheduledId } });
  render(await ResidentsPage({ searchParams: Promise.resolve({}) }));
  expect(mock.directory).toHaveBeenCalledWith(organizationId, { view: "all", after: null });
  expect(screen.getByRole("link", { name: "All (1202)" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Current (901)" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Scheduled (301)" })).toBeVisible();
  const rows = within(screen.getByRole("list", { name: "Resident tenancies" }));
  expect(rows.getByRole("link", { name: "Open tenancy for Fixture Resident, unit 101" })).toHaveAttribute("href", `/app/tenancies/${currentId}/closeout`);
  expect(rows.getByRole("link", { name: "Open tenancy for Fixture Resident, unit 202" })).toHaveAttribute("href", `/app/tenancies/${scheduledId}/closeout`);
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `/app/residents?view=all&after=all.${personId}.${scheduledId}`);
});

it("offers the first page of the current view when a different view's cursor is supplied", async () => {
  mock.directory.mockResolvedValue({ mode: "ready", summary, invalidCursor: false, residents: [example], next: null });
  render(await ResidentsPage({ searchParams: Promise.resolve({ view: "scheduled", after: `current.${personId}.${currentId}` }) }));
  expect(mock.directory).toHaveBeenCalledWith(organizationId, { view: "scheduled", after: null });
  expect(screen.queryByRole("list", { name: "Resident tenancies" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Return to the first page" })).toHaveAttribute("href", "/app/residents?view=scheduled");
});
