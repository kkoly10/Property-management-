import { afterEach, expect, it, vi } from "vitest";

const { getUser, selectWorkspace, adminRpc, list, retrieve, create, cancel } = vi.hoisted(() => ({
  getUser: vi.fn(), selectWorkspace: vi.fn(), adminRpc: vi.fn(),
  list: vi.fn(), retrieve: vi.fn(), create: vi.fn(), cancel: vi.fn(),
}));

vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: selectWorkspace }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser } }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: adminRpc }) }));
vi.mock("stripe", () => ({ default: class {
  refunds = { list, retrieve, create, cancel };
} }));

import { POST } from "./route";

afterEach(() => vi.unstubAllEnvs());

it("recovers a previously submitted partial refund from Stripe and replays the local receipt after reload", async () => {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_synthetic_refund_recovery_fixture");
  const organizationId = "489dfba9-e514-42c3-9f11-38fd23be6099";
  const actorId = "c1570b37-e855-4478-83db-5170881dd81f";
  const paymentId = "59fee9d5-d4ed-4a4d-9a2e-ca645701340a";
  const refundId = "1fde3741-5f4a-4f42-acce-88d336a67590";
  const providerAccountId = "acct_recordedOperator";
  const providerChargeId = "ch_recordedCharge";
  const providerRefundId = "re_recordedRefund";
  const caller = { organizationId, actorUserId: actorId, paymentId, refundId };
  const receipt = { paymentId, refundId, refundStatus: "succeeded", paymentStatus: "partially_refunded",
    correctiveJournalTransactionId: "dcebda78-1130-438a-9f50-506a62435f4e", failureCode: null };
  const createdAt = "2026-12-04T14:00:00.000Z";
  getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  selectWorkspace.mockResolvedValue(organizationId);
  list.mockResolvedValue({ object: "list", has_more: false, data: [{
    id: providerRefundId, object: "refund", charge: providerChargeId, amount: 2500, currency: "cad", status: "succeeded",
    created: Date.parse(createdAt) / 1000,
    metadata: { crecy_organization_id: organizationId, crecy_payment_id: paymentId, crecy_refund_id: refundId },
  }] });
  adminRpc.mockResolvedValueOnce({ data: { ...caller, refundStatus: "requested", amountMinor: 2500, currencyCode: "CAD",
    providerAccountId, providerChargeId, providerRefundId: null }, error: null })
    .mockResolvedValueOnce({ data: receipt, error: null })
    .mockResolvedValueOnce({ data: { ...caller, ...receipt }, error: null });

  const check = () => POST(new Request(`https://app.crecyos.com/api/v1/payments/${paymentId}/refunds/${refundId}/reconcile`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: "https://app.crecyos.com" },
    body: JSON.stringify({ organizationId, expectedActorId: actorId }),
  }), { params: Promise.resolve({ paymentId, refundId }) });

  for (const result of [await check(), await check()]) {
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual(receipt);
  }
  expect(list).toHaveBeenCalledExactlyOnceWith({ charge: providerChargeId, limit: 100, starting_after: undefined },
    { stripeAccount: providerAccountId, timeout: 5_000, maxNetworkRetries: 0 });
  expect(adminRpc.mock.calls.filter(([command]) => command === "reconcile_existing_provider_refund")).toEqual([
    ["reconcile_existing_provider_refund", expect.objectContaining({
      p_refund_id: refundId, p_provider_refund_id: providerRefundId, p_provider_created_at: createdAt,
    })],
  ]);
  expect(retrieve).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
});
