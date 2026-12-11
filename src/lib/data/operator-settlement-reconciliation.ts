import "server-only";

import { z } from "zod";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

const pageSize = 25;
const sortableDate = z.iso.datetime({ offset: true });
const currencyCode = z.enum(["USD", "CAD", "MXN"]);
const count = z.int().nonnegative();

const batch = z.object({ settlementId: z.uuid(), publicReference: z.string(), providerStatus: z.string(),
  reconciliationStatus: z.string(), grossMinor: z.int(), feeMinor: z.int(), netMinor: z.int(), currencyCode,
  expectedArrivalDate: z.iso.date().nullable(), receivedAt: sortableDate.nullable(), sortAt: sortableDate,
  itemCount: count, matchedCount: count, canReadResolutionHistory: z.boolean() });
const exception = z.object({ exceptionId: z.uuid(), organizationId: z.uuid(), settlementId: z.uuid(),
  settlementReference: z.string(), paymentId: z.uuid().nullable(), paymentReference: z.string().nullable(), exceptionType: z.string(),
  status: z.enum(["open", "escalated"]), expectedMinor: z.int().nullable(), actualMinor: z.int().nullable(),
  currencyCode, detail: z.string(), sortAt: sortableDate });
const conflict = z.object({ paymentId: z.uuid(), paymentReference: z.string(), amountMinor: z.int(), currencyCode,
  isBookedCash: z.boolean(), sortAt: sortableDate });
const pageFields = { total: count.nullable(), invalidCursor: z.boolean(), hasMore: z.boolean() };
const response = z.object({
  settlements: z.object({ ...pageFields, pendingTotal: count.nullable(), items: z.array(batch).max(pageSize) }),
  exceptions: z.object({ ...pageFields, items: z.array(exception).max(pageSize) }),
  conflicts: z.object({ ...pageFields, items: z.array(conflict).max(pageSize) }),
});

const laneParams = { settlements: "settlementAfter", exceptions: "exceptionAfter", conflicts: "allocationAfter" } as const;
export type ReconciliationLane = keyof typeof laneParams;
export type SettlementReconciliationQuery = Partial<Record<(typeof laneParams)[ReconciliationLane], string | string[]>>;
type Cursor = { id: string; at: string };
export type ReconciliationPage<T> = { items: T[]; total: number | null; invalidCursor: boolean; next: Cursor | null; after: Cursor | null };
export type OperatorSettlementReconciliation = {
  settlements: ReconciliationPage<z.infer<typeof batch>> & { pendingTotal: number | null };
  exceptions: ReconciliationPage<z.infer<typeof exception>>;
  conflicts: ReconciliationPage<z.infer<typeof conflict>>;
};

function input(lane: ReconciliationLane, query: SettlementReconciliationQuery) {
  const value = query[laneParams[lane]];
  const [kind, rawId, ...atParts] = typeof value === "string" && value.length <= 112 ? value.split(".") : [];
  const id = z.uuid().safeParse(rawId).data;
  const at = sortableDate.safeParse(atParts.join(".")).data;
  const after = kind === lane && id && at ? { id, at } : null;
  return { after, invalid: value !== undefined && !after };
}

function page<T extends { sortAt: string }>(source: { items: T[]; total: number | null; invalidCursor: boolean; hasMore: boolean },
  query: ReturnType<typeof input>, id: (row: T) => string): ReconciliationPage<T> {
  const invalidCursor = query.invalid || source.invalidCursor;
  const available = source.total !== null && !invalidCursor;
  const items = available ? source.items : [];
  const last = items.at(-1);
  return { items, total: source.total, invalidCursor, after: available ? query.after : null,
    next: source.hasMore && last ? { id: id(last), at: last.sortAt } : null };
}

function setCursor(search: URLSearchParams, lane: ReconciliationLane, cursor: Cursor | null) {
  if (cursor) search.set(laneParams[lane], `${lane}.${cursor.id}.${cursor.at}`);
  else search.delete(laneParams[lane]);
}

