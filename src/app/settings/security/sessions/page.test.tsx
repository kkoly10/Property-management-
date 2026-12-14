import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import MfaSettingsPage from "../mfa/page";
import AccountSessionsPage from "./page";

const auth = vi.hoisted(() => ({ session: vi.fn(), redirect: vi.fn() }));
vi.mock("@/lib/auth/session-revocation", () => ({ getSessionSettings: auth.session }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({}) }));
vi.mock("next/navigation", () => ({ redirect: auth.redirect }));
vi.mock("../mfa/mfa-setup", () => ({ MfaSetup: ({ requireChallenge, locale }: {
  requireChallenge: boolean; locale: string;
}) => <output data-challenge={requireChallenge}>{locale}</output> }));

const sessionPath = "/settings/security/sessions";
const ownerPath = "/owner/preferences?lang=es-MX";
const spanishSessionPath = `${sessionPath}?${new URLSearchParams({ returnTo: ownerPath, lang: "es-MX" })}`;

beforeEach(() => {
  auth.redirect.mockReset().mockImplementation(() => { throw new Error("redirected"); });
  auth.session.mockReset().mockResolvedValue({ state: "ready", verifiedRecently: false });
});
afterEach(cleanup);

it("keeps Spanish and the exact originating portal in the session and MFA steps", async () => {
  render(await AccountSessionsPage({ searchParams: Promise.resolve({ returnTo: ownerPath }) }));

  expect(screen.getByRole("main")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByRole("heading", { name: "Sesiones de la cuenta" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Volver" })).toHaveAttribute("href", ownerPath);
  expect(screen.getByRole("link", { name: "Verifica tu identidad con tu autenticador" })).toHaveAttribute(
    "href", `/settings/security/mfa?${new URLSearchParams({ returnTo: spanishSessionPath })}`,
  );
  expect(screen.queryByRole("button", { name: "Cerrar las otras sesiones" })).not.toBeInTheDocument();

  cleanup();
  render(await MfaSettingsPage({ searchParams: Promise.resolve({ returnTo: spanishSessionPath }) }));
  expect(screen.getByRole("main")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByRole("status")).toHaveAttribute("data-challenge", "true");
  expect(screen.getByText("Verificación de seguridad")).toBeVisible();
  expect(screen.getByRole("link", { name: "Volver" })).toHaveAttribute("href", spanishSessionPath);
});

it("sends a signed-out resident through localized sign-in with the exact session settings return", async () => {
  const returnTo = "/more/preferences?lang=es-MX";
  const next = `${sessionPath}?${new URLSearchParams({ returnTo, lang: "es-MX" })}`;
  auth.session.mockResolvedValue({ state: "signed_out" });

  await expect(AccountSessionsPage({ searchParams: Promise.resolve({ returnTo }) })).rejects.toThrow("redirected");
  expect(auth.redirect).toHaveBeenCalledExactlyOnceWith(`/login?${new URLSearchParams({ next, lang: "es-MX" })}`);
});

it("uses a local fallback for an external return and retains the existing English payment defaults", async () => {
  render(await AccountSessionsPage({ searchParams: Promise.resolve({ returnTo: "https://example.invalid/", lang: ["es-MX", "es-MX"] }) }));
  expect(screen.getByRole("main")).toHaveAttribute("lang", "en-US");
  expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute("href", "/");

  cleanup();
  render(await MfaSettingsPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByRole("main")).toHaveAttribute("lang", "en-US");
  expect(screen.getByRole("status")).toHaveAttribute("data-challenge", "false");
  expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute("href", "/settings/payments");
});
