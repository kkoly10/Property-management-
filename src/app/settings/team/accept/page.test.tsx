import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import StaffInvitationPage from "./page";

const { configure, createClient, getUser, refresh } = vi.hoisted(() => ({
  configure: vi.fn(), createClient: vi.fn(), getUser: vi.fn(), refresh: vi.fn(),
}));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: configure }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const token = "synthetic-staff-invitation-token_hash-0123456789";

beforeEach(() => {
  configure.mockReset().mockReturnValue({});
  getUser.mockReset().mockResolvedValue({ data: { user: null } });
  createClient.mockReset().mockResolvedValue({ auth: { getUser } });
  refresh.mockClear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function open(params: Awaited<Parameters<typeof StaffInvitationPage>[0]["searchParams"]>) {
  render(await StaffInvitationPage({ searchParams: Promise.resolve(params) }));
}

it("keeps the staff invitation token and Mexican Spanish in the safe sign-in return path", async () => {
  await open({ token, lang: "es-MX" });
  expect(screen.getByRole("main")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByText("Únete al equipo de administración")).toBeVisible();
  const href = screen.getByRole("link", { name: "Iniciar sesión para continuar" }).getAttribute("href");
  const login = new URL(href!, "https://app.crecyos.com");
  expect(login.origin).toBe("https://app.crecyos.com");
  expect(login.pathname).toBe("/login");
  expect(Object.fromEntries(login.searchParams)).toEqual({ next: `/settings/team/accept?token=${token}&lang=es-MX`, lang: "es-MX" });
  expect(screen.queryByRole("button", { name: "Aceptar invitación al equipo" })).not.toBeInTheDocument();
});

it.each([{ lang: undefined }, { lang: "fr-CA" }, { lang: ["es-MX", "en-US"] }])("preserves the English staff path for $lang", async ({ lang }) => {
  await open({ token, lang });
  expect(screen.getByRole("main")).toHaveAttribute("lang", "en-US");
  expect(screen.getByRole("link", { name: "Sign in to continue" })).toHaveAttribute("href", `/login?next=${encodeURIComponent(`/settings/team/accept?token=${token}`)}`);
});

it("localizes unavailable and incomplete invitations without an acceptance control", async () => {
  configure.mockReturnValueOnce(null);
  await open({ token, lang: "es-MX" });
  expect(screen.getByText("No se puede abrir la invitación al equipo")).toBeVisible();
  expect(createClient).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Aceptar invitación al equipo" })).not.toBeInTheDocument();
  cleanup();

  await open({ lang: "es-MX" });
  expect(screen.getByRole("alert")).toHaveTextContent("El enlace de invitación está incompleto.");
  expect(screen.queryByRole("button", { name: "Aceptar invitación al equipo" })).not.toBeInTheDocument();
});

it("translates denied acceptance and only opens the original workspace route after a successful exact POST", async () => {
  getUser.mockResolvedValue({ data: { user: { id: "synthetic-staff" } } });
  const accept = vi.fn().mockResolvedValueOnce(Response.json({ code: "INVITATION_RECIPIENT_MISMATCH", error: "Use the invited email." }, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ membershipId: "exact-synthetic-membership", status: "active" }));
  vi.stubGlobal("fetch", accept);
  await open({ token, lang: "es-MX" });

  const submit = screen.getByRole("button", { name: "Aceptar invitación al equipo" });
  expect(screen.getByText(/el requisito de autenticación de dos factores/)).toBeVisible();
  fireEvent.click(submit);
  expect(await screen.findByRole("alert")).toHaveTextContent("Inicia sesión con el correo electrónico que recibió esta invitación.");
  expect(screen.queryByRole("link", { name: "Abrir el centro de operaciones" })).not.toBeInTheDocument();
  fireEvent.click(submit);

  expect(await screen.findByText("Tu acceso al equipo está activo.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Abrir el centro de operaciones" })).toHaveAttribute("href", "/app?lang=es-MX");
  expect(accept).toHaveBeenCalledTimes(2);
  expect(accept).toHaveBeenNthCalledWith(1, "/api/v1/staff/invitations/accept", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
  });
  expect(accept.mock.calls[1]).toEqual(accept.mock.calls[0]);
  expect(refresh).toHaveBeenCalledOnce();
});