export function reconciliationSearch(workspace: OperatorSettlementReconciliation) {
  const search = new URLSearchParams();
  for (const lane of ["settlements", "exceptions", "conflicts"] as const) setCursor(search, lane, workspace[lane].after);
  return search;
}

export function reconciliationHref(search: URLSearchParams, lane: ReconciliationLane, cursor: Cursor | null) {
  const next = new URLSearchParams(search);
  setCursor(next, lane, cursor);
  const anchor = lane === "conflicts" ? "allocation-review" : lane === "exceptions" ? "open-reconciliation-exceptions" : "settlement-reconciliation";
  return `/app/payments${next.size ? `?${next.toString()}` : ""}#${anchor}`;
}

const empty = { items: [], total: null, invalidCursor: false, next: null, after: null };
const unavailable: OperatorSettlementReconciliation = { settlements: { ...empty, pendingTotal: null }, exceptions: empty, conflicts: empty };
const sampleAt = "2026-07-23T14:00:00Z";
const preview = {
  settlements: { total: 1, pendingTotal: 0, invalidCursor: false, hasMore: false, items: [{
    settlementId: "90000000-0000-4000-8000-000000000009", publicReference: "SET-3F7A91C224BE", providerStatus: "paid",
    reconciliationStatus: "reconciled", grossMinor: 185000, feeMinor: 5665, netMinor: 179335, currencyCode: "USD",
    expectedArrivalDate: "2026-07-23", receivedAt: sampleAt, sortAt: sampleAt, itemCount: 1, matchedCount: 1, canReadResolutionHistory: false,
  }] },
  exceptions: { total: 1, invalidCursor: false, hasMore: false, items: [{
    exceptionId: "91000000-0000-4000-8000-000000000010", organizationId: "10000000-0000-4000-8000-000000000001",
    settlementId: "92000000-0000-4000-8000-000000000011", settlementReference: "SET-5DB42C991F10", paymentId: null,
    paymentReference: null, exceptionType: "amount_mismatch", status: "open", expectedMinor: 179335, actualMinor: 178835,
    currencyCode: "USD", detail: "The payout amount does not equal the net of its imported provider balance transactions.", sortAt: "2026-07-24T14:00:00Z",
  }] },
  conflicts: { total: 0, invalidCursor: false, hasMore: false, items: [] },
} satisfies z.infer<typeof response>;

export async function getOperatorSettlementReconciliation(organizationId: string | null, query: SettlementReconciliationQuery): Promise<OperatorSettlementReconciliation> {
  const settlements = input("settlements", query);
  const exceptions = input("exceptions", query);
  const conflicts = input("conflicts", query);
  try {
    let data: z.infer<typeof response>;
    if (!getPublicSupabaseConfig()) {
      data = preview;
      if (settlements.after) settlements.invalid = true;
      if (exceptions.after) exceptions.invalid = true;
      if (conflicts.after) conflicts.invalid = true;
    } else {
      if (!organizationId) return unavailable;
      const result = await (await createClient()).rpc("get_operator_settlement_reconciliation_page", {
        p_organization_id: organizationId, p_limit: pageSize,
        p_batch_after_id: settlements.after?.id ?? null, p_batch_after_at: settlements.after?.at ?? null,
        p_exception_after_id: exceptions.after?.id ?? null, p_exception_after_at: exceptions.after?.at ?? null,
        p_conflict_after_id: conflicts.after?.id ?? null, p_conflict_after_at: conflicts.after?.at ?? null,
      });
      if (result.error) return unavailable;
      data = response.parse(result.data);
      if (data.exceptions.items.some((row) => row.organizationId !== organizationId)) return unavailable;
    }
    return {
      settlements: { ...page(data.settlements, settlements, (row) => row.settlementId), pendingTotal: data.settlements.pendingTotal },
      exceptions: page(data.exceptions, exceptions, (row) => row.exceptionId),
      conflicts: page(data.conflicts, conflicts, (row) => row.paymentId),
    };
  } catch {
    return unavailable;
  }
}
