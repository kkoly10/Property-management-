import { beforeEach, expect, it, vi } from "vitest";
import { getManualPaymentOptions, getOperatorPaymentWorkspace, getOperatorWriteOffOptions } from "./finance";
import { paymentRegisterHref } from "./operator-payment-register";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const paymentId = "10000000-0000-4000-8000-000000000003";
const receivedAt = "2026-12-09T14:40:00.123456+00:00";
const item = { paymentId, publicReference: "PAY-EXACT", source: "check", status: "succeeded", currencyCode: "USD",
  amountMinor: 1500, allocatedMinor: 1500, receivedAt };

beforeEach(() => rpc.mockReset());

it("sends the exact scoped cursor and accepts the authoritative page and independent totals", async () => {
  const items = Array.from({ length: 25 }, (_, index) => ({
    ...item, paymentId: `40000000-0000-4000-8000-${String(30 - index).padStart(12, "0")}`,
  }));
  rpc.mockImplementation(async (name: string) => ({ data: name === "get_operator_payment_register"
    ? { items, total: 54, start: 25, collected: 56, review: 8, invalidPage: false }
    : {} }));
  const workspace = await getOperatorPaymentWorkspace(organizationId, {
    paymentReference: " PAY-EXACT ", paymentAfter: `payments.${paymentId}.${receivedAt}`,
  });
  expect(rpc).toHaveBeenCalledWith("get_operator_payment_register", { p_organization_id: organizationId,
    p_reference: "PAY-EXACT", p_after_id: paymentId, p_after_date: receivedAt, p_limit: 25 });
  expect(rpc.mock.calls.some(([name]) => name === "get_settlement_reconciliation_workspace")).toBe(false);
  expect(rpc.mock.calls.some(([name]) => name === "get_operator_payment_summary")).toBe(false);
  expect(rpc.mock.calls.some(([name]) => name === "get_manual_payment_options")).toBe(false);
  expect(workspace).toMatchObject({ mode: "ready", collected: 56, review: 8,
    register: { total: 54, start: 25, next: { paymentId: items.at(-1)?.paymentId } } });
  expect(workspace.register.items.map(({ paymentId, receivedAt }) => ({ paymentId, receivedAt })))
    .toEqual(items.map(({ paymentId, receivedAt }) => ({ paymentId, receivedAt })));
});

it("only uses the previous register when the expanded RPC is missing from PostgREST", async () => {
  rpc.mockImplementation(async (name: string) => {
    if (name === "get_operator_payment_register") return { error: { code: "PGRST202" } };
    return { data: { items: [item] } };
  });
  const workspace = await getOperatorPaymentWorkspace(organizationId, { paymentReference: "pay-exact" });
  expect(workspace).toMatchObject({ mode: "ready", collected: 1, review: 0,
    register: { total: 1, items: [{ paymentId }] } });
  expect(rpc).toHaveBeenCalledWith("get_operator_payment_summary", { p_organization_id: organizationId });
  rpc.mockReset().mockImplementation(async (name: string) => name === "get_operator_payment_register"
    ? { error: { code: "42501" } } : { data: {} });
  await expect(getOperatorPaymentWorkspace(organizationId)).resolves.toMatchObject({ mode: "error" });
  expect(rpc.mock.calls.some(([name]) => name === "get_operator_payment_summary")).toBe(false);
});

