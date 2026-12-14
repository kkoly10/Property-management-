import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DashboardState } from "@/lib/data/dashboard";

const { getDashboard, getContext, getSetup, getRental, getImportResume, getTeamSetup, getOwnershipSetup, getPaymentSetup } = vi.hoisted(() => ({
  getDashboard: vi.fn(), getContext: vi.fn(), getSetup: vi.fn(), getRental: vi.fn(), getImportResume: vi.fn(),
  getTeamSetup: vi.fn(), getOwnershipSetup: vi.fn(), getPaymentSetup: vi.fn(),
}));
vi.mock("@/lib/data/dashboard", () => ({ getDashboardState: getDashboard }));
vi.mock("@/lib/data/imports", () => ({ getFirstPortfolioImportResume: getImportResume }));
vi.mock("@/lib/data/ownership-setup", () => ({ getFirstPropertyOwnershipSetup: getOwnershipSetup }));
vi.mock("@/lib/data/payment-setup", () => ({ getProfessionalPaymentSetup: getPaymentSetup }));
vi.mock("@/lib/data/staff", () => ({ getFirstTeamSetup: getTeamSetup }));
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

async function open(query: Record<string, string | string[] | undefined> = {}) {
  return render(await DashboardPage({ searchParams: Promise.resolve(query) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  getContext.mockResolvedValue({ state: "active", active });
  getDashboard.mockResolvedValue(dashboard);
  getSetup.mockResolvedValue({ mode: "ready", hasBook: true, hasInventory: false, pricing: { plan: "pro", country: "CA", period: "annual" } });
  getImportResume.mockResolvedValue({ mode: "none" });
  getTeamSetup.mockResolvedValue("none");
  getOwnershipSetup.mockResolvedValue({ mode: "none" });
  getPaymentSetup.mockResolvedValue({ mode: "none" });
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
  getSetup.mockResolvedValueOnce({ mode: "ready", hasBook: true, hasInventory: true, pricing: null });
  await open({ lang: ["es-MX", "en-US"] });
  expect(screen.getByRole("heading", { name: "Command center" })).toBeVisible();
  for (const name of ["Needs attention", "Portfolio performance", "Recent activity"]) {
    expect(screen.getByRole("heading", { name })).toBeVisible();
  }
  expect(screen.getByRole("link", { name: /^Reset$/ })).toHaveAttribute("href", "/app");
  const apply = screen.getByRole<HTMLButtonElement>("button", { name: /^Apply$/ });
  expect(new FormData(apply.form!).has("lang")).toBe(false);
  expect(screen.queryByText("Continue workspace setup")).not.toBeInTheDocument();
  expect(getImportResume).not.toHaveBeenCalled();
});

it.each([
  {
    locale: "es-MX", roleCode: "org_owner", title: "No se pudo consultar el avance de la configuración",
    retry: "Vuelve a cargar el avance de la configuración", financeHeading: "Pagos y conciliación",
  },
  {
    locale: "en-US", roleCode: "org_admin", title: "Workspace setup progress is unavailable",
    retry: "Reload setup progress", financeHeading: "Payments & reconciliation",
  },
])("keeps the $locale dashboard and its scope when the setup progress read fails", async ({ locale, roleCode, title, retry, financeHeading }) => {
  const period = { from: "2026-11-01", to: "2026-11-30" };
  getContext.mockResolvedValueOnce({ state: "active", active: { ...active, roleCode } });
  getSetup.mockResolvedValueOnce({ mode: "unavailable" });
  await open({ lang: locale, propertyId, bookId: accountingBookId, ...period });

  expect(screen.getByRole("heading", { name: financeHeading })).toBeVisible();
  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent(title);
  const reload = new URL(within(alert).getByRole<HTMLAnchorElement>("link", { name: retry }).href);
  expect(reload.pathname).toBe("/app");
  expect(Object.fromEntries(reload.searchParams)).toEqual({
    ...period, propertyId, bookId: accountingBookId, ...(locale === "es-MX" ? { lang: locale } : {}),
  });
  expect(getSetup).toHaveBeenCalledExactlyOnceWith(organizationId, false);
  expect(getImportResume).not.toHaveBeenCalled();
  expect(screen.queryByRole("link", { name: /set up portfolio|configura tu portafolio/i })).not.toBeInTheDocument();
});

it("only reads workspace setup progress for a workspace owner or administrator", async () => {
  getContext.mockResolvedValueOnce({ state: "active", active: { ...active, roleCode: "property_staff" } });
  await open();
  expect(screen.getByRole("heading", { name: "Command center" })).toBeVisible();
  expect(getSetup).not.toHaveBeenCalled();
  expect(getTeamSetup).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it.each(["org_owner", "org_admin"])("offers optional team setup to the selected %s after inventory is ready", async (roleCode) => {
  getContext.mockResolvedValueOnce({ state: "active", active: { ...active, roleCode } });
  getSetup.mockResolvedValueOnce({ mode: "ready", hasBook: true, hasInventory: true, pricing: null });
  getTeamSetup.mockResolvedValueOnce("available");
  await open({ lang: "es-MX" });

  expect(getTeamSetup).toHaveBeenCalledExactlyOnceWith(organizationId);
  expect(screen.getByText("Configura tu equipo (opcional)")).toBeVisible();
  expect(screen.getByRole("link", { name: "Abre la configuración del equipo (en inglés)" })).toHaveAttribute(
    "href", `/settings/team?workspace=${organizationId}&lang=es-MX`,
  );
  expect(screen.getByRole("heading", { name: "Pagos y conciliación" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Configura tu portafolio" })).not.toBeInTheDocument();
});

it("offers a scoped retry when the team setup read is unavailable", async () => {
  getSetup.mockResolvedValueOnce({ mode: "ready", hasBook: true, hasInventory: true, pricing: null });
  getTeamSetup.mockResolvedValueOnce("unavailable");
  await open({ propertyId, bookId: accountingBookId });

  expect(screen.getByText("Team setup status is unavailable")).toBeVisible();
  const retry = screen.getByRole<HTMLAnchorElement>("link", { name: "Reload team setup status" });
  expect(new URL(retry.href).searchParams.get("propertyId")).toBe(propertyId);
  expect(new URL(retry.href).searchParams.get("bookId")).toBe(accountingBookId);
  expect(screen.queryByRole("link", { name: "Open team settings" })).not.toBeInTheDocument();
});

it("does not read team setup for a mismatched dashboard workspace", async () => {
  getSetup.mockResolvedValueOnce({ mode: "ready", hasBook: true, hasInventory: true, pricing: null });
  getDashboard.mockResolvedValueOnce({ ...dashboard, scope: { ...dashboard.scope, organizationId: propertyId } });
  await open();

  expect(getTeamSetup).not.toHaveBeenCalled();
  expect(getOwnershipSetup).not.toHaveBeenCalled();
  expect(getPaymentSetup).not.toHaveBeenCalled();
  expect(screen.queryByRole("link", { name: "Open team settings" })).not.toBeInTheDocument();
});

it("offers the optional ownership step in Mexican Spanish for the exact first property", async () => {
  getSetup.mockResolvedValueOnce({ mode: "ready", hasBook: true, hasInventory: true, pricing: null });
  getOwnershipSetup.mockResolvedValueOnce({ mode: "ready", target: { organizationId, propertyId, propertyName: "Toronto House" } });
  await open({ lang: "es-MX" });

  expect(getOwnershipSetup).toHaveBeenCalledExactlyOnceWith(organizationId, null);
  expect(screen.getByText("Registra la titularidad (opcional)")).toBeVisible();
  expect(screen.getByText(/participación en Toronto House/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Abre la configuración de propietarios (en inglés)" })).toHaveAttribute(
    "href", `/app/owners?setupWorkspace=${organizationId}&setupProperty=${propertyId}&lang=es-MX`,
  );
});

it("retries ownership status inside the same selected property and accounting book", async () => {
  getSetup.mockResolvedValueOnce({ mode: "ready", hasBook: true, hasInventory: true, pricing: null });
  getDashboard.mockResolvedValueOnce({ ...dashboard, scope: { ...dashboard.scope, propertyId, accountingBookId } });
  getOwnershipSetup.mockResolvedValueOnce({ mode: "unavailable" });
  await open({ propertyId, bookId: accountingBookId });

  expect(getOwnershipSetup).toHaveBeenCalledExactlyOnceWith(organizationId, propertyId);
  const retry = screen.getByRole<HTMLAnchorElement>("link", { name: "Reload ownership setup status" });
  expect(new URL(retry.href).searchParams.get("propertyId")).toBe(propertyId);
  expect(new URL(retry.href).searchParams.get("bookId")).toBe(accountingBookId);
  expect(screen.queryByRole("link", { name: "Open owner setup" })).not.toBeInTheDocument();
});

it.each([{ propertyId }, { propertyId: [propertyId, organizationId] }, { bookId: accountingBookId }])(
  "does not substitute a different property for an unresolved scope %j", async (query) => {
    getSetup.mockResolvedValueOnce({ mode: "ready", hasBook: true, hasInventory: true, pricing: null });
    await open(query);
    expect(getOwnershipSetup).not.toHaveBeenCalled();
    expect(screen.queryByRole("link", { name: "Open owner setup" })).not.toBeInTheDocument();
  },
);

it("links the Spanish dashboard to the exact first book’s entity and explains missing Stripe configuration", async () => {
  const entityId = "ab000000-0000-4000-8000-000000000013";
  getSetup.mockResolvedValueOnce({ mode: "ready", hasBook: true, hasInventory: true, pricing: null });
  getPaymentSetup.mockResolvedValueOnce({ mode: "ready", target: { organizationId, operatingEntityId: entityId,
    entityDisplayName: "Canadian Operations", status: "not_connected", stripeConfigured: false } });
  await open({ lang: "es-MX" });

  expect(getPaymentSetup).toHaveBeenCalledExactlyOnceWith(organizationId, accountingBookId);
  expect(screen.getByText("Canadian Operations · Stripe no está conectado")).toBeVisible();
  expect(screen.getByText("Stripe no está configurado en este entorno.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Abre la configuración de pagos" })).toHaveAttribute(
    "href", `/settings/payments?workspace=${organizationId}&entity=${entityId}&lang=es-MX`,
  );
});

it("requires a book selection when the portfolio spans multiple books", async () => {
  const secondBook = "ab000000-0000-4000-8000-000000000014";
  getSetup.mockResolvedValueOnce({ mode: "ready", hasBook: true, hasInventory: true, pricing: null });
  getDashboard.mockResolvedValueOnce({ ...dashboard, scope: { ...dashboard.scope, propertyCount: 2 }, filters: {
    ...dashboard.filters, properties: [...dashboard.filters.properties,
      { propertyId: "ab000000-0000-4000-8000-000000000015", name: "Second Property", accountingBookId: secondBook, currencyCode: "USD" }],
  } });
  await open();

  expect(getPaymentSetup).not.toHaveBeenCalled();
  expect(screen.queryByRole("link", { name: "Open payment settings" })).not.toBeInTheDocument();
});

it("uses the explicitly selected book and keeps its scope if the payment setup lookup is unavailable", async () => {
  getSetup.mockResolvedValueOnce({ mode: "ready", hasBook: true, hasInventory: true, pricing: null });
  getDashboard.mockResolvedValueOnce({ ...dashboard, scope: { ...dashboard.scope, accountingBookId } });
  getPaymentSetup.mockResolvedValueOnce({ mode: "unavailable" });
  await open({ bookId: accountingBookId });

  expect(getPaymentSetup).toHaveBeenCalledExactlyOnceWith(organizationId, accountingBookId);
  const retry = screen.getByRole<HTMLAnchorElement>("link", { name: "Reload payment setup status" });
  expect(new URL(retry.href).searchParams.get("bookId")).toBe(accountingBookId);
  expect(screen.queryByRole("link", { name: "Open payment settings" })).not.toBeInTheDocument();
});

it("offers the validated import in the selected professional workspace alongside ordinary setup", async () => {
  const jobId = "ab000000-0000-4000-8000-000000000013";
  getImportResume.mockResolvedValueOnce({ mode: "exact", jobId });
  await open({ lang: "es-MX" });
  expect(getImportResume).toHaveBeenCalledExactlyOnceWith(organizationId);
  expect(getTeamSetup).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: "Revisa la importación validada" })).toHaveAttribute("href", `/app/imports/${jobId}?lang=es-MX`);
  expect(screen.getByRole("link", { name: "Configura tu portafolio" })).toHaveAttribute("href", "/onboarding/property?lang=es-MX");
});

it("keeps the open-book prerequisite and does not look for an import without it", async () => {
  getSetup.mockResolvedValueOnce({ mode: "ready", hasBook: false, hasInventory: false, pricing: null });
  await open({ lang: "es-MX" });
  expect(getImportResume).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: "Configura el libro contable" })).toHaveAttribute("href", "/onboarding/entity?lang=es-MX");
});

it("renders the landlord's existing workspace instead of the professional dashboard", async () => {
  getContext.mockResolvedValueOnce({ state: "active", active: { ...active, customerPath: "self_managing" } });
  await open({ lang: "es-MX" });
  expect(screen.getByRole("heading", { name: "Rental workspace fixture" })).toHaveAttribute("lang", "es-MX");
  expect(getRental).toHaveBeenCalledOnce();
  expect(getDashboard).not.toHaveBeenCalled();
  expect(getSetup).not.toHaveBeenCalled();
  expect(getImportResume).not.toHaveBeenCalled();
});
