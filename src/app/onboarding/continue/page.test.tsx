import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { getContext, getIntent, redirect } = vi.hoisted(() => ({
  getContext: vi.fn(),
  getIntent: vi.fn(),
  redirect: vi.fn((target: string) => { throw new Error(`REDIRECT:${target}`); }),
}));
vi.mock("@/lib/organization/setup", () => ({ getSetupOrganization: getContext, getSignupPricingIntent: getIntent }));
vi.mock("next/navigation", () => ({ redirect }));

import ContinueSignupPage from "./page";

const intentId = "20000000-0000-4000-8000-000000000001";
const parameters = (path: string) => ({ searchParams: Promise.resolve({ intent: intentId, path }) });

beforeEach(() => {
  vi.clearAllMocks();
  getIntent.mockResolvedValue({
    id: intentId, customerPath: "property_manager", organizationId: null, pricing: { plan: "pro", country: "CA", period: "annual" },
  });
});
afterEach(cleanup);

it("takes a new operator to setup using the verified preference's workspace type", async () => {
  getContext.mockResolvedValue({ state: "none" });
  await expect(ContinueSignupPage(parameters("self_managing"))).rejects.toThrow(
    `REDIRECT:/onboarding/organization?path=property_manager&intent=${intentId}`,
  );
});

it("lets an existing operator choose between current workspaces and separate setup", async () => {
  getContext.mockResolvedValue({ state: "active" });
  render(await ContinueSignupPage(parameters("property_manager")));
  expect(redirect).not.toHaveBeenCalled();
  expect(screen.getByText(/Plan preference Pro · Canada · annual/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Open workspaces" })).toHaveAttribute("href", "/app");
  expect(screen.getByRole("link", { name: "Create a separate workspace" })).toHaveAttribute(
    "href", `/onboarding/organization?path=property_manager&intent=${intentId}`,
  );
});

it("keeps a claimed Spanish intent on its receipt route even with another active workspace", async () => {
  getContext.mockResolvedValue({ state: "active", active: { organizationId: "40000000-0000-4000-8000-000000000001" } });
  getIntent.mockResolvedValue({
    id: intentId, customerPath: "property_manager", organizationId: "40000000-0000-4000-8000-000000000002",
    pricing: { plan: "pro", country: "CA", period: "annual" },
  });
  await expect(ContinueSignupPage({ searchParams: Promise.resolve({ intent: intentId, path: "property_manager", lang: "es-MX" }) }))
    .rejects.toThrow(`REDIRECT:/onboarding/organization?path=property_manager&intent=${intentId}&lang=es-MX`);
  expect(redirect).toHaveBeenCalledTimes(1);
});

it("preserves Spanish separately from the actor's verified preference and geographic price book", async () => {
  getContext.mockResolvedValue({ state: "active" });
  render(await ContinueSignupPage({ searchParams: Promise.resolve({ intent: intentId, path: "self_managing", lang: "es-MX" }) }));
  expect(screen.getByRole("heading", { name: "Continúa la configuración de tu espacio de trabajo" }).closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByText(/Plan preferido Pro · Canadá · anual/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Abre tus espacios de trabajo" })).toHaveAttribute("href", "/app?lang=es-MX");
  expect(screen.getByRole("link", { name: "Crea un espacio de trabajo separado" })).toHaveAttribute(
    "href", `/onboarding/organization?path=property_manager&intent=${intentId}&lang=es-MX`,
  );
});

it("offers recovery without exposing another actor's plan preference", async () => {
  getContext.mockResolvedValue({ state: "active" });
  getIntent.mockResolvedValue(null);
  render(await ContinueSignupPage(parameters("property_manager")));
  expect(screen.getByText(/This link could not recover a pricing preference/)).toBeVisible();
  expect(screen.queryByText(/Plan preference Pro/)).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Review pricing" })).toHaveAttribute("href", "/pricing?path=property_manager");
});

it("offers Spanish pricing recovery for the explicitly selected landlord path", async () => {
  getContext.mockResolvedValue({ state: "none" });
  getIntent.mockResolvedValue(null);
  const searchParams = Promise.resolve({
    intent: intentId, path: "self_managing", lang: "es-MX", plan: "pro", country: "MX", period: "annual",
  });

  render(await ContinueSignupPage({ searchParams }));

  expect(screen.getByText(/Este enlace no pudo recuperar tu plan preferido/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Consulta los precios" })).toHaveAttribute("href", "/pricing?path=self_managing&lang=es-MX");
});

it("offers generic pricing when the return link has ambiguous language and workspace choices", async () => {
  getContext.mockResolvedValue({ state: "none" });
  getIntent.mockResolvedValue(null);
  const searchParams = Promise.resolve({ intent: intentId, path: ["self_managing", "property_manager"], lang: ["es-MX", "en-US"] });

  render(await ContinueSignupPage({ searchParams }));

  expect(screen.getByRole("link", { name: "Review pricing" })).toHaveAttribute("href", "/pricing");
});

const professionalSignIn = { path: "property_manager", entry: "sign-in", lang: "es-MX" };

it("takes a verified unpriced operator without workspaces to Spanish setup", async () => {
  getContext.mockResolvedValue({ state: "none" });
  await expect(ContinueSignupPage({ searchParams: Promise.resolve(professionalSignIn) })).rejects.toThrow(
    "REDIRECT:/onboarding/organization?path=property_manager&lang=es-MX",
  );
  expect(getIntent).not.toHaveBeenCalled();
});

it.each(["active", "unselected", "revoked"])("preserves normal workspace choice for a returning %s operator", async (state) => {
  getContext.mockResolvedValue({ state });
  await expect(ContinueSignupPage({ searchParams: Promise.resolve(professionalSignIn) })).rejects.toThrow("REDIRECT:/app?lang=es-MX");
  expect(getIntent).not.toHaveBeenCalled();
});

it("does not take the unpriced route for a malformed priced continuation", async () => {
  getContext.mockResolvedValue({ state: "none" });
  render(await ContinueSignupPage({ searchParams: Promise.resolve({ ...professionalSignIn, intent: "unverified" }) }));
  expect(redirect).not.toHaveBeenCalled();
  expect(screen.getByText(/Este enlace no pudo recuperar tu plan preferido/)).toBeVisible();
});

it("shows workspace recovery if memberships cannot be verified", async () => {
  getContext.mockResolvedValue({ state: "error" });
  render(await ContinueSignupPage({ searchParams: Promise.resolve(professionalSignIn) }));
  expect(redirect).not.toHaveBeenCalled();
  expect(screen.getByRole("heading", { name: "No pudimos cargar tus espacios de trabajo" })).toBeVisible();
});
