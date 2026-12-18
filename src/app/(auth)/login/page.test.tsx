import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestSignInLinkAction } from "@/app/(auth)/login/actions";
import LoginPage from "./page";

const requestHost = vi.hoisted(() => ({ value: "app.crecyos.com" }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: requestHost.value }) }));
vi.mock("@/app/(auth)/login/actions", () => ({ loginAction: vi.fn(), requestSignInLinkAction: vi.fn() }));
vi.mock("@/lib/data/living-community", () => ({ getPublicLivingCommunityPresentation: vi.fn() }));

beforeEach(() => { requestHost.value = "app.crecyos.com"; });
afterEach(cleanup);

describe("unpriced signup confirmation recovery", () => {
  it.each(["/onboarding/landlord", "/onboarding/organization"])("opens the Spanish fresh-link form for %s", async (next) => {
    const { container } = render(await LoginPage({ searchParams: Promise.resolve({ next, auth_error: "1", signup_retry: "1", lang: "es-MX" }) }));

    expect(screen.getByRole("button", { name: "Enviarme un enlace de acceso" })).toBeVisible();
    expect(screen.getByText("Usa el correo electrónico que ingresaste al registrarte.")).toBeVisible();
    expect(container.querySelector('input[name="next"]')).toHaveValue(next);
    const english = screen.getByRole("link", { name: "English" });
    // English is explicit, so the remembered Spanish choice (crecy_lang) is forgotten rather than restored.
    expect(english).toHaveAttribute("href", `/login?${new URLSearchParams({ next, auth_error: "1", signup_retry: "1", lang: "en-US" })}`);
    expect(requestSignInLinkAction).not.toHaveBeenCalled();
  });

  it.each([
    { host: "app.crecyos.com", next: "/onboarding/landlord", retry: undefined },
    { host: "owner.crecyos.com", next: "/onboarding/landlord", retry: "1" },
    { host: "app.crecyos.com", next: "/onboarding/entity", retry: "1" },
    { host: "app.crecyos.com", next: ["/onboarding/landlord", "/onboarding/organization"], retry: "1" },
    { host: "app.crecyos.com", next: "/onboarding/landlord", retry: ["1", "1"] },
  ])("keeps ordinary sign-in for $host/$next with retry $retry", async ({ host, next, retry }) => {
    requestHost.value = host;
    render(await LoginPage({ searchParams: Promise.resolve({ next, auth_error: "1", signup_retry: retry, lang: "es-MX" }) }));

    expect(screen.getByLabelText("Contraseña", { exact: true })).toBeVisible();
    expect(screen.queryByText("Usa el correo electrónico que ingresaste al registrarte.")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "English" })).not.toHaveAttribute("href", /signup_retry=/);
  });
});
