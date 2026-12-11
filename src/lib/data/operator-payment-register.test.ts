import { beforeEach, expect, it, vi } from "vitest";
import { getManualPaymentOptions, getOperatorPaymentWorkspace } from "./finance";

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
  expect(rpc.mock.calls.some(([name]) => name === "get_operator_payment_summary")).toBe(false);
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

it("isolates the manual-entry form read from unavailable finance summaries", async () => {
  rpc.mockResolvedValue({ data: { tenancies: [] } });
  await expect(getManualPaymentOptions(organizationId)).resolves.toEqual({ mode: "ready", options: [] });
  expect(rpc.mock.calls).toEqual([["get_manual_payment_options", { p_organization_id: organizationId }]]);
});
