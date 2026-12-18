import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ResidentDirectoryRow } from "@/lib/data/leasing";
import LeasesPage from "./page";

const mock = vi.hoisted(() => ({ directory: vi.fn(), context: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mock.context }));
vi.mock("@/lib/data/leasing", async (load) => ({
  ...await load<typeof import("@/lib/data/leasing")>(), getResidentDirectory: mock.directory,
}));

const organizationId = "32000000-0000-4000-8000-000000000001";
const personId = "32000000-0000-4000-8000-000000000002";
const tenancyId = "32000000-0000-4000-8000-000000000003";
const scheduledId = "32000000-0000-4000-8000-000000000004";
const row: ResidentDirectoryRow = {
  personId, tenancyId, organizationId, name: "Ana Rivera", email: null, phoneE164: null,
  householdName: "Rivera household", propertyName: "Cedar Court", unitCode: "101", tenancyStatus: "active",
  leaseStart: "2026-10-01", leaseEnd: "2027-09-30", rentAmountMinor: 124500, currencyCode: "USD",
  invitationState: "active", invitationDelivery: null,
};
const active = (customerPath: "self_managing" | "property_manager") => ({
  state: "active", organizations: [], active: { organizationId, displayName: "Maple", slug: "maple", roleCode: "org_owner", customerPath },
});

beforeEach(() => {
  vi.resetAllMocks();
  mock.context.mockResolvedValue(active("property_manager"));
});
afterEach(cleanup);

it("lists one row per tenancy with its people, home, rent, dates and next steps", async () => {
  mock.directory.mockResolvedValue({ mode: "ready", summary: { all: 3, current: 2, scheduled: 1 }, invalidCursor: false, next: null, residents: [
    row, { ...row, personId: "32000000-0000-4000-8000-000000000005", name: "Luis Rivera" },
    { ...row, tenancyId: scheduledId, householdName: "Chen household", name: "Mei Chen", unitCode: "202", tenancyStatus: "scheduled", leaseEnd: null },
  ] });
  render(await LeasesPage({ searchParams: Promise.resolve({}) }));
  expect(mock.directory).toHaveBeenCalledWith(organizationId, { view: "all", after: null });
  expect(screen.getByRole("heading", { name: "Leases" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Record a lease" })).toHaveAttribute("href", "/app/leases/record");
  const rows = within(screen.getByRole("list", { name: "Leases" })).getAllByRole("listitem");
  expect(rows).toHaveLength(2);
  const current = within(rows[0]);
  expect(current.getByText("Ana Rivera, Luis Rivera")).toBeVisible();
  expect(current.getByText("Current")).toBeVisible();
  expect(current.getByText("$1,245.00")).toBeVisible();
  expect(current.getByText("Oct 1, 2026 – Sep 30, 2027")).toBeVisible();
  expect(current.getByRole("link", { name: "Renew" })).toHaveAttribute("href", `/app/tenancies/${tenancyId}/renewal`);
  expect(current.getByRole("link", { name: "Close out" })).toHaveAttribute("href", `/app/tenancies/${tenancyId}/closeout`);
  const upcoming = within(rows[1]);
  expect(upcoming.getByText("Upcoming")).toBeVisible();
  expect(upcoming.getByText(/no end date/)).toBeVisible();
  expect(upcoming.getByRole("link", { name: "Move-in" })).toHaveAttribute("href", `/app/tenancies/${scheduledId}/move-in`);
  expect(upcoming.queryByRole("link", { name: "Close out" })).not.toBeInTheDocument();
});

it("calls them agreements for a landlord and starts new ones from the rentals page", async () => {
  mock.context.mockResolvedValue(active("self_managing"));
  mock.directory.mockResolvedValue({ mode: "ready", summary: { all: 0, current: 0, scheduled: 0 }, invalidCursor: false, next: null, residents: [] });
  render(await LeasesPage({ searchParams: Promise.resolve({ view: "current" }) }));
  expect(screen.getByRole("heading", { name: "Agreements" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Set up an agreement" })).toHaveAttribute("href", "/app/rentals");
  expect(screen.getByRole("link", { name: "Current" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByText("No agreements to show here yet")).toBeVisible();
});

it("explains a failed read without a request code", async () => {
  mock.directory.mockResolvedValue({ mode: "error", summary: { all: 0, current: 0, scheduled: 0 }, invalidCursor: false, next: null, residents: [], requestId: "abc-123" });
  render(await LeasesPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByText("We couldn't load your leases")).toBeVisible();
  expect(screen.queryByText(/abc-123|Request/)).not.toBeInTheDocument();
});
