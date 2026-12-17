import { beforeEach, expect, it, vi } from "vitest";
import { getOperatorSettlementReconciliation, reconciliationHref, reconciliationSearch } from "./operator-settlement-reconciliation";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const id = (number: number) => `99000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const org = id(50);
const sortAt = "2026-12-09T14:40:00.123456+00:00";
const empty = { items: [], total: 0, invalidCursor: false, hasMore: false };
const defaults = { settlements: { ...empty, pendingTotal: 0 }, exceptions: empty, conflicts: empty };
const firstBatch = {
  settlementId: id(1), publicReference: "SET-SYNTHETIC", providerStatus: "paid", reconciliationStatus: "unreconciled",
  grossMinor: 1000, feeMinor: 40, netMinor: 960, currencyCode: "USD", expectedArrivalDate: null, receivedAt: null,
  sortAt, itemCount: 1, matchedCount: 1, canReadResolutionHistory: true,
};

beforeEach(() => rpc.mockReset());

it("seeks three independent pages without rounding the archived cursor instant or inferring totals from rows", async () => {
  const items = Array.from({ length: 25 }, (_, index) => ({ ...firstBatch, settlementId: id(30 - index) }));
  rpc.mockResolvedValueOnce({ data: { ...defaults,
    settlements: { ...defaults.settlements, items, total: 51, pendingTotal: 13, hasMore: true },
    conflicts: { ...empty, total: 2, items: [
      { paymentId: id(42), paymentReference: "PAY-CASH", amountMinor: 125, currencyCode: "CAD", isBookedCash: true, sortAt },
      { paymentId: id(43), paymentReference: "PAY-PROVIDER", amountMinor: 400, currencyCode: "USD", isBookedCash: false, sortAt },
    ] },
  } });
  const result = await getOperatorSettlementReconciliation(org, {
    settlementAfter: `settlements.${id(31)}.${sortAt}`,
    exceptionAfter: `exceptions.${id(32)}.${sortAt}`,
    allocationAfter: `conflicts.${id(33)}.${sortAt}`,
  });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_operator_settlement_reconciliation_page", {
    p_organization_id: org, p_limit: 25, p_batch_after_id: id(31), p_batch_after_at: sortAt,
    p_exception_after_id: id(32), p_exception_after_at: sortAt, p_conflict_after_id: id(33), p_conflict_after_at: sortAt,
  });
  expect(result.settlements).toMatchObject({ total: 51, pendingTotal: 13, next: { id: id(6), at: sortAt } });
  expect(result.conflicts.items.map(({ amountMinor, isBookedCash }) => [amountMinor, isBookedCash])).toEqual([[125, true], [400, false]]);
  const search = reconciliationSearch(result);
  search.set("paymentReference", "PAY-EXACT");
  const next = new URL(reconciliationHref(search, "settlements", result.settlements.next), "http://localhost");
  expect(next.hash).toBe("#settlement-reconciliation");
  expect(Object.fromEntries(next.searchParams)).toEqual({ paymentReference: "PAY-EXACT",
    settlementAfter: `settlements.${id(6)}.${sortAt}`, exceptionAfter: `exceptions.${id(32)}.${sortAt}`,
    allocationAfter: `conflicts.${id(33)}.${sortAt}` });
});

it("rejects malformed and stale anchors independently while retaining authorized counts without showing first-page rows", async () => {
  rpc.mockResolvedValueOnce({ data: { ...defaults, settlements: { ...defaults.settlements, total: 24, items: [firstBatch] },
    exceptions: { ...empty, invalidCursor: true, total: 19 } } });
  const result = await getOperatorSettlementReconciliation(org, {
    settlementAfter: `exceptions.${id(1)}.${sortAt}`, exceptionAfter: `exceptions.${id(1)}.${sortAt}`,
  });
  expect(rpc.mock.calls[0][1]).toMatchObject({ p_batch_after_id: null, p_exception_after_id: id(1) });
  expect(result.settlements).toMatchObject({ total: 24, items: [], invalidCursor: true, next: null, after: null });
  expect(result.exceptions).toMatchObject({ total: 19, items: [], invalidCursor: true, next: null, after: null });
  expect(result.conflicts).toMatchObject({ total: 0, items: [], invalidCursor: false });
});

it("reports unknown totals if the bounded RPC is missing and never falls back to the unbounded workspace", async () => {
  rpc.mockResolvedValueOnce({ error: { code: "PGRST202" } });
  const result = await getOperatorSettlementReconciliation(org, {});
  expect([result.settlements.total, result.settlements.pendingTotal, result.exceptions.total, result.conflicts.total])
    .toEqual([null, null, null, null]);
  expect(rpc).toHaveBeenCalledTimes(1);
});

it("rejects an exception projection that disagrees with the exact selected workspace", async () => {
  rpc.mockResolvedValueOnce({ data: { ...defaults, exceptions: { ...empty, total: 1, items: [{
    exceptionId: id(3), organizationId: id(51), settlementId: id(1), settlementReference: "SET-FOREIGN", paymentId: null,
    paymentReference: null, exceptionType: "duplicate", status: "open", expectedMinor: 1000, actualMinor: 0, currencyCode: "USD",
    detail: "Synthetic wrong scope", sortAt,
  }] } } });
  const result = await getOperatorSettlementReconciliation(org, {});
  expect(result.exceptions).toMatchObject({ total: null, items: [] });
});
