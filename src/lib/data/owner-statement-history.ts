import "server-only";

import { z } from "zod";
import { getOwnerStatementWorkspace } from "@/lib/data/owner-statements";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

const pageSize = 20;
const statementHistorySchema = z.object({
  items: z.array(z.object({
    statementSnapshotId: z.uuid(),
    ownerName: z.string(),
    propertyName: z.string(),
    periodStart: z.iso.date(),
    periodEnd: z.iso.date(),
    finalizedAt: z.iso.datetime({ offset: true }),
    versionNumber: z.int().positive(),
    currencyCode: z.enum(["USD", "CAD", "MXN"]),
    netOwnerPositionMinor: z.int(),
  })).max(pageSize),
  nextId: z.uuid().nullable(),
});

export async function getOwnerPortalStatementHistory(afterId: string | null) {
  if (!getPublicSupabaseConfig()) {
    const { items } = await getOwnerStatementWorkspace();
    return { mode: "setup" as const, items, nextId: null };
  }
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_owner_portal_statement_history", {
      p_after_snapshot_id: afterId,
      p_limit: pageSize,
    });
    if (error?.code === "22023" && error.message === "INVALID_OWNER_PORTAL_STATEMENT_CURSOR") {
      return { mode: "cursorUnavailable" } as const;
    }
    if (error) return { mode: "unavailable" } as const;
    const parsed = statementHistorySchema.safeParse(data);
    if (!parsed.success) return { mode: "unavailable" } as const;
    const { items, nextId } = parsed.data;
    if (nextId && (items.length !== pageSize || nextId !== items.at(-1)?.statementSnapshotId)) {
      return { mode: "unavailable" } as const;
    }
    return { mode: "ready" as const, items, nextId };
  } catch {
    return { mode: "unavailable" } as const;
  }
}
