import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import RelationshipInvitationPage from "./page";

const { configure, createClient, getUser, refresh } = vi.hoisted(() => ({
  configure: vi.fn(), createClient: vi.fn(), getUser: vi.fn(), refresh: vi.fn(),
}));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: configure }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const token = "synthetic-resident-invitation-token_hash-0123456789";

beforeEach(() => {
  configure.mockReset().mockReturnValue({});
  getUser.mockReset().mockResolvedValue({ data: { user: null } });
  createClient.mockReset().mockResolvedValue({ auth: { getUser } });
  refresh.mockClear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function open(params: Awaited<Parameters<typeof RelationshipInvitationPage>[0]["searchParams"]>) {
  render(await RelationshipInvitationPage({ searchParams: Promise.resolve(params) }));
}

it("opens a Spanish sign-in handoff with the same token and same-origin acceptance path", async () => {
  await open({ token, lang: "es-MX" });

  expect(screen.getByRole("main")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByText("Activa tu portal")).toBeVisible();
  const href = screen.getByRole("link", { name: "Iniciar sesión para continuar" }).getAttribute("href");
  const login = new URL(href!, "https://crecyliving.com");
  expect(login.pathname).toBe("/login");
  expect(login.searchParams.get("lang")).toBe("es-MX");
  expect(login.searchParams.get("next")).toBe(`/invitations/accept?token=${token}&lang=es-MX`);
  expect(screen.queryByRole("button", { name: "Aceptar invitación" })).not.toBeInTheDocument();
});

it.each([
  { lang: "en-US", text: /Your sign-in link has expired or was already used/, signIn: "Sign in to continue" },
  { lang: "es-MX", text: /Tu enlace de inicio de sesión venció o ya se usó/, signIn: "Iniciar sesión para continuar" },
])("explains an expired emailed sign-in and keeps the invitation in $lang", async ({ lang, text, signIn }) => {
  await open({ token, lang, link_expired: "1" });

  expect(screen.getByRole("alert")).toHaveTextContent(text);
  const login = new URL(screen.getByRole("link", { name: signIn }).getAttribute("href")!, "https://crecyliving.com");
  expect(login.searchParams.get("next")).toContain(`/invitations/accept?token=${token}`);
});

it.each([{ lang: undefined }, { lang: "es" }, { lang: ["es-MX", "en-US"] }])("retains the English path for presentation language $lang", async ({ lang }) => {
  await open({ token, lang });

  expect(screen.getByRole("main")).toHaveAttribute("lang", "en-US");
  const next = encodeURIComponent(`/invitations/accept?token=${token}`);
  expect(screen.getByRole("link", { name: "Sign in to continue" })).toHaveAttribute("href", `/login?next=${next}`);
});

it("localizes unconfigured and incomplete invitation states without enabling acceptance", async () => {
  configure.mockReturnValueOnce(null);
  await open({ token, lang: "es-MX" });
  expect(screen.getByText("No se puede activar el portal en este momento")).toBeVisible();
  expect(createClient).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Aceptar invitación" })).not.toBeInTheDocument();
  cleanup();

  await open({ lang: "es-MX" });
  expect(screen.getByRole("alert")).toHaveTextContent("El enlace de invitación está incompleto.");
  expect(screen.queryByRole("button", { name: "Aceptar invitación" })).not.toBeInTheDocument();
});

it("localizes a recipient mismatch and carries Spanish to the resident home after acceptance", async () => {
  getUser.mockResolvedValue({ data: { user: { id: "synthetic-resident" } } });
  const accept = vi.fn().mockResolvedValueOnce(Response.json({ code: "INVITATION_RECIPIENT_MISMATCH", error: "Use the invited email." }, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ redirectSurface: "crecy_living" }));
  vi.stubGlobal("fetch", accept);
  await open({ token, lang: "es-MX" });
  const button = screen.getByRole("button", { name: "Aceptar invitación" });
  fireEvent.click(button);

  expect(await screen.findByRole("alert")).toHaveTextContent("Inicia sesión con el correo electrónico que recibió esta invitación.");
  expect(screen.queryByRole("link", { name: "Ir al inicio de tu portal" })).not.toBeInTheDocument();
  fireEvent.click(button);

  expect(await screen.findByText("Tu portal de residente ya está activo.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Ir al inicio de tu portal" })).toHaveAttribute("href", "/home?lang=es-MX");
  expect(accept).toHaveBeenCalledTimes(2);
  expect(accept).toHaveBeenNthCalledWith(1, "/api/v1/invitations/accept", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
  });
  expect(accept.mock.calls[1]).toEqual(accept.mock.calls[0]);
  expect(refresh).toHaveBeenCalledOnce();
});

it.each([
  { lang: undefined, surface: "crecy_living", acceptLabel: "Accept invitation", link: "Open your home", href: "/home" },
  { lang: undefined, surface: "crecy_owner", acceptLabel: "Accept invitation", link: "Open your owner portal", href: "/owner" },
  { lang: "es-MX", surface: "crecy_owner", acceptLabel: "Aceptar invitación", link: "Abrir tu portal de propietario", href: "/owner?lang=es-MX" },
])("opens the correct $surface success destination for $lang", async ({ lang, surface, acceptLabel, link, href }) => {
  getUser.mockResolvedValue({ data: { user: { id: "synthetic-recipient" } } });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ redirectSurface: surface })));
  await open({ token, lang });
  fireEvent.click(screen.getByRole("button", { name: acceptLabel }));

  expect(await screen.findByRole("link", { name: link })).toHaveAttribute("href", href);
});
