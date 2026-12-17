import "server-only";

import { z } from "zod";
import { getResidentBalance } from "@/lib/data/finance";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

const pageSize = 20;
const receiptSchema = z.object({
  paymentId: z.uuid(),
  receiptDocumentId: z.uuid(),
  publicReference: z.string(),
  propertyName: z.string(),
  unitCode: z.string(),
  amountMinor: z.int().positive(),
  currencyCode: z.enum(["USD", "CAD", "MXN"]),
  status: z.string(),
  receivedAt: z.iso.datetime({ offset: true }).nullable(),
});
const pageSchema = z.object({ items: z.array(receiptSchema).max(pageSize), nextId: z.uuid().nullable() });

export async function getResidentPaymentReceipts(afterId: string | null) {
  if (!getPublicSupabaseConfig()) {
    if (afterId) return { mode: "cursorUnavailable" } as const;
    const { payments } = await getResidentBalance();
    const preview = pageSchema.safeParse({ items: payments.filter(({ receiptDocumentId }) => receiptDocumentId), nextId: null });
    return preview.success ? { mode: "setup" as const, ...preview.data } : { mode: "unavailable" as const };
  }
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_resident_payment_receipt_page", {
      p_after_id: afterId,
      p_limit: pageSize,
    });
    if (error?.code === "22023" && error.message === "INVALID_RESIDENT_RECEIPT_CURSOR") {
      return { mode: "cursorUnavailable" } as const;
    }
    if (error) return { mode: "unavailable" } as const;
    const page = pageSchema.safeParse(data);
    if (!page.success) return { mode: "unavailable" } as const;
    const { items, nextId } = page.data;
    if (nextId && (items.length !== pageSize || nextId !== items.at(-1)?.paymentId)) return { mode: "unavailable" } as const;
    return { mode: "ready" as const, items, nextId };
  } catch {
    return { mode: "unavailable" } as const;
  }
}
