import "server-only";

import { z } from "zod";
import { getOwnerStatementWorkspace } from "@/lib/data/owner-statements";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

const pageSize = 20;
const remittanceHistorySchema = z.object({
  items: z.array(z.object({
    remittanceId: z.uuid(),
    publicReference: z.string(),
    statementSnapshotId: z.uuid().nullable(),
    propertyName: z.string().optional(),
    amountMinor: z.int().positive(),
    currencyCode: z.enum(["USD", "CAD", "MXN"]),
    paidOn: z.iso.date(),
    externalReference: z.string().nullable(),
    recordedAt: z.iso.datetime({ offset: true }),
  })).max(pageSize),
  nextId: z.uuid().nullable(),
});

export async function getOwnerPortalRemittanceHistory(afterId: string | null) {
  if (!getPublicSupabaseConfig()) {
    if (afterId) return { mode: "cursorUnavailable" } as const;
    const { remittances } = await getOwnerStatementWorkspace();
    const preview = remittanceHistorySchema.safeParse({ items: remittances, nextId: null });
    return preview.success ? { mode: "setup" as const, ...preview.data } : { mode: "unavailable" as const };
  }
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_owner_portal_remittance_history", {
      p_after_remittance_id: afterId,
      p_limit: pageSize,
    });
    if (error?.code === "22023" && error.message === "INVALID_OWNER_PORTAL_REMITTANCE_CURSOR") {
      return { mode: "cursorUnavailable" } as const;
    }
    if (error) return { mode: "unavailable" } as const;
    const parsed = remittanceHistorySchema.safeParse(data);
    if (!parsed.success) return { mode: "unavailable" } as const;
    const { items, nextId } = parsed.data;
    if (nextId && (items.length !== pageSize || nextId !== items.at(-1)?.remittanceId)) {
      return { mode: "unavailable" } as const;
    }
    return { mode: "ready" as const, items, nextId };
  } catch {
    return { mode: "unavailable" } as const;
  }
}
