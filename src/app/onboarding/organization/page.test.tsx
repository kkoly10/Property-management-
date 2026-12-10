import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import OrganizationOnboardingPage from "./page";

const { getIntent, getDraft, resume, create } = vi.hoisted(() => ({
  getIntent: vi.fn(), getDraft: vi.fn(), resume: vi.fn(), create: vi.fn(),
}));
vi.mock("@/lib/organization/setup", () => ({ getSignupPricingIntent: getIntent, getOrganizationSetupDraft: getDraft }));
vi.mock("./actions", () => ({ resumeClaimedOrganizationAction: resume, createOrganizationAction: create }));

afterEach(() => { cleanup(); vi.resetAllMocks(); });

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
