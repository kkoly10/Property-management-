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
const english = { searchParams: Promise.resolve({}) };
const spanish = { searchParams: Promise.resolve({ lang: "es-MX" }) };
const books = [{
  id: "ab000000-0000-4000-8000-000000000002", organizationId: active.organizationId,
  operatingEntityId: "ab000000-0000-4000-8000-000000000003", label: "Toronto · Operating book", currencyCode: "CAD", countryCode: "CA",
}];

beforeEach(() => {
  vi.clearAllMocks();
  getContext.mockResolvedValue({ state: "active", active });
  getOptions.mockResolvedValue({ mode: "ready", books });
  getDraft.mockResolvedValue({ revision: 0, fields: {}, operationKey: null });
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
  const propertyForm = screen.getByRole<HTMLButtonElement>("button", { name: "Crea la propiedad" }).form!;
  expect(new FormData(propertyForm).get("revision")).toBe("0");
  expect(screen.getByRole("button", { name: "Guarda el borrador de la propiedad" })).toBeEnabled();
  expect(getAssistedCase).toHaveBeenCalledExactlyOnceWith(active.organizationId);
  // First-run setup never asks for an authenticator.
  expect(screen.queryByText(/autenticador/)).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Implementación asistida" })).not.toBeInTheDocument();
});

it.each([
  { parameters: english, label: "Request an implementation assessment" },
  { parameters: spanish, label: "Solicita una evaluación de implementación (formulario en inglés)" },
])("opens the public assessment from the professional setup choices ($label)", async ({ parameters, label }) => {
  getAssistedCase.mockResolvedValue({ mode: "ready", workspaceCase: null });
  render(await PropertyOnboardingPage(parameters));

  const request = screen.getByRole("link", { name: label });
  expect(request).toHaveAttribute("href", "/enterprise");
  expect(request).toHaveAttribute("hreflang", "en");
  expect(request).toHaveAttribute("referrerpolicy", "no-referrer");
});

it.each([
  {
    parameters: english, lang: null, unavailable: "Property draft unavailable", retry: "Reload property setup",
    helper: "Reload this step before entering property details.", create: "Create property", save: "Save property draft",
    importLabel: "Import portfolio", importPath: "/app/imports/new", defer: "Continue later", deferPath: "/app",
  },
  {
    parameters: spanish, lang: "es-MX", unavailable: "El borrador de la propiedad no está disponible",
    retry: "Vuelve a cargar la configuración de la propiedad", helper: "Vuelve a cargar este paso antes de ingresar los datos de la propiedad.",
    create: "Crea la propiedad", save: "Guarda el borrador de la propiedad", importLabel: "Importa el portafolio",
    importPath: "/app/imports/new?lang=es-MX", defer: "Continúa después", deferPath: "/app?lang=es-MX",
  },
])("keeps import and deferral available when the manual draft cannot load ($lang)", async (entry) => {
  getDraft.mockResolvedValue(null);

  render(await PropertyOnboardingPage(entry.parameters));

  expect(getDraft).toHaveBeenCalledExactlyOnceWith(active.organizationId, "property");
  expect(screen.getByRole("alert")).toHaveTextContent(entry.unavailable);
  const retry = screen.getByRole<HTMLButtonElement>("button", { name: entry.retry });
  expect(retry).toHaveAccessibleDescription(entry.helper);
  expect(retry.form).toHaveAttribute("method", "get");
  expect(retry.form).toHaveAttribute("action", "/onboarding/property#manual-property-setup");
  expect(new FormData(retry.form!).get("lang")).toBe(entry.lang);
  expect(screen.queryByRole("button", { name: entry.create })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: entry.save })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: entry.importLabel })).toHaveAttribute("href", entry.importPath);
  expect(screen.getByRole("link", { name: entry.defer })).toHaveAttribute("href", entry.deferPath);
});

