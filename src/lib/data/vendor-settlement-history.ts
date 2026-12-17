import "server-only";

import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

export const vendorSettlementRecordSchema = z.object({
  id: z.uuid(),
  date: z.iso.date(),
  method: z.enum(["bank_transfer", "check", "cash"]),
  externalReference: z.string(),
  reversalReason: z.string().nullable(),
});

const historySchema = z.object({
  amountMinor: z.string().regex(/^\d+$/),
  currency: z.enum(["USD", "CAD", "MXN"]),
  items: z.array(vendorSettlementRecordSchema),
  nextId: z.uuid().nullable(),
});

export async function getVendorSettlementHistory(organizationId: string, workOrderId: string, afterId: string | null, receiptId: string | null) {
  try {
    const client = await createClient();
    const { data, error } = await client.rpc("get_work_order_vendor_settlement_history", {
      p_organization_id: organizationId,
      p_work_order_id: workOrderId,
      p_after_id: afterId,
      p_receipt_id: receiptId,
      p_limit: 20,
    });
    if (error?.code === "22023" && error.message === "INVALID_VENDOR_SETTLEMENT_HISTORY_CURSOR") return { mode: "cursorUnavailable" } as const;
    if (error?.code === "42501" || (!error && data === null)) return { mode: "missing" } as const;
    if (error) return { mode: "unavailable" } as const;
    const parsed = historySchema.safeParse(data);
    return parsed.success ? { mode: "ready" as const, ...parsed.data } : { mode: "unavailable" as const };
  } catch {
    return { mode: "unavailable" } as const;
  }
}
