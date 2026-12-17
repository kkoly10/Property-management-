import "server-only";

import { z } from "zod";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

const item = z.object({
  deliveryId: z.uuid(),
  versionNumber: z.number().int().positive(),
  channel: z.enum(["portal", "email", "secure_link"]),
  documentStatus: z.enum(["queued", "sent", "delivered", "failed", "revoked"]),
  recipientKind: z.enum(["resident", "owner"]).nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  documentDeliveredAt: z.iso.datetime({ offset: true }).nullable(),
  emailStatus: z.enum(["queued", "processing", "accepted", "delivered", "delayed", "bounced", "retrying", "failed", "canceled", "unavailable"]).nullable(),
  emailStatusAt: z.iso.datetime({ offset: true }).nullable(),
});
const page = z.object({ documentTitle: z.string(), total: z.number().int().nonnegative().nullable(), items: z.array(item), nextId: z.uuid().nullable() });

export type OperatorDocumentDelivery = z.infer<typeof item>;

export async function getOperatorDocumentDeliveryHistory(organizationId: string | null, documentId: string, afterId: string | null, deliveryId: string | null) {
  if (!getPublicSupabaseConfig()) return { mode: "setup" as const };
  if (!organizationId || !queueRecordId(documentId)) return { mode: "missing" as const };
  try {
    const { data, error } = await (await createClient()).rpc("get_operator_document_delivery_history", {
      p_organization_id: organizationId, p_document_id: documentId, p_after_id: afterId, p_delivery_id: deliveryId, p_limit: 25,
    });
    if (error?.message === "INVALID_DOCUMENT_DELIVERY_CURSOR") return { mode: "cursorUnavailable" as const };
    if (error?.message === "ORGANIZATION_SCOPE_DENIED") return { mode: "missing" as const };
    if (error) throw error;
    if (!data) return { mode: "missing" as const };
    return { mode: "ready" as const, ...page.parse(data) };
  } catch {
    return { mode: "error" as const, requestId: crypto.randomUUID() };
  }
}
