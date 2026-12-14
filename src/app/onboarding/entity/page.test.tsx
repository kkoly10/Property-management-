import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const { getContext, getSetup, getDraft } = vi.hoisted(() => ({
  getContext: vi.fn(), getSetup: vi.fn(), getDraft: vi.fn(),
}));
vi.mock("@/lib/organization/setup", () => ({
  getSetupOrganization: getContext, getWorkspaceSetup: getSetup, getWorkspaceBookDraft: getDraft,
}));
vi.mock("./entity-book-form", () => ({ EntityBookForm: () => <form aria-label="Entity setup fixture" /> }));

import EntityOnboardingPage from "./page";

const spanish = { searchParams: Promise.resolve({ lang: "es-MX" }) };
afterEach(cleanup);

it("offers a Spanish read-only retry when the selected professional entity draft cannot load", async () => {
  const organizationId = "ab000000-0000-4000-8000-000000000010";
  getContext.mockResolvedValueOnce({ state: "active", active: { organizationId, customerPath: "property_manager" } });
  getSetup.mockResolvedValueOnce({ mode: "ready", hasBook: false });
  getDraft.mockResolvedValueOnce(null);
  render(await EntityOnboardingPage(spanish));
  expect(getDraft).toHaveBeenCalledExactlyOnceWith(organizationId);
  expect(screen.getByRole("alert")).toHaveTextContent("No pudimos abrir este borrador.");
  expect(screen.getByRole("link", { name: "Vuelve a cargar la configuración de la entidad" })).toHaveAttribute("href", "/onboarding/entity?lang=es-MX");
  expect(screen.queryByRole("form", { name: "Entity setup fixture" })).not.toBeInTheDocument();
});

it("keeps the selected language on the workspace recovery link", async () => {
  getContext.mockResolvedValueOnce({ state: "selection_required" });
  render(await EntityOnboardingPage(spanish));
  expect(screen.getByRole("link", { name: "Abre tus espacios de trabajo" })).toHaveAttribute("href", "/app?lang=es-MX");
});
