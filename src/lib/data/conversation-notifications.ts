import "server-only";
import { z } from "zod";
import { queueCursorId } from "@/lib/data/queue-cursor";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

export const conversationNotificationPaths = {
  operator: "/app/messages",
  resident: "/messages",
  owner: "/owner/messages",
} as const;
export type ConversationNotificationAudience = keyof typeof conversationNotificationPaths;

const pageSchema = z.object({
  items: z.array(z.object({
    id: z.uuid(), conversationId: z.uuid(), messageId: z.uuid(),
    createdAt: z.iso.datetime({ offset: true }), subject: z.string(), propertyName: z.string().nullable(),
  })),
  total: z.number().int().nonnegative().nullable(),
  nextId: z.uuid().nullable(),
  invalidCursor: z.boolean(),
});

export async function getConversationNotifications(
  audience: ConversationNotificationAudience,
  organizationId: string | null,
  after: string | string[] | undefined,
) {
  const afterId = queueCursorId(after, "notifications");
  if (!getPublicSupabaseConfig()) return { status: "setup" } as const;
  if (after !== undefined && !afterId) return { status: "invalid" } as const;
  if (audience === "operator" && !organizationId) return { status: "no_workspace" } as const;

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_conversation_notification_page", {
      p_audience: audience,
      p_organization_id: organizationId,
      p_after_id: afterId,
      p_limit: 25,
    });
    if (error) throw error;
    const page = pageSchema.parse(data);
    if (page.invalidCursor) return { status: "invalid" } as const;
    if (page.total === null) return { status: "error" } as const;
    return { status: "ready", afterId, ...page, total: page.total } as const;
  } catch {
    return { status: "error" } as const;
  }
}
