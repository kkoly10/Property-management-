import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ConversationSummary } from "@/lib/data/messaging";
import OperatorMessagesPage from "./page";

const mock = vi.hoisted(() => ({ active: vi.fn(), page: vi.fn(), notifications: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: mock.active }));
vi.mock("@/lib/data/messaging", async (original) => ({
  ...await original<typeof import("@/lib/data/messaging")>(), getOperatorConversationPage: mock.page,
}));
vi.mock("@/components/messaging/conversation-notifications", async (original) => ({
  ...await original<typeof import("@/components/messaging/conversation-notifications")>(),
  ConversationNotifications: mock.notifications,
}));

const organizationId = "10000000-0000-4000-8000-000000000001";
const conversationId = "10000000-0000-4000-8000-000000000002";
const updatedAt = "2026-11-20T12:30:00.123456+00:00";
const item: ConversationSummary = {
  conversationId, updatedAt, conversationType: "operator_owner", status: "closed", subject: "Past correspondence",
  version: 3, audienceLabel: "Fixture owner", propertyId: null, propertyName: "Oak Court", tenancyId: null, ownerEntityId: null,
  latestMessage: null,
};
const summary = { all: 146, open: 113, history: 33 };
const load = (query: Record<string, string | string[] | undefined> = {}) => OperatorMessagesPage({ searchParams: Promise.resolve(query) });

beforeEach(() => {
  vi.resetAllMocks();
  mock.active.mockResolvedValue(organizationId);
});
afterEach(cleanup);

it("keeps the default All, indexed timestamp precision and canonical thread paths", async () => {
  mock.page.mockResolvedValue({ mode: "ready", summary, items: [item], nextCursor: { conversationId, updatedAt } });
  render(await load());
  expect(mock.page).toHaveBeenCalledWith(organizationId, "all", null);
  expect(screen.getByRole("link", { name: /^All$/ })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: /^Open$/ })).toHaveAttribute("href", "/app/messages?view=open");
  expect(screen.getByRole("link", { name: /^History$/ })).toHaveAttribute("href", "/app/messages?view=history");
  expect(screen.getByRole("link", { name: /^Message notifications$/ })).toHaveAttribute("href", "/app/messages?view=notifications");
  expect(screen.getByText("Showing 1 of 146 conversations", { exact: true })).toBeVisible();
  expect(screen.getByRole("link", { name: /Fixture owner/ })).toHaveAttribute("href", `/app/messages/${conversationId}`);
  const href = screen.getByRole("link", { name: "Next page" }).getAttribute("href")!;
  expect(Object.fromEntries(new URL(href, "https://example.invalid").searchParams)).toEqual({
    view: "all", after: `all.${conversationId}`, afterAt: updatedAt,
  });
});

it("keeps an exact History continuation and its independently scoped total", async () => {
  mock.page.mockResolvedValue({ mode: "ready", summary, items: [item], nextCursor: null });
  render(await load({ view: "history", after: `history.${conversationId}`, afterAt: updatedAt }));
  expect(mock.page).toHaveBeenCalledWith(organizationId, "history", { conversationId, updatedAt });
  expect(screen.getByText("Showing 1 of 33 conversations", { exact: true })).toBeVisible();
  expect(screen.getByRole("link", { name: /^First page$/ })).toHaveAttribute("href", "/app/messages?view=history");
  expect(screen.queryByRole("link", { name: "Next page" })).toBeNull();
});

it.each([
  { after: `open.${conversationId}`, afterAt: updatedAt },
  { after: `history.${conversationId}` },
  { afterAt: updatedAt },
  { after: `history.${conversationId}`, afterAt: "not-a-timestamp" },
])("recovers incomplete or wrong-view cursor without reading the inbox", async (cursor) => {
  render(await load({ view: "history", ...cursor }));
  expect(mock.page).not.toHaveBeenCalled();
  expect(screen.getByText("This page link is invalid or no longer available.", { exact: true })).toBeVisible();
  expect(screen.getByRole("link", { name: "Start at the first page" })).toHaveAttribute("href", "/app/messages?view=history");
  expect(screen.queryByText(/Showing/)).toBeNull();
});

it("keeps stale cursor rejection distinct from a verified empty terminal page", async () => {
  mock.page.mockResolvedValueOnce({ mode: "invalid_cursor" }).mockResolvedValueOnce({ mode: "ready", summary, items: [], nextCursor: null });
  const query = { view: "open", after: `open.${conversationId}`, afterAt: updatedAt };
  const mounted = render(await load(query));
  expect(screen.getByRole("link", { name: "Start at the first page" })).toHaveAttribute("href", "/app/messages?view=open");
  expect(screen.queryByText(/No conversations/)).toBeNull();
  mounted.rerender(await load(query));
  expect(screen.getByText("Showing 0 of 113 conversations", { exact: true })).toBeVisible();
  expect(screen.getByText("No more conversations on this page.", { exact: true })).toBeVisible();
});

it("lets the existing notifications tab handle its own cursor", async () => {
  const after = `notifications.${conversationId}`;
  mock.notifications.mockReturnValue(<p>Received notices</p>);
  render(await load({ view: "notifications", after }));
  expect(mock.notifications.mock.calls[0][0]).toEqual({ audience: "operator", organizationId, after });
  expect(mock.page).not.toHaveBeenCalled();
  expect(screen.getByText("Received notices")).toBeVisible();
});
