import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { getAssistedCase, getContext, getOptions, getDraft } = vi.hoisted(() => ({
  getAssistedCase: vi.fn(), getContext: vi.fn(), getOptions: vi.fn(), getDraft: vi.fn(),
}));
vi.mock("@/lib/data/assisted-implementation", () => ({ getAssistedWorkspaceCase: getAssistedCase }));
vi.mock("@/lib/data/portfolio", () => ({ getPropertySetupOptions: getOptions }));
vi.mock("@/lib/organization/setup", () => ({ getSetupOrganization: getContext, getInventorySetupDraft: getDraft }));
vi.mock("./actions", () => ({ createPropertyAction: vi.fn() }));

import PropertyOnboardingPage from "./page";

const active = { organizationId: "ab000000-0000-4000-8000-000000000001", customerPath: "property_manager", headquartersCountryCode: "CA" };
const spanish = { searchParams: Promise.resolve({ lang: "es-MX" }) };
const books = [{
  id: "ab000000-0000-4000-8000-000000000002", organizationId: active.organizationId,
  operatingEntityId: "ab000000-0000-4000-8000-000000000003", label: "Toronto · Operating book", currencyCode: "CAD", countryCode: "CA",
}];

beforeEach(() => {
  vi.clearAllMocks();
  getContext.mockResolvedValue({ state: "active", active });
  getOptions.mockResolvedValue({ mode: "ready", books });
  getDraft.mockResolvedValue(null);
  getAssistedCase.mockResolvedValue({ mode: "mfa" });
});
afterEach(cleanup);

it("localizes manual, import and continue-later handoffs without changing the selected book", async () => {
  render(await PropertyOnboardingPage(spanish));
  const title = screen.getByRole("heading", { name: "Agrega propiedades a tu portafolio" });
  expect(title.closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByRole("link", { name: "Agrega manualmente" })).toHaveAttribute("href", "#manual-property-setup");
  expect(screen.getByRole("link", { name: "Importa el portafolio" })).toHaveAttribute("href", "/app/imports/new?lang=es-MX");
  expect(screen.getByRole("link", { name: "Continúa después" })).toHaveAttribute("href", "/app?lang=es-MX");
  const book = screen.getByLabelText("Entidad operativa y libro contable");
  expect(book).toHaveValue(books[0].id);
  expect(book).toHaveDisplayValue("Toronto · Operating book · CAD");
  expect(book.closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(getAssistedCase).toHaveBeenCalledExactlyOnceWith(active.organizationId);
  expect(screen.getByText(/Verifica tu autenticador/)).toBeVisible();
  expect(screen.queryByText(/no tiene una evaluación vinculada/)).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Abre la configuración de implementación asistida" })).toHaveAttribute("href", "/settings/assisted-implementation");
});

it.each([
  [{ mode: "ready", workspaceCase: null }, /aún no tiene una evaluación vinculada/],
  [{ mode: "ready", workspaceCase: { acceptingValidation: true } }, /acepta validaciones de importación/],
  [{ mode: "ready", workspaceCase: { acceptingValidation: false } }, /consulta.*historial de la evaluación vinculada/],
  [{ mode: "forbidden" }, /Un propietario del espacio de trabajo puede consultar/],
  [{ mode: "error" }, /No pudimos consultar el estado/],
] satisfies [unknown, RegExp][])("uses the returned assisted state without inventing an unavailable claim", async (state, message) => {
  getAssistedCase.mockResolvedValue(state);
  render(await PropertyOnboardingPage(spanish));
  expect(screen.getByText(message)).toBeVisible();
});

it("keeps the exact current validation status without showing the assisted assessment or import identifiers", async () => {
  getAssistedCase.mockResolvedValue({ mode: "ready", workspaceCase: {
    assessmentId: "synthetic-assessment-reference", acceptingValidation: true, latestValidation: {
      importJobId: "synthetic-import-reference", current: false,
    },
  } });
  render(await PropertyOnboardingPage(spanish));
  expect(screen.getByText("La validación de importación registrada ya no está vigente.")).toBeVisible();
  expect(screen.queryByText(/synthetic-(assessment|import)-reference/)).not.toBeInTheDocument();
});

it("does not offer assisted or import choices in the landlord path", async () => {
  getContext.mockResolvedValue({ state: "active", active: { ...active, customerPath: "self_managing" } });
  render(await PropertyOnboardingPage({ searchParams: Promise.resolve({}) }));
  expect(getAssistedCase).not.toHaveBeenCalled();
  expect(screen.queryByRole("link", { name: "Import portfolio" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Continue later" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Create property" })).toBeVisible();
});

it("returns to book creation in Spanish when there is no book without reading implementation status", async () => {
  getOptions.mockResolvedValue({ mode: "ready", books: [] });
  render(await PropertyOnboardingPage(spanish));
  expect(getAssistedCase).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: "Configura una entidad y un libro" })).toHaveAttribute("href", "/onboarding/entity?lang=es-MX");
});
