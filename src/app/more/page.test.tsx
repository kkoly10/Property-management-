import type { ReactNode } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ResidentMorePage from "./page";

vi.mock("@/components/living/living-shell", () => ({
  LivingShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/components/auth/sign-out-button", () => ({ SignOutButton: () => <button type="submit">Sign out</button> }));
afterEach(cleanup);

it.each([
  { lang: undefined, names: ["Documents", "Receipts", "Condition inspections", "Preferences"], suffix: "" },
  { lang: "es-MX", names: ["Documentos", "Recibos", "Inspecciones del estado de la vivienda", "Preferencias"], suffix: "?lang=es-MX" },
])("lists the resident pages that have no tab of their own ($lang)", async ({ lang, names, suffix }) => {
  render(await ResidentMorePage({ searchParams: Promise.resolve({ lang }) }));

  const links = within(screen.getByRole("navigation")).getAllByRole("link");
  expect(links.map((link) => link.querySelector("span > span")?.textContent)).toEqual(names);
  expect(links.map((link) => link.getAttribute("href")))
    .toEqual(["/documents", "/home/receipts", "/home/inspections", "/more/preferences"].map((path) => `${path}${suffix}`));
});
