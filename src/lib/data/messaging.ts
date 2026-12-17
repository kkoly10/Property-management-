import "server-only";

import { z } from "zod";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import type { DataMode } from "@/lib/data/maintenance";

export type ConversationSummary = {
  conversationId: string;
  conversationType: "operator_resident" | "operator_owner" | "internal_support";
  subject: string;
  status: "open" | "closed" | "archived";
  version: number;
  propertyId: string | null;
  propertyName: string | null;
  tenancyId: string | null;
  ownerEntityId: string | null;
  audienceLabel: string;
  latestMessage: {
    messageId: string;
    senderType: "member" | "resident" | "owner" | "system";
    bodyText: string;
    sentAt: string;
    isMine: boolean;
  } | null;
  updatedAt: string;
};

export type ConversationMessage = {
  messageId: string;
  senderType: "member" | "resident" | "owner" | "system";
  senderLabel: string;
  bodyText: string;
  status: "sent" | "redacted" | "deleted_by_policy";
  sentAt: string;
  isMine: boolean;
};

export type ConversationDetail = Omit<ConversationSummary, "latestMessage"> & {
  messages: ConversationMessage[];
};

type ConversationWorkspace = {
  mode: DataMode;
  items: ConversationSummary[];
  requestId?: string;
};

export const operatorConversationView = z.enum(["all", "open", "history"]);
export const operatorConversationCursor = z.object({ conversationId: z.uuid(), updatedAt: z.iso.datetime({ offset: true }) });
type OperatorConversationView = z.infer<typeof operatorConversationView>;
type OperatorConversationCursor = z.infer<typeof operatorConversationCursor>;
const operatorConversationPage = z.object({
  summary: z.object({ all: z.number().int().nonnegative(), open: z.number().int().nonnegative(), history: z.number().int().nonnegative() }),
  items: z.array(z.object({ conversationId: z.uuid() }).passthrough()).max(30),
  nextCursor: operatorConversationCursor.nullable(),
});

const previewConversationId = "f0000000-0000-4000-8000-000000000001";
const previewSummary: ConversationSummary = {
  conversationId: previewConversationId,
  conversationType: "operator_resident",
  subject: "Resident support",
  status: "open",
  version: 3,
  propertyId: "10000000-0000-4000-8000-000000000001",
  propertyName: "Maple Court",
  tenancyId: "20000000-0000-4000-8000-000000000002",
  ownerEntityId: null,
  audienceLabel: "Property management",
  latestMessage: {
    messageId: "f1000000-0000-4000-8000-000000000001",
    senderType: "member",
    bodyText: "We have closed the repair. Let us know if anything changes.",
    sentAt: "2026-07-24T15:40:00Z",
    isMine: false,
  },
  updatedAt: "2026-07-24T15:40:00Z",
};

const previewDetail: ConversationDetail = {
  ...previewSummary,
  messages: [
    {
      messageId: "f1000000-0000-4000-8000-000000000000",
      senderType: "resident",
      senderLabel: "You",
      bodyText: "The kitchen repair is complete. Thank you.",
      status: "sent",
      sentAt: "2026-07-24T15:30:00Z",
      isMine: true,
    },
    {
      ...previewSummary.latestMessage!,
      senderLabel: "Property management",
      status: "sent",
    },
  ],
};

const nullableString = (value: unknown) => value === null || value === undefined ? null : String(value);

function normalizeLatestMessage(value: unknown): ConversationSummary["latestMessage"] {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  return {
    messageId: String(item.messageId),
    senderType: String(item.senderType) as ConversationMessage["senderType"],
    bodyText: String(item.bodyText),
    sentAt: String(item.sentAt),
    isMine: Boolean(item.isMine),
  };
}

function normalizeSummary(value: unknown): ConversationSummary {
  const item = value as Record<string, unknown>;
  return {
    conversationId: String(item.conversationId),
    conversationType: String(item.conversationType) as ConversationSummary["conversationType"],
    subject: String(item.subject),
    status: String(item.status) as ConversationSummary["status"],
    version: Number(item.version),
    propertyId: nullableString(item.propertyId),
    propertyName: nullableString(item.propertyName),
    tenancyId: nullableString(item.tenancyId),
    ownerEntityId: nullableString(item.ownerEntityId),
    audienceLabel: String(item.audienceLabel),
    latestMessage: normalizeLatestMessage(item.latestMessage),
    updatedAt: String(item.updatedAt),
  };
}