it("keeps every receipt across a PostgREST schema refresh, including same-millisecond times and offset ties", async () => {
  const payment = (order: number, receivedAt: string | null) => ({
    ...item, paymentId: `40000000-0000-4000-8000-${String(order).padStart(12, "0")}`, receivedAt,
  });
  const unrecorded = [payment(102, null), payment(101, null)];
  const newer = Array.from({ length: 21 }, (_, index) => payment(60 - index, "2026-12-09T14:40:00.123457+00:00"));
  const equivalentHigherId = payment(80, "2026-12-09T09:40:00.123456-05:00");
  const anchor = payment(21, receivedAt);
  const equivalentLowerId = payment(20, "2026-12-09T17:40:00.123456+03:00");
  const olderHigherId = payment(99, "2026-12-09T14:40:00.123455Z");
  const expectedFirst = [...unrecorded, ...newer, equivalentHigherId, anchor];
  const expectedNext = [equivalentLowerId, olderHigherId];
  const items = [...expectedNext, ...expectedFirst].reverse();
  let expanded = false;
  rpc.mockImplementation(async (name: string) => {
    if (name === "get_operator_payment_register") return expanded
      ? { data: { items: expectedNext, start: 25, total: 27, collected: 27, review: 0, invalidPage: false } }
      : { error: { code: "PGRST202" } };
    return { data: name === "get_operator_payment_summary" ? { items } : {} };
  });

  const first = await getOperatorPaymentWorkspace(organizationId);
  expect(first.register.items.map(({ paymentId }) => paymentId)).toEqual(expectedFirst.map(({ paymentId }) => paymentId));
  expect(first.register.next).toMatchObject(anchor);
  const href = paymentRegisterHref("", first.register.next);
  const paymentAfter = new URL(href, "http://localhost").searchParams.get("paymentAfter")!;
  expect(paymentAfter).toBe(`payments.${anchor.paymentId}.${receivedAt}`);

  expanded = true;
  const next = await getOperatorPaymentWorkspace(organizationId, { paymentAfter });
  expect(rpc).toHaveBeenCalledWith("get_operator_payment_register", {
    p_organization_id: organizationId, p_reference: null, p_after_id: anchor.paymentId, p_after_date: receivedAt, p_limit: 25,
  });
  expect(next.register.items.map(({ paymentId }) => paymentId)).toEqual(expectedNext.map(({ paymentId }) => paymentId));
  expect(new Set([...first.register.items, ...next.register.items].map(({ paymentId }) => paymentId)).size).toBe(items.length);

  expanded = false;
  const legacyNext = await getOperatorPaymentWorkspace(organizationId, { paymentAfter });
  expect(legacyNext.register).toMatchObject({ invalidPage: false, total: 27, start: 25, items: next.register.items });
});

it("isolates the manual-entry form read from unavailable finance summaries", async () => {
  rpc.mockResolvedValue({ data: { tenancies: [] } });
  await expect(getManualPaymentOptions(organizationId)).resolves.toEqual({ mode: "ready", options: [] });
  expect(rpc.mock.calls).toEqual([["get_manual_payment_options", { p_organization_id: organizationId }]]);
});

it("reads only the scoped exact write-off charge page and strips unrelated evidence fields", async () => {
  const tenancyId = "10000000-0000-4000-8000-000000000004";
  const selected = { tenancyId, propertyName: "Fixture", unitCode: "101", tenancyStatus: "closed", householdName: "Former", currencyCode: "USD" };
  rpc.mockResolvedValue({ data: { selected: { ...selected, evidenceDocuments: ["private"] }, tenancies: [], nextId: null,
    charges: [{ chargeId: paymentId, description: "Rent", dueDate: "2026-09-01", remainingMinor: 2100 }], total: 1, unavailable: false } });
  await expect(getOperatorWriteOffOptions(organizationId, tenancyId, paymentId)).resolves.toMatchObject({ selected, mode: "ready" });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_operator_write_off_options", {
    p_organization_id: organizationId, p_tenancy_id: tenancyId, p_after_id: paymentId, p_limit: 25,
  });
  expect((await getOperatorWriteOffOptions(organizationId, tenancyId, null)).selected).not.toHaveProperty("evidenceDocuments");
  const hidden = await getOperatorWriteOffOptions(organizationId, paymentId, null);
  expect(hidden).toMatchObject({ unavailable: true, tenancies: [], charges: [], selected: null });
});
