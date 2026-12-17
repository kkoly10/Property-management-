import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RecipientAnnouncementExact, RecipientAnnouncementRegister } from "./recipient-announcement-register";

const { history, exact } = vi.hoisted(() => ({ history: vi.fn(), exact: vi.fn() }));
vi.mock("@/lib/data/announcements", () => ({
  getRecipientAnnouncementHistory: history,
  getRecipientAnnouncementDetail: exact,
}));
vi.mock("@/components/living/living-shell", () => ({
  LivingShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/components/owner/owner-shell", () => ({
  OwnerShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));

const deliveryId = "70000000-0000-4000-8000-000000000001";
const item = { deliveryId, title: "Original fixture title", locale: "en-US", propertyName: "Fixture property", publishedAt: null };

beforeEach(() => {
  history.mockReset().mockResolvedValue({ mode: "ready", items: [item], total: 53, nextId: deliveryId, invalidCursor: false });
  exact.mockReset().mockResolvedValue({ mode: "ready", item: { ...item, bodyText: "Original fixture body" } });
});
afterEach(cleanup);

it.each([["resident", "resident_person", "/home"], ["owner", "owner_entity", "/owner"]] as const)(
  "renders the %s history with exact localized links and continued scoped paging",
  async (surface, relationship, homePath) => {
    render(await RecipientAnnouncementRegister({ surface, query: { lang: "es-MX" } }));
    expect(history).toHaveBeenCalledExactlyOnceWith(relationship, null);
    expect(screen.getByRole("heading", { name: "Avisos" })).toBeVisible();
    expect(screen.getByText("53 avisos")).toBeVisible();
    expect(screen.getByRole("link", { name: item.title })).toHaveAttribute(
      "href", `${homePath}/announcements/${deliveryId}?lang=es-MX`,
    );
    expect(screen.getByRole("link", { name: "Página siguiente" })).toHaveAttribute(
      "href", `${homePath}/announcements?view=all&lang=es-MX&after=all.${deliveryId}`,
    );
  },
);

it("restarts history in the same portal when the visible scope no longer contains its anchor", async () => {
  history.mockResolvedValue({ mode: "ready", items: [], total: 53, nextId: null, invalidCursor: true });
  render(await RecipientAnnouncementRegister({ surface: "owner", query: { after: `all.${deliveryId}`, lang: "es-MX" } }));
  expect(history).toHaveBeenCalledExactlyOnceWith("owner_entity", deliveryId);
  expect(screen.getByRole("link", { name: "Volver a la primera página" })).toHaveAttribute("href", "/owner/announcements?lang=es-MX");
});

it("opens the exact resident delivery with Spanish controls and preserves the original notice language", async () => {
  render(await RecipientAnnouncementExact({ surface: "resident", deliveryId, lang: "es-MX" }));
  expect(exact).toHaveBeenCalledExactlyOnceWith("resident_person", deliveryId);
  expect(screen.getByRole("heading", { name: item.title })).toBeVisible();
  expect(screen.getByText("Original fixture body")).toHaveAttribute("lang", "en-US");
  expect(screen.getByRole("link", { name: "Volver a los avisos" })).toHaveAttribute("href", "/home/announcements?lang=es-MX");
});
