import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DashboardState } from "@/lib/data/dashboard";

const { getDashboard, getContext, getSetup, getRental } = vi.hoisted(() => ({
  getDashboard: vi.fn(), getContext: vi.fn(), getSetup: vi.fn(), getRental: vi.fn(),
}));
vi.mock("@/lib/data/dashboard", () => ({ getDashboardState: getDashboard }));
vi.mock("@/lib/data/homeowner-rentals", () => ({ getRentalWorkspace: getRental }));
vi.mock("@/components/app/rental-overview", () => ({ RentalOverview: ({ locale }: { locale: string }) => <h1 lang={locale}>Rental workspace fixture</h1> }));
vi.mock("@/lib/organization/context", () => ({
  getOrganizationContext: getContext, getActiveOrganizationId: async () => organizationId,
}));
vi.mock("@/lib/organization/setup", () => ({ getWorkspaceSetup: getSetup }));

import DashboardPage from "./page";

const organizationId = "ab000000-0000-4000-8000-000000000010";
const propertyId = "ab000000-0000-4000-8000-000000000011";
const accountingBookId = "ab000000-0000-4000-8000-000000000012";
const active = { organizationId, customerPath: "property_manager", roleCode: "org_owner", defaultLocale: "en-CA" };
const dashboard: DashboardState = {
  mode: "ready", organizationName: "Canadian Property Group",
  scope: { organizationId, propertyId: null, accountingBookId: null, fromDate: "2026-11-01", toDate: "2026-11-30",
    cutoffAt: null, timeZone: "America/Toronto", propertyCount: 1 },
  domains: { portfolio: true, finance: true, maintenance: true, owners: true, ownerApprovalQueue: true },
  filters: { properties: [{ propertyId, name: "Toronto House", accountingBookId, currencyCode: "CAD" }],
    books: [{ accountingBookId, name: "Toronto Book", currencyCode: "CAD" }] },
  metrics: {
    currency: [{ currencyCode: "CAD", collectedMinor: 140000, overdueMinor: 0 }],
    totalUnits: 1, occupiedUnits: 0, openWorkOrders: 0, expiringLeases: 0, pendingOwnerApprovals: 0, openReconciliationExceptions: 0,
  },
  attention: [], propertyPerformance: [], activity: [],
};

async function open(query: Record<string, string | string[]> = {}) {
  return render(await DashboardPage({ searchParams: Promise.resolve(query) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  getContext.mockResolvedValue({ state: "active", active });
  getDashboard.mockResolvedValue(dashboard);
  getSetup.mockResolvedValue({ hasBook: true, hasInventory: false, pricing: { plan: "pro", country: "CA", period: "annual" } });
});
afterEach(cleanup);

it("resumes professional setup in explicitly selected Spanish and preserves the selected Canadian book and scope", async () => {
  await open({ lang: "es-MX", propertyId, bookId: accountingBookId, from: "2026-11-01", to: "2026-11-30" });
  expect(screen.getByRole("heading", { name: "Centro de operaciones" }).closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByRole("heading", { name: "Pagos y conciliación" })).toBeVisible();
  expect(screen.getByText(/Plan preferido Pro · Canadá · anual/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Configura tu portafolio" })).toHaveAttribute("href", "/onboarding/property?lang=es-MX");
  const scope = screen.getByRole("region", { name: "Filtros del centro de operaciones" });
  const apply = within(scope).getByRole<HTMLButtonElement>("button", { name: "Aplica los filtros" });
  expect(Object.fromEntries(new FormData(apply.form!))).toEqual({
    lang: "es-MX", propertyId, bookId: accountingBookId, from: "2026-11-01", to: "2026-11-30",
  });
  expect(within(scope).getByRole("option", { name: "Toronto Book · CAD" })).toBeVisible();
  expect(within(scope).getByRole("link", { name: "Restablece los filtros" })).toHaveAttribute("href", "/app?lang=es-MX");
  expect(getDashboard).toHaveBeenCalledExactlyOnceWith(organizationId, {
    propertyId, accountingBookId, fromDate: "2026-11-01", toDate: "2026-11-30",
  });
});

it("defaults to the existing English workspace when language is absent or ambiguous", async () => {
  getSetup.mockResolvedValueOnce({ hasBook: true, hasInventory: true, pricing: null });
  await open({ lang: ["es-MX", "en-US"] });
  expect(screen.getByRole("heading", { name: "Command center" })).toBeVisible();
  for (const name of ["Needs attention", "Portfolio performance", "Recent activity"]) {
    expect(screen.getByRole("heading", { name, exact: true })).toBeVisible();
  }
  expect(screen.getByRole("link", { name: /^Reset$/ })).toHaveAttribute("href", "/app");
  const apply = screen.getByRole<HTMLButtonElement>("button", { name: /^Apply$/ });
  expect(new FormData(apply.form!).has("lang")).toBe(false);
  expect(screen.queryByText("Continue workspace setup")).not.toBeInTheDocument();
});

it("renders the landlord's existing workspace instead of the professional dashboard", async () => {
  getContext.mockResolvedValueOnce({ state: "active", active: { ...active, customerPath: "self_managing" } });
  await open({ lang: "es-MX" });
  expect(screen.getByRole("heading", { name: "Rental workspace fixture" })).toHaveAttribute("lang", "es-MX");
  expect(getRental).toHaveBeenCalledOnce();
  expect(getDashboard).not.toHaveBeenCalled();
  expect(getSetup).not.toHaveBeenCalled();
});
