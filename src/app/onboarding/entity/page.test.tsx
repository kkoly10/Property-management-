import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { getContext, getSetup, getDraft } = vi.hoisted(() => ({
  getContext: vi.fn(), getSetup: vi.fn(), getDraft: vi.fn(),
}));
vi.mock("@/lib/organization/setup", () => ({
  getSetupOrganization: getContext, getWorkspaceSetup: getSetup, getWorkspaceBookDraft: getDraft,
}));
vi.mock("./entity-book-form", () => ({ EntityBookForm: () => <form aria-label="Entity setup fixture" /> }));

import EntityOnboardingPage from "./page";

const spanish = { searchParams: Promise.resolve({ lang: "es-MX" }) };
const organizationId = "ab000000-0000-4000-8000-000000000010";
const active = { organizationId, customerPath: "property_manager" };
beforeEach(() => { vi.resetAllMocks(); });
afterEach(cleanup);

it.each([
  {
    lang: "es-MX", alert: "No pudimos comprobar si este espacio de trabajo ya tiene un libro contable abierto.",
    retry: "Vuelve a cargar la configuración de la entidad", path: "/onboarding/entity?lang=es-MX",
  },
  {
    lang: "en-US", alert: "We could not check whether this workspace already has an open accounting book.",
    retry: "Reload entity setup", path: "/onboarding/entity",
  },
])("offers only the scoped $lang retry while checking for an open accounting book is unavailable", async ({ lang, alert, retry, path }) => {
  getContext.mockResolvedValueOnce({ state: "active", active });
  getSetup.mockResolvedValueOnce({ mode: "unavailable" });
  getDraft.mockResolvedValueOnce({ revision: 1, fields: { legalName: "Existing draft" } });
  render(await EntityOnboardingPage({ searchParams: Promise.resolve({ lang }) }));

  expect(getSetup).toHaveBeenCalledExactlyOnceWith(organizationId, false);
  expect(getDraft).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent(alert);
  expect(screen.getByRole("link", { name: retry })).toHaveAttribute("href", path);
  expect(screen.getByRole("link", { name: retry })).toHaveAccessibleDescription(alert);
  expect(screen.getAllByRole("link")).toHaveLength(1);
  expect(screen.queryByRole("form", { name: "Entity setup fixture" })).not.toBeInTheDocument();
});

it("offers a Spanish read-only retry when the selected professional entity draft cannot load", async () => {
  getContext.mockResolvedValueOnce({ state: "active", active });
  getSetup.mockResolvedValueOnce({ mode: "ready", hasBook: false });
  getDraft.mockResolvedValueOnce(null);
  render(await EntityOnboardingPage(spanish));
  expect(getDraft).toHaveBeenCalledExactlyOnceWith(organizationId);
  expect(screen.getByRole("alert")).toHaveTextContent("No pudimos abrir este borrador.");
  expect(screen.getByRole("link", { name: "Vuelve a cargar la configuración de la entidad" })).toHaveAttribute("href", "/onboarding/entity?lang=es-MX");
  expect(screen.queryByRole("form", { name: "Entity setup fixture" })).not.toBeInTheDocument();
});

it("resumes the entity draft once the selected professional workspace is known to have no open book", async () => {
  getContext.mockResolvedValueOnce({ state: "active", active });
  getSetup.mockResolvedValueOnce({ mode: "ready", hasBook: false });
  getDraft.mockResolvedValueOnce({ revision: 0, fields: {} });
  render(await EntityOnboardingPage(spanish));
  expect(getDraft).toHaveBeenCalledExactlyOnceWith(organizationId);
  expect(screen.getByRole("form", { name: "Entity setup fixture" })).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("continues from a confirmed open book to localized portfolio setup", async () => {
  getContext.mockResolvedValueOnce({ state: "active", active });
  getSetup.mockResolvedValueOnce({ mode: "ready", hasBook: true });
  render(await EntityOnboardingPage(spanish));
  expect(getDraft).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: "Continúa la configuración de tus propiedades" }))
    .toHaveAttribute("href", "/onboarding/property?lang=es-MX");
});

it("keeps the preview form available when setup has no selected workspace", async () => {
  getContext.mockResolvedValueOnce({ state: "setup" });
  render(await EntityOnboardingPage(spanish));
  expect(getSetup).not.toHaveBeenCalled();
  expect(getDraft).not.toHaveBeenCalled();
  expect(screen.getByRole("form", { name: "Entity setup fixture" })).toBeVisible();
});

it.each([
  { language: "Mexican Spanish", lang: "es-MX", label: "Configura tu renta", href: "/app/rentals/new?lang=es-MX" },
  { language: "default English", lang: undefined, label: "Set up your rental", href: "/app/rentals/new" },
])("keeps self-managing workspaces on rental setup in $language", async ({ lang, label, href }) => {
  getContext.mockResolvedValueOnce({ state: "active", active: { ...active, customerPath: "self_managing" } });
  getSetup.mockResolvedValueOnce({ mode: "unavailable" });
  render(await EntityOnboardingPage({ searchParams: Promise.resolve({ lang }) }));
  expect(getSetup).toHaveBeenCalledExactlyOnceWith(organizationId, true);
  expect(getDraft).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: label })).toHaveAttribute("href", href);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("keeps the selected language on the workspace recovery link", async () => {
  getContext.mockResolvedValueOnce({ state: "unselected" });
  render(await EntityOnboardingPage(spanish));
  expect(screen.getByRole("link", { name: "Abre tus espacios de trabajo" })).toHaveAttribute("href", "/app?lang=es-MX");
});
