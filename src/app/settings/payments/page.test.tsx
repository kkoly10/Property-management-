import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PaymentConnectionItem } from "@/lib/data/payment-connections";
import PaymentSettingsPage from "./page";

const { getActive, getPaymentWorkspace, hasStripeConfig, getUser, redirect } = vi.hoisted(() => ({
  getActive: vi.fn(), getPaymentWorkspace: vi.fn(), hasStripeConfig: vi.fn(), getUser: vi.fn(),
  redirect: vi.fn((path: string) => { throw new Error(`REDIRECT:${path}`); }),
}));
vi.mock("next/navigation", () => ({ redirect, useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: getActive }));
vi.mock("@/lib/data/payment-connections", () => ({ getPaymentConnectionWorkspace: getPaymentWorkspace }));
vi.mock("@/lib/stripe/connect", () => ({ hasStripeConnectConfiguration: hasStripeConfig }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser } }) }));

const uuid = (value: number) => `b3000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const organizationId = uuid(1);
const operatingEntityId = uuid(2);
const other = uuid(3);
const actorId = uuid(4);
const target: PaymentConnectionItem = {
  organizationId, operatingEntityId, entityDisplayName: "Exact operating entity", countryCode: "CA",
  providerConnectionId: null, providerAccountReference: null, status: "not_connected", chargesEnabled: false,
  payoutsEnabled: false, capabilities: {}, requirements: { currentlyDue: [], eventuallyDue: [], pastDue: [], pendingVerification: [], disabledReason: null },
  updatedAt: null,
};
const sibling = { ...target, operatingEntityId: other, entityDisplayName: "Sibling operating entity", countryCode: "US" };
const exact = { workspace: organizationId, entity: operatingEntityId, lang: "es-MX" };
const destination = `/settings/payments?workspace=${organizationId}&entity=${operatingEntityId}&lang=es-MX`;
const open = (params: Record<string, string | string[]> = exact) => PaymentSettingsPage({ searchParams: Promise.resolve(params) });

beforeEach(() => {
  vi.resetAllMocks();
  redirect.mockImplementation((path: string) => { throw new Error(`REDIRECT:${path}`); });
  getActive.mockResolvedValue(organizationId);
  getPaymentWorkspace.mockResolvedValue({ mode: "ready", authenticatorLevel: "aal1", items: [sibling, target] });
  hasStripeConfig.mockReturnValue(false);
});
afterEach(cleanup);

it("renders only the exact entity's recorded status when Stripe is unconfigured, including a provider return", async () => {
  render(await open({ ...exact, stripe: "return" }));
  expect(getPaymentWorkspace).toHaveBeenCalledExactlyOnceWith(organizationId);
  expect(screen.getByRole("heading", { name: "Conexión de pagos" }).closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByText("Exact operating entity")).toBeVisible();
  expect(screen.getByText("Sin conectar")).toBeVisible();
  expect(screen.getByText("Stripe no está configurado en este entorno")).toBeVisible();
  expect(screen.queryByText("Sibling operating entity")).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Verifica con MFA" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /conecta stripe|actualiza el estado de stripe/i })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Vuelve al centro de operaciones" })).toHaveAttribute("href", "/app?lang=es-MX");
});

it.each([
  { params: { ...exact, entity: uuid(5) }, performRead: true },
  { params: { ...exact, entity: [operatingEntityId, other] }, performRead: false },
  { params: { workspace: organizationId, lang: "es-MX" }, performRead: false },
])("never substitutes a sibling when an exact entity is absent or the scope is ambiguous", async ({ params, performRead }) => {
  render(await open(params));
  expect(screen.getByText("Esta conexión de pagos no está disponible")).toBeVisible();
  expect(screen.queryByText("Sibling operating entity")).not.toBeInTheDocument();
  expect(screen.queryByText("Stripe Connect")).not.toBeInTheDocument();
  expect(getPaymentWorkspace).toHaveBeenCalledTimes(performRead ? 1 : 0);
  expect(hasStripeConfig).not.toHaveBeenCalled();
});

it("returns a stale workspace link to the selected language before reading settings", async () => {
  getActive.mockResolvedValueOnce(uuid(6));
  await expect(open()).rejects.toThrow("REDIRECT:/app?lang=es-MX");
  expect(getPaymentWorkspace).not.toHaveBeenCalled();
});

it("keeps the exact scope on the localized retry when the workspace read fails", async () => {
  getPaymentWorkspace.mockResolvedValueOnce({ mode: "error", authenticatorLevel: "aal1", items: [] });
  render(await open());
  expect(screen.getByText("No pudimos consultar la configuración de pagos")).toBeVisible();
  expect(screen.getByRole("link", { name: "Vuelve a cargar la configuración de pagos" })).toHaveAttribute("href", destination);
});

it("preserves the verified entity, language and callback state through MFA", async () => {
  hasStripeConfig.mockReturnValueOnce(true);
  getUser.mockResolvedValueOnce({ data: { user: { id: actorId } }, error: null });
  render(await open({ ...exact, stripe: "refresh" }));
  const mfa = new URL(screen.getByRole<HTMLAnchorElement>("link", { name: "Verifica con MFA" }).href);
  expect(mfa.pathname).toBe("/settings/security/mfa");
  expect(mfa.searchParams.get("returnTo")).toBe(`${destination}&stripe=refresh`);
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
});

it("offers a scoped retry when it cannot verify the actor for an available provider", async () => {
  hasStripeConfig.mockReturnValueOnce(true);
  getUser.mockResolvedValueOnce({ data: { user: null }, error: new Error("unavailable") });
  render(await open());
  expect(screen.getByRole("link", { name: "Vuelve a cargar la configuración de pagos" })).toHaveAttribute("href", destination);
  expect(screen.queryByRole("link", { name: "Verifica con MFA" })).not.toBeInTheDocument();
});

it("preserves the ordinary settings list and English default with no specified scope", async () => {
  render(await open({}));
  expect(screen.getByRole("heading", { name: "Payment connection" })).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Operating entity" })).toHaveValue(other);
  expect(screen.getByRole("link", { name: "Verify with MFA" })).toHaveAttribute("href", "/settings/security/mfa?returnTo=%2Fsettings%2Fpayments");
  expect(hasStripeConfig).not.toHaveBeenCalled();
});
