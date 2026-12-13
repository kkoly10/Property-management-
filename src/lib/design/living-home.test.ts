import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { residentHomeCopy } from "@/app/home/resident-home-copy";
import { LivingShell } from "@/components/living/living-shell";

const home = readFileSync(resolve(__dirname, "../../app/home/page.tsx"), "utf8");
const shell = readFileSync(resolve(__dirname, "../../components/living/living-shell.tsx"), "utf8");

vi.mock("next/navigation", () => ({ usePathname: () => "/home/receipts" }));
afterEach(cleanup);

describe("Crecy Living home design contract", () => {
  it("is place-led and task-led rather than a generic resident card dashboard", () => {
    expect(home).toContain("<LivingCommunityIdentity");
    expect(home).toContain("{copy.balance}");
    expect(home).toContain("{copy.communityUpdates}");
    expect(residentHomeCopy["en-US"]).toMatchObject({
      balance: "Current balance",
      communityUpdates: "Community updates",
    });
    expect(home).not.toMatch(/from ["']@\/components\/ui\/card["']/);
    expect(home).not.toContain("#312e81");
  });

  it("keeps the resident mobile hierarchy with a central new-request action", () => {
    render(createElement(LivingShell, { children: null }));
    const mobile = within(screen.getByRole("navigation", { name: "Resident" }));
    expect(mobile.getAllByRole("link").map((item) => item.getAttribute("href")))
      .toEqual(["/home", "/payments/new", "/maintenance/new", "/messages", "/more/preferences"]);
    expect(mobile.getByRole("link", { name: "New maintenance request" })).toHaveAttribute("href", "/maintenance/new");
  });

  it("carries Spanish from receipt history through mobile and desktop navigation", () => {
    render(createElement(LivingShell, { locale: "es-MX", children: null }));
    const mobile = within(screen.getByRole("navigation", { name: "Portal de residentes" }));
    const desktop = within(screen.getByRole("navigation", { name: "Crecy Living" }));
    for (const navigation of [mobile, desktop]) {
      expect(navigation.getByRole("link", { name: "Pagos" })).toHaveAttribute("aria-current", "page");
      expect(navigation.getByRole("link", { name: "Inicio" })).toHaveAttribute("href", "/home?lang=es-MX");
      expect(navigation.getByRole("link", { name: "Mensajes" })).toHaveAttribute("href", "/messages?lang=es-MX");
    }
    expect(screen.getByRole("link", { name: "Documentos" })).toHaveAttribute("href", "/documents?lang=es-MX");
  });

  it("forces the Living product theme in previews and uses the Living wordmark", () => {
    expect(shell).toContain('surface="living"');
    expect(shell).toContain('<Wordmark product="Living"');
  });
});