it("restores the returning operator's exact book, data, revision and operation key", async () => {
  const savedBook = { ...books[0], id: "ab000000-0000-4000-8000-000000000004", label: "Montréal · Operating book" };
  const operationKey = "ab000000-0000-4000-8000-000000000005";
  getOptions.mockResolvedValue({ mode: "ready", books: [...books, savedBook] });
  getDraft.mockResolvedValue({ revision: 3, fields: { accountingBookId: savedBook.id, name: "Duplex Montréal" }, operationKey });

  render(await PropertyOnboardingPage(spanish));

  expect(screen.getByLabelText("Entidad operativa y libro contable")).toHaveValue(savedBook.id);
  expect(screen.getByLabelText("Nombre de la propiedad")).toHaveValue("Duplex Montréal");
  const propertyForm = screen.getByRole<HTMLButtonElement>("button", { name: "Crea la propiedad" }).form!;
  const submitted = new FormData(propertyForm);
  expect(submitted.get("revision")).toBe("3");
  expect(submitted.get("idempotencyKey")).toBe(operationKey);
  expect(submitted.get("organizationId")).toBe(active.organizationId);
});

it("retains the disconnected preview without reading a workspace draft", async () => {
  getContext.mockResolvedValue({ state: "setup" });
  getOptions.mockResolvedValue({ mode: "setup", books });

  render(await PropertyOnboardingPage(spanish));

  expect(getDraft).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent("Vista previa de la configuración");
  expect(screen.getByLabelText("Entidad operativa y libro contable")).toHaveValue(books[0].id);
  expect(screen.queryByRole("button", { name: "Guarda el borrador de la propiedad" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Vuelve a cargar la configuración de la propiedad" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /Solicita una evaluación de implementación/ })).not.toBeInTheDocument();
});

it.each([
  [{ mode: "ready", workspaceCase: { acceptingValidation: true } }, /acepta validaciones de importación/],
  [{ mode: "ready", workspaceCase: { acceptingValidation: false } }, /consulta.*historial de la evaluación vinculada/],
] satisfies [unknown, RegExp][])("shows a linked assessment's status with a link to its settings", async (state, message) => {
  getAssistedCase.mockResolvedValue(state);
  render(await PropertyOnboardingPage(spanish));
  expect(screen.getByText(message)).toBeVisible();
  expect(screen.getByRole("link", { name: "Abre la configuración de implementación asistida" })).toHaveAttribute("href", "/settings/assisted-implementation");
});

it.each([
  { mode: "ready", workspaceCase: null }, { mode: "mfa" }, { mode: "forbidden" }, { mode: "error" },
])("shows no assisted implementation panel when nothing is linked or it cannot be read ($mode)", async (state) => {
  getAssistedCase.mockResolvedValue(state);
  render(await PropertyOnboardingPage(spanish));
  expect(screen.queryByRole("heading", { name: "Implementación asistida" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Crea la propiedad" })).toBeVisible();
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
  expect(screen.queryByRole("link", { name: "Request an implementation assessment" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Continue later" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Create property" })).toBeVisible();
});

it("returns to book creation in Spanish when there is no book without reading implementation status", async () => {
  getOptions.mockResolvedValue({ mode: "ready", books: [] });
  render(await PropertyOnboardingPage(spanish));
  expect(getAssistedCase).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: "Configura una entidad y un libro" })).toHaveAttribute("href", "/onboarding/entity?lang=es-MX");
});

it.each(["property_manager", "self_managing"])("returns to a %s workspace in Spanish when the book list cannot load", async (customerPath) => {
  getContext.mockResolvedValueOnce({ state: "active", active: { ...active, customerPath } });
  getOptions.mockResolvedValueOnce({ mode: "error", books: [] });
  render(await PropertyOnboardingPage(spanish));
  expect(screen.getByRole("alert")).toHaveTextContent("Los libros contables no están disponibles");
  expect(screen.getByRole("link", { name: "Abre tus espacios de trabajo" })).toHaveAttribute("href", "/app?lang=es-MX");
});
