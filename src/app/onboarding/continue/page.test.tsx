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

it("preserves Spanish separately from the actor's verified preference and geographic price book", async () => {
  getContext.mockResolvedValue({ state: "active" });
  render(await ContinueSignupPage({ searchParams: Promise.resolve({ intent: intentId, path: "self_managing", lang: "es-MX" }) }));
  expect(screen.getByRole("heading", { name: "Continúa la configuración de tu espacio de trabajo" }).closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByText(/Plan preferido Pro · Canadá · anual/)).toBeVisible();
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
  expect(screen.getByRole("link", { name: "Review pricing" })).toHaveAttribute("href", "/pricing");
});
