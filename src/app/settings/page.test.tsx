import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const services = vi.hoisted(() => ({ context: vi.fn(), redirect: vi.fn((path: string) => { throw new Error(`redirect:${path}`); }) }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: services.context }));
vi.mock("next/navigation", () => ({ redirect: services.redirect }));

import SettingsPage from "./page";

const organizationId = "10000000-0000-4000-8000-000000000001";
const active = (roleCode: string) => ({ state: "active", organizations: [], active: { organizationId, displayName: "Maple Homes", slug: "maple", roleCode } });

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it("lists every setting for an owner, and returns the account pages here", async () => {
  services.context.mockResolvedValue(active("org_owner"));
  render(await SettingsPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByRole("heading", { name: "Settings" })).toBeVisible();
  for (const [name, href] of [
    [/Rent payments/, "/settings/payments"], [/Subscription/, "/settings/billing"], [/Team access/, "/settings/team"],
    [/Notifications/, "/settings/notifications?returnTo=%2Fsettings"], [/Two-step verification/, "/settings/security/mfa?returnTo=%2Fsettings"],
    [/Signed-in devices/, "/settings/security/sessions?returnTo=%2Fsettings"], [/Privacy requests/, "/settings/privacy?returnTo=%2Fsettings"],
    [/Close workspace/, "/settings/organization-closure"],
  ] as const) expect(screen.getByRole("link", { name })).toHaveAttribute("href", href);
});

it("hides the subscription and closure from staff who cannot manage them", async () => {
  services.context.mockResolvedValue(active("property_manager"));
  render(await SettingsPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByRole("link", { name: /Team access/ })).toBeVisible();
  expect(screen.queryByRole("link", { name: /Subscription/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /Close workspace/ })).not.toBeInTheDocument();
});

it("speaks Spanish and keeps the language on every link", async () => {
  services.context.mockResolvedValue(active("org_admin"));
  render(await SettingsPage({ searchParams: Promise.resolve({ lang: "es-MX" }) }));
  expect(screen.getByRole("main")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByRole("heading", { name: "Configuración" })).toBeVisible();
  expect(screen.getByRole("link", { name: /Verificación en dos pasos/ }))
    .toHaveAttribute("href", "/settings/security/mfa?returnTo=%2Fsettings%3Flang%3Des-MX&lang=es-MX");
  expect(screen.getByRole("link", { name: "Volver a tu espacio de trabajo" })).toHaveAttribute("href", "/app?lang=es-MX");
});

it("sends a person with no workspace to onboarding", async () => {
  services.context.mockResolvedValue({ state: "none", organizations: [], active: null });
  await expect(SettingsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect:/onboarding/organization");
});
