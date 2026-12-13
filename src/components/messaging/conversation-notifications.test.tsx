import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConversationNotifications, MessageNotificationsLink } from "./conversation-notifications";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), config: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: mocks.config }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));

const organizationId = "a3000000-0000-4000-8000-000000000001";
const conversationId = "a3000000-0000-4000-8000-000000000002";
const messageId = "a3000000-0000-4000-8000-000000000003";
const afterId = "a3000000-0000-4000-8000-000000000004";
const row = {
  id: afterId, conversationId, messageId, createdAt: "2026-12-09T10:00:01+00:00",
  subject: "Property service correspondence", propertyName: "Maple Court",
};
const data = { items: [row], total: 33, nextId: afterId, invalidCursor: false };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.config.mockReturnValue(true);
  mocks.rpc.mockResolvedValue({ data, error: null });
});
afterEach(cleanup);

it.each([
  ["operator", organizationId, "/app/messages"],
  ["resident", null, "/messages"],
  ["owner", null, "/owner/messages"],
] as const)("opens %s notifications through the existing Messages page and exact anchor", async (audience, workspace, path) => {
  render(<MessageNotificationsLink audience={audience} />);
  expect(screen.getByRole("link", { name: "Message notifications" })).toHaveAttribute("href", `${path}?view=notifications`);

  render(await ConversationNotifications({ audience, organizationId: workspace }));
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("get_conversation_notification_page", {
    p_audience: audience, p_organization_id: workspace, p_after_id: null, p_limit: 25,
  });
  expect(screen.getByText("33 notifications")).toBeVisible();
  expect(screen.getByRole("link", { name: row.subject })).toHaveAttribute("href", `${path}/${conversationId}#message-${messageId}`);
  expect(screen.getByRole("link", { name: "Next page" }))
    .toHaveAttribute("href", `${path}?view=notifications&after=notifications.${afterId}`);
});

it("resolves a later page only via the exact scoped cursor", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: { ...data, nextId: null }, error: null });
  render(await ConversationNotifications({ audience: "operator", organizationId, after: `notifications.${afterId}` }));
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("get_conversation_notification_page", {
    p_audience: "operator", p_organization_id: organizationId, p_after_id: afterId, p_limit: 25,
  });
  expect(screen.getByRole("link", { name: "First page" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Next page" })).not.toBeInTheDocument();
});

it("retains Spanish across the resident notification entry, exact thread anchor, and cursor pages", async () => {
  render(<MessageNotificationsLink audience="resident" locale="es-MX" />);
  expect(screen.getByRole("link", { name: "Notificaciones de mensajes" }))
    .toHaveAttribute("href", "/messages?view=notifications&lang=es-MX");

  render(await ConversationNotifications({ audience: "resident", locale: "es-MX", after: `notifications.${afterId}` }));
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("get_conversation_notification_page", {
    p_audience: "resident", p_organization_id: null, p_after_id: afterId, p_limit: 25,
  });
  expect(screen.getByText("33 notificaciones")).toBeVisible();
  expect(screen.getByRole("link", { name: row.subject }))
    .toHaveAttribute("href", `/messages/${conversationId}?lang=es-MX#message-${messageId}`);
  expect(screen.getByRole("link", { name: "Volver a conversaciones" })).toHaveAttribute("href", "/messages?lang=es-MX");
  expect(screen.getByRole("link", { name: "Primera página" }))
    .toHaveAttribute("href", "/messages?view=notifications&lang=es-MX");
  expect(screen.getByRole("link", { name: "Página siguiente" }))
    .toHaveAttribute("href", `/messages?view=notifications&lang=es-MX&after=notifications.${afterId}`);
});

it("keeps Spanish on an invalid resident cursor restart without exposing notification counts", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: { items: [], total: null, nextId: null, invalidCursor: true }, error: null });
  render(await ConversationNotifications({ audience: "resident", locale: "es-MX", after: `notifications.${afterId}` }));
  expect(screen.getByText(/Esta página de notificaciones no está disponible/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Volver a la primera página" }))
    .toHaveAttribute("href", "/messages?view=notifications&lang=es-MX");
  expect(screen.queryByText(/\d notificaciones/)).not.toBeInTheDocument();
});

it("offers a restart after a stale or out-of-scope cursor without disclosing counts", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: { items: [], total: null, nextId: null, invalidCursor: true }, error: null });
  render(await ConversationNotifications({ audience: "owner", after: `notifications.${afterId}` }));
  expect(screen.getByText(/This notification page is unavailable/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Return to the first page" })).toHaveAttribute("href", "/owner/messages?view=notifications");
  expect(screen.queryByText(/\d notifications/)).not.toBeInTheDocument();
});

it("does not query for malformed links, previews or an unselected operator workspace", async () => {
  await ConversationNotifications({ audience: "owner", after: `wrong.${afterId}` });
  await ConversationNotifications({ audience: "operator" });
  mocks.config.mockReturnValueOnce(false);
  await ConversationNotifications({ audience: "resident" });
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it("does not fall back to a count or a fabricated inbox during schema rollout", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202" } });
  render(await ConversationNotifications({ audience: "resident" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Message notifications could not be loaded.");
  expect(screen.queryByText(/\d notifications/)).not.toBeInTheDocument();
  expect(screen.queryByRole("list")).not.toBeInTheDocument();
});
