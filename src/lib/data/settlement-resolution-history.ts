import "server-only";

import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

const pageSize = 20;
const historySchema = z.object({
  reference: z.string(),
  reconciliationStatus: z.enum(["unreconciled", "partially_reconciled", "reconciled", "exception"]),
  items: z.array(z.object({
    exceptionId: z.uuid(),
    exceptionType: z.string(),
    status: z.enum(["resolved", "waived"]),
    expectedMinor: z.int().nullable(),
    actualMinor: z.int().nullable(),
    currencyCode: z.enum(["USD", "CAD", "MXN"]),
    resolvedAt: z.iso.datetime({ offset: true }),
  })).max(pageSize),
  nextId: z.uuid().nullable(),
});

export async function getSettlementResolutionHistory(organizationId: string, settlementId: string, afterId: string | null) {
  try {
    const client = await createClient();
    const { data, error } = await client.rpc("get_settlement_resolution_history", {
      p_organization_id: organizationId, p_settlement_id: settlementId, p_after_id: afterId, p_limit: pageSize,
    });
    if (error?.code === "22023" && error.message === "INVALID_SETTLEMENT_RESOLUTION_HISTORY_CURSOR") return { mode: "cursorUnavailable" } as const;
    if (error?.code === "42501" || (!error && data === null)) return { mode: "missing" } as const;
    if (error) return { mode: "unavailable" } as const;
    const parsed = historySchema.safeParse(data);
    if (!parsed.success) return { mode: "unavailable" } as const;
    const { items, nextId } = parsed.data;
    if (nextId && (items.length !== pageSize || items.at(-1)?.exceptionId !== nextId)) return { mode: "unavailable" } as const;
    return { mode: "ready", ...parsed.data } as const;
  } catch {
    return { mode: "unavailable" } as const;
  }
}
