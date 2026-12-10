import "server-only";

import { z } from "zod";
import { getOperatorOwnerStatementWorkspace } from "@/lib/data/owner-statements";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

const pageSize = 20;
const receiptSchema = z.object({
  remittanceId: z.uuid(),
  publicReference: z.string(),
  statementSnapshotId: z.uuid().nullable(),
  amountMinor: z.int().positive(),
  currencyCode: z.enum(["USD", "CAD", "MXN"]),
  paidOn: z.iso.date(),
  recordedAt: z.iso.datetime({ offset: true }),
  externalReference: z.string().nullable(),
});
const historySchema = z.object({
  ownerName: z.string(),
  propertyName: z.string(),
  cursorAvailable: z.boolean(),
  items: z.array(receiptSchema).max(pageSize),
  nextId: z.uuid().nullable(),
});

export type OperatorRemittanceReceipt = z.infer<typeof receiptSchema>;
type Scope = { organizationId: string | null; ownerEntityId: string; propertyId: string };

async function getPreviewHistory(scope: Scope, afterId: string | null, receiptId: string | null) {
  const preview = await getOperatorOwnerStatementWorkspace(null);
  const owner = preview.mode === "setup" && preview.owners.find(({ ownerEntityId, propertyId }) =>
    ownerEntityId === scope.ownerEntityId && propertyId === scope.propertyId);
  if (!owner) return { mode: "missing" } as const;

  const receipts = z.array(receiptSchema).safeParse(owner.remittances);
  if (!receipts.success) return { mode: "unavailable" as const, requestId: crypto.randomUUID() };
  const items = receipts.data.toSorted((left, right) => right.paidOn.localeCompare(left.paidOn)
    || Date.parse(right.recordedAt) - Date.parse(left.recordedAt) || right.remittanceId.localeCompare(left.remittanceId));
  const afterPosition = afterId ? items.findIndex(({ remittanceId }) => remittanceId === afterId) : -1;
  const cursorAvailable = !afterId || afterPosition >= 0;
  const page = cursorAvailable ? items.slice(afterPosition + 1, afterPosition + 1 + pageSize) : [];
  return {
    mode: "setup" as const, ownerName: owner.ownerName, propertyName: owner.propertyName, cursorAvailable,
    items: receiptId ? items.filter(({ remittanceId }) => remittanceId === receiptId) : page,
    nextId: !receiptId && items.length > afterPosition + 1 + pageSize ? page.at(-1)?.remittanceId ?? null : null,
    total: items.length,
  };
}

export async function getOperatorOwnerRemittanceHistory(scope: Scope, afterId: string | null, receiptId: string | null) {
  if (!getPublicSupabaseConfig()) return getPreviewHistory(scope, afterId, receiptId);
  if (!scope.organizationId) return { mode: "missing" } as const;
  const unavailable = () => ({ mode: "unavailable" as const, requestId: crypto.randomUUID() });
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_owner_remittance_history", {
      p_organization_id: scope.organizationId,
      p_owner_entity_id: scope.ownerEntityId,
      p_property_id: scope.propertyId,
      p_after_id: afterId,
      p_receipt_id: receiptId,
      p_limit: pageSize,
    });
    if (error?.code === "42501" || (!error && data === null)) return { mode: "missing" } as const;
    if (error) return unavailable();
    const parsed = historySchema.safeParse(data);
    if (!parsed.success) return unavailable();
    const { items, nextId, cursorAvailable } = parsed.data;
    if (receiptId && (nextId || items.length > 1 || items.some(({ remittanceId }) => remittanceId !== receiptId))) return unavailable();
    if (!receiptId && !cursorAvailable && (items.length > 0 || nextId)) return unavailable();
    if (nextId && (items.length !== pageSize || nextId !== items.at(-1)?.remittanceId)) return unavailable();
    return { mode: "ready" as const, ...parsed.data };
  } catch {
    return unavailable();
  }
}
