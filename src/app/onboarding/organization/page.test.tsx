import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { resolveOrganizationConsent, requiresPublishedLegalDocuments } from "@/lib/legal/registry";
import OrganizationOnboardingPage from "./page";

const { getIntent, getDraft, resume, create } = vi.hoisted(() => ({
  getIntent: vi.fn(), getDraft: vi.fn(), resume: vi.fn(), create: vi.fn(),
}));
vi.mock("@/lib/organization/setup", () => ({ getSignupPricingIntent: getIntent, getOrganizationSetupDraft: getDraft }));
vi.mock("./actions", () => ({ resumeClaimedOrganizationAction: resume, createOrganizationAction: create }));

afterEach(() => { cleanup(); vi.resetAllMocks(); });

const pricedIntent = {
  id: "20000000-0000-4000-8000-000000000001", organizationId: null, customerPath: "property_manager",
  pricing: { plan: "pro", country: "CA", period: "annual" },
};

it.each([
  {
    lang: undefined, intent: null, path: "self_managing",
    title: "Workspace setup unavailable", description: "Reload this page before entering your workspace details.",
    retry: "Reload workspace setup", create: "Create Crecy workspace", save: "Save workspace draft",
  },
  {
    lang: "es-MX", intent: pricedIntent, path: "property_manager",
    title: "La configuración del espacio de trabajo no está disponible",
    description: "Vuelve a cargar esta página antes de ingresar los datos de tu espacio de trabajo.",
    retry: "Vuelve a cargar la configuración", create: "Crea tu espacio de trabajo en Crecy", save: "Guarda el borrador",
  },
])("offers a read-only retry instead of an empty creation form when the draft is unavailable ($lang)", async (entry) => {
  getIntent.mockResolvedValue(entry.intent);
  getDraft.mockResolvedValue({ mode: "unavailable" });

  render(await OrganizationOnboardingPage({ searchParams: Promise.resolve({
    path: "self_managing", intent: entry.intent?.id, lang: entry.lang,
  }) }));

  expect(getDraft).toHaveBeenCalledExactlyOnceWith(entry.path, entry.intent?.id);
  expect(screen.getByRole("alert")).toHaveTextContent(entry.title);
  const retry = screen.getByRole<HTMLButtonElement>("button", { name: entry.retry });
  expect(retry).toHaveAccessibleDescription(entry.description);
  expect(retry.form).toHaveAttribute("action", "/onboarding/organization");
  expect(retry.form).toHaveAttribute("method", "get");
  const parameters = new FormData(retry.form!);
  expect(parameters.get("path")).toBe(entry.path);
  expect(parameters.get("intent")).toBe(entry.intent?.id ?? null);
  expect(parameters.get("lang")).toBe(entry.lang ?? null);
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: entry.create })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: entry.save })).not.toBeInTheDocument();
  expect(create).not.toHaveBeenCalled();
});

it("renders a successful empty draft as revision zero with the workspace setup controls", async () => {
  getIntent.mockResolvedValue(null);
  getDraft.mockResolvedValue({ mode: "ready", draft: { revision: 0, fields: {}, operationKey: null } });
  render(await OrganizationOnboardingPage({ searchParams: Promise.resolve({ path: "self_managing" }) }));

  const createButton = screen.getByRole<HTMLButtonElement>("button", { name: "Create Crecy workspace" });
  const fields = new FormData(createButton.form!);
  expect(fields.get("startPath")).toBe("self_managing");
  expect(fields.get("setupRevision")).toBe("0");
  expect(screen.getByRole("button", { name: "Save workspace draft" })).toBeEnabled();
});

it("restores the saved operation, selected geography and current consent version in Spanish", async () => {
  const operationKey = "30000000-0000-4000-8000-000000000002";
  getIntent.mockResolvedValue(pricedIntent);
  getDraft.mockResolvedValue({ mode: "ready", draft: { revision: 3, operationKey,
    fields: { displayName: "Synthetic workspace", headquartersCountryCode: "CA", defaultLocale: "fr-CA", defaultTimeZone: "America/Halifax" },
  } });
  render(await OrganizationOnboardingPage({ searchParams: Promise.resolve({ lang: "es-MX", intent: pricedIntent.id }) }));

  expect(screen.getByLabelText("Nombre del espacio de trabajo")).toHaveValue("Synthetic workspace");
  expect(screen.getByLabelText("Configuración regional del espacio de trabajo")).toHaveValue("fr-CA");
  expect(screen.getByLabelText("Zona horaria")).toHaveValue("America/Halifax");
  const createButton = screen.getByRole<HTMLButtonElement>("button", { name: "Crea tu espacio de trabajo en Crecy" });
  const fields = new FormData(createButton.form!);
  expect(fields.get("setupRevision")).toBe("3");
  expect(fields.get("idempotencyKey")).toBe(operationKey);
  expect(fields.get("signupIntentId")).toBe(pricedIntent.id);
  const consent = resolveOrganizationConsent({ requirePublished: requiresPublishedLegalDocuments() });
  expect(consent.ok).toBe(true);
  if (consent.ok) expect(fields.get("consentVersion")).toBe(consent.binding.version);
});

it("preserves the disconnected organization form preview without an actionable draft retry", async () => {
  getIntent.mockResolvedValue(null);
  getDraft.mockResolvedValue({ mode: "setup" });
  render(await OrganizationOnboardingPage({ searchParams: Promise.resolve({}) }));

  expect(screen.getByRole("button", { name: "Create Crecy workspace" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Save workspace draft" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Reload workspace setup" })).not.toBeInTheDocument();
});

it("offers the existing claim as a localized POST without creating or accepting anything", async () => {
  const id = "20000000-0000-4000-8000-000000000001";
  getIntent.mockResolvedValue({ id, organizationId: "40000000-0000-4000-8000-000000000001", customerPath: "property_manager",
    pricing: { plan: "pro", country: "CA", period: "annual" } });
  resume.mockResolvedValue({ status: "error", message: "El espacio de trabajo creado no está disponible" });
  render(await OrganizationOnboardingPage({ searchParams: Promise.resolve({ intent: id, path: "self_managing", lang: "es-MX" }) }));

  expect(screen.getByRole("heading", { name: "Ya se creó un espacio de trabajo con este registro." })).toBeVisible();
  const button = screen.getByRole("button", { name: "Continúa al espacio de trabajo creado" });
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(getDraft).not.toHaveBeenCalled();
  expect(resume).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  expect(Object.fromEntries(new FormData(button.closest("form")!))).toEqual({ intent: id, lang: "es-MX" });

  fireEvent.click(button);
  const error = await screen.findByRole("alert");
  await waitFor(() => expect(error).toHaveFocus());
  expect(error).toHaveTextContent("El espacio de trabajo creado no está disponible");
  expect(screen.getByRole("link", { name: "Abre tus espacios de trabajo" })).toHaveAttribute("href", "/app?lang=es-MX");
});
