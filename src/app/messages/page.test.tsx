import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { ConversationSummary } from "@/lib/data/messaging";
import ResidentMessagesPage from "./page";
import ResidentConversationPage from "./[conversationId]/page";

const { workspace, detail, communities } = vi.hoisted(() => ({ workspace: vi.fn(), detail: vi.fn(), communities: vi.fn() }));
vi.mock("@/lib/data/living-community", () => ({ getResidentLivingCommunityPresentations: communities }));
vi.mock("@/lib/data/messaging", () => ({
  getConversationWorkspace: workspace,
  getConversationDetail: detail,
}));
vi.mock("@/components/living/living-shell", () => ({
  LivingShell: ({ children, locale }: { children: ReactNode; locale?: AuthEntryLocale }) => <main lang={locale}>{children}</main>,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const conversationId = "a3000000-0000-4000-8000-000000000002";
const bodyText = "We will return tomorrow.";
const latestMessage = {
  messageId: "a3000000-0000-4000-8000-000000000003",
  senderType: "member",
  bodyText,
  sentAt: "2026-12-09T10:00:00Z",
  isMine: false,
} as const;
const item: ConversationSummary = {
  conversationId, conversationType: "operator_resident", subject: "Repair follow-up", status: "closed",
  version: 1, propertyId: null, propertyName: "Maple Court", tenancyId: null, ownerEntityId: null,
  audienceLabel: "Property team", latestMessage, updatedAt: latestMessage.sentAt,
};

beforeEach(() => {
  vi.resetAllMocks();
  workspace.mockResolvedValue({ mode: "ready", items: [item] });
  communities.mockResolvedValue({ mode: "ready", items: [] });
  detail.mockResolvedValue({
    mode: "ready", item: { ...item, messages: [{ ...latestMessage, senderLabel: "Property management", status: "sent" }] },
  });
});
afterEach(cleanup);

async function openInbox(lang?: string | string[]) {
  render(await ResidentMessagesPage({ searchParams: Promise.resolve({ lang }) }));
}

async function openThread(lang?: string | string[]) {
  render(await ResidentConversationPage({
    params: Promise.resolve({ conversationId }),
    searchParams: Promise.resolve({ lang }),
  }));
}

it("keeps Spanish in the Living shell and exact inbox link while preserving the relationship record", async () => {
  await openInbox("es-MX");

  expect(screen.getByRole("main")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByRole("heading", { name: "Mensajes" })).toBeVisible();
  const row = screen.getByRole("link", { name: /Property team/ });
  expect(row).toHaveAttribute("href", `/messages/${conversationId}?lang=es-MX`);
  expect(row).toHaveTextContent("Cerrada");
  expect(row).toHaveTextContent(bodyText);
  expect(row).toHaveTextContent("Maple Court");
  expect(workspace).toHaveBeenCalledExactlyOnceWith();
});

it("turns an empty inbox into a way to reach the property team", async () => {
  workspace.mockResolvedValue({ mode: "ready", items: [] });
  communities.mockResolvedValue({ mode: "ready", items: [{ tenancyId: "t-1", subdomain: "maple", displayName: "Maple Court",
    publicAddressText: null, headline: null, leasingEmail: "leasing@maple.example", leasingPhoneE164: "+15555550123",
    officeHours: [], amenities: [], heroImageUrl: null, lobbyImageUrl: null, courtyardImageUrl: null, modelHomeImageUrl: null,
    publicNoticeTitle: null, publicNoticeBody: null }] });
  await openInbox();

  expect(screen.getByText(/doesn’t have a conversation with you here yet/)).toBeVisible();
  expect(screen.getByRole("link", { name: "(555) 555-0123" })).toHaveAttribute("href", "tel:+15555550123");
  expect(screen.getByRole("link", { name: "leasing@maple.example" })).toHaveAttribute("href", "mailto:leasing@maple.example");
});

it("does not look up contacts when the inbox has conversations", async () => {
  await openInbox();
  expect(communities).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "Contact your property team" })).not.toBeInTheDocument();
});

it("preserves the exact message anchor and reader scope on the Spanish thread and return link", async () => {
  await openThread("es-MX");

  expect(screen.getByRole("main")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByRole("heading", { name: "Property team" })).toBeVisible();
  expect(screen.getByText("Cerrada")).toBeVisible();
  expect(screen.getByText("Administración de la propiedad")).toBeVisible();
  expect(screen.getByText(bodyText).closest("[id]")).toHaveAttribute("id", `message-${latestMessage.messageId}`);
  expect(screen.getByRole("link", { name: "Mensajes" })).toHaveAttribute("href", "/messages?lang=es-MX");
  const composer = screen.getByRole("textbox", { name: "Mensaje" });
  expect(composer.closest("form")).toHaveAttribute("lang", "es-MX");
  expect(composer).toBeDisabled();
  expect(detail).toHaveBeenCalledExactlyOnceWith(conversationId);
});

it("localizes the same exact-thread denial without presenting a composer", async () => {
  detail.mockResolvedValueOnce({ mode: "error", requestId: "denied-request" });
  await openThread("es-MX");

  expect(screen.getByRole("alert")).toHaveTextContent("Conversación no disponible");
  expect(screen.getByRole("alert")).toHaveTextContent("denied-request");
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Mensajes" })).toHaveAttribute("href", "/messages?lang=es-MX");
  expect(detail).toHaveBeenCalledExactlyOnceWith(conversationId);
});

it.each([{ lang: undefined }, { lang: "fr-CA" }, { lang: ["es-MX", "es-MX"] }])(
  "retains the original English inbox URL for locale input $lang", async ({ lang }) => {
    await openInbox(lang);
    expect(screen.getByRole("heading", { name: "Messages" })).toBeVisible();
    expect(screen.getByRole("link", { name: /Property team/ })).toHaveAttribute("href", `/messages/${conversationId}`);
  },
);