function normalizeMessage(value: unknown): ConversationMessage {
  const item = value as Record<string, unknown>;
  return {
    messageId: String(item.messageId),
    senderType: String(item.senderType) as ConversationMessage["senderType"],
    senderLabel: String(item.senderLabel),
    bodyText: String(item.bodyText),
    status: String(item.status) as ConversationMessage["status"],
    sentAt: String(item.sentAt),
    isMine: Boolean(item.isMine),
  };
}

function normalizeDetail(value: unknown): ConversationDetail {
  const item = value as Record<string, unknown>;
  const messages = Array.isArray(item.messages) ? item.messages.map(normalizeMessage) : [];
  return {
    ...normalizeSummary({ ...item, latestMessage: null }),
    messages,
  };
}

/**
 * Two contracts, not one filter. With no operator context this uses the RELATIONSHIP projection,
 * which returns only conversations the caller participates in and is structurally incapable of
 * unioning organizations. An operator supplies their active organization and gets that tenant's.
 *
 * The old shared form answered both questions at once, and its operator half was organization-wide —
 * so an operator could union organizations just by calling it directly.
 */
export async function getConversationWorkspace(organizationId?: string | null): Promise<ConversationWorkspace> {
  if (!getPublicSupabaseConfig()) return { mode: "setup", items: [previewSummary] };
  if (organizationId === null) return { mode: "error", items: [], requestId: crypto.randomUUID() };
  try {
    const supabase = await createClient();
    const { data, error } = organizationId
      ? await supabase.rpc("get_conversation_workspace", { p_organization_id: organizationId })
      : await supabase.rpc("get_relationship_conversation_workspace");
    if (error || !data) throw error ?? new Error("Messages are unavailable.");
    const items = (data as { items?: unknown[] }).items;
    return { mode: "ready", items: Array.isArray(items) ? items.map(normalizeSummary) : [] };
  } catch {
    return { mode: "error", items: [], requestId: crypto.randomUUID() };
  }
}

export async function getOperatorConversationPage(organizationId: string | null, view: OperatorConversationView, cursor: OperatorConversationCursor | null) {
  if (!getPublicSupabaseConfig()) {
    if (cursor) return { mode: "invalid_cursor" } as const;
    return { mode: "setup", items: view === "history" ? [] : [previewSummary],
      summary: { all: 1, open: 1, history: 0 }, nextCursor: null } as const;
  }
  if (!organizationId) return { mode: "no_workspace" } as const;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_conversation_page", {
      p_organization_id: organizationId, p_view: view,
      p_after_id: cursor?.conversationId ?? null, p_after_updated_at: cursor?.updatedAt ?? null,
    });
    if (error?.code === "22023" && error.message === "INVALID_CONVERSATION_CURSOR") return { mode: "invalid_cursor" } as const;
    const page = operatorConversationPage.safeParse(data);
    if (error || !page.success) throw error ?? new Error("Messages are unavailable.");
    return { mode: "ready", ...page.data, items: page.data.items.map(normalizeSummary) } as const;
  } catch {
    return { mode: "error", requestId: crypto.randomUUID() } as const;
  }
}

export async function getConversationDetail(conversationId: string, organizationId?: string | null): Promise<{ mode: DataMode; item?: ConversationDetail; requestId?: string }> {
  if (!getPublicSupabaseConfig()) {
    return conversationId === previewConversationId
      ? { mode: "setup", item: previewDetail }
      : { mode: "setup" };
  }
  if (organizationId === null) return { mode: "error", requestId: crypto.randomUUID() };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_conversation_detail", {
      p_conversation_id: conversationId,
      ...(organizationId ? { p_organization_id: organizationId } : {}),
    });
    if (error || !data) throw error ?? new Error("Conversation unavailable.");
    return { mode: "ready", item: normalizeDetail(data) };
  } catch {
    return { mode: "error", requestId: crypto.randomUUID() };
  }
}
