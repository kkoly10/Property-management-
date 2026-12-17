import { beforeEach, expect, it, vi } from "vitest";

const { getUser, getActiveOrganizationId, adminRpc, inspectRefund } = vi.hoisted(() => ({
  getUser: vi.fn(), getActiveOrganizationId: vi.fn(), adminRpc: vi.fn(), inspectRefund: vi.fn(),
}));

vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser } }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: adminRpc }) }));
vi.mock("@/lib/stripe/connect", () => ({ inspectExistingDirectChargeRefund: inspectRefund }));

import { POST } from "./route";

const organizationId = "182db20d-cf65-4e07-b3a5-9e1687b4d0cb";
const actorId = "239fa828-04e8-4e35-b126-43e0c5d5f424";
const paymentId = "31f5bca2-fb2b-4f9a-a316-8e003e6f87f8";
const refundId = "4c8ec9cc-1ce0-4164-9b81-da9836504fa5";
const unrelatedId = "52bb7148-7eca-42e5-a71b-eeb93bbb76f1";
const receipt = {
  paymentId, refundId, refundStatus: "succeeded", paymentStatus: "partially_refunded",
  correctiveJournalTransactionId: "6fcd5df3-c520-42ac-950a-2e523889d620", failureCode: null,
};
const binding = { providerAccountId: "acct_operator", providerChargeId: "ch_original", providerRefundId: null };
const unresolved = {
  organizationId, actorUserId: actorId, paymentId, refundId, refundStatus: "requested",
  amountMinor: 2500, currencyCode: "CAD", ...binding,
};
const scope = { p_organization_id: organizationId, p_payment_id: paymentId, p_refund_id: refundId, p_actor_user_id: actorId };
const provider = {
  providerRefundId: "re_recorded", providerStatus: "succeeded", failureCode: null,
  failureDetail: null, providerCreatedAt: "2026-12-01T18:00:00.000Z",
};

function reconcile(body: object = { organizationId, expectedActorId: actorId }, origin = "https://app.crecyos.com") {
  return POST(new Request(`https://app.crecyos.com/api/v1/payments/${paymentId}/refunds/${refundId}/reconcile`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ paymentId, refundId }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  getActiveOrganizationId.mockResolvedValue(organizationId);
  inspectRefund.mockResolvedValue(provider);
});

it("checks the exact reservation without using an old browser key and records the provider result once", async () => {
  adminRpc.mockResolvedValueOnce({ data: unresolved, error: null }).mockResolvedValueOnce({ data: receipt, error: null });

  const response = await reconcile();

  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await response.json()).toEqual(receipt);
  expect(inspectRefund).toHaveBeenCalledExactlyOnceWith({
    organizationId, paymentId, refundId, amountMinor: 2500, currencyCode: "CAD", ...binding,
  });
  expect(adminRpc.mock.calls).toEqual([
    ["get_provider_refund_reconciliation_context", scope],
    ["reconcile_existing_provider_refund", {
      ...scope, p_provider_account_id: binding.providerAccountId, p_provider_charge_id: binding.providerChargeId,
      p_provider_refund_id: provider.providerRefundId, p_provider_status: "succeeded",
      p_failure_code: null, p_failure_detail: null, p_provider_created_at: provider.providerCreatedAt,
    }],
  ]);
});

it("returns an existing terminal receipt without contacting Stripe or exposing its binding", async () => {
  adminRpc.mockResolvedValueOnce({ data: { ...receipt, ...binding, organizationId, actorUserId: actorId }, error: null });

  const response = await reconcile();

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(receipt);
  expect(inspectRefund).not.toHaveBeenCalled();
  expect(adminRpc).toHaveBeenCalledExactlyOnceWith("get_provider_refund_reconciliation_context", scope);
});

it("returns a confirmed pending receipt for the existing Stripe refund", async () => {
  const pending = { ...receipt, refundStatus: "pending", paymentStatus: "succeeded", correctiveJournalTransactionId: null };
  adminRpc.mockResolvedValueOnce({ data: { ...unresolved, refundStatus: "pending", providerRefundId: provider.providerRefundId }, error: null })
    .mockResolvedValueOnce({ data: pending, error: null });
  inspectRefund.mockResolvedValueOnce({ ...provider, providerStatus: "pending" });

  const response = await reconcile();

  expect(response.status).toBe(202);
  expect(await response.json()).toEqual(pending);
  expect(inspectRefund).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ providerRefundId: provider.providerRefundId }));
});

it("records a verified provider failure even when the provider omits a failure code", async () => {
  const failed = { ...receipt, refundStatus: "failed", paymentStatus: "succeeded", correctiveJournalTransactionId: null,
    failureCode: "provider_refund_failed" };
  adminRpc.mockResolvedValueOnce({ data: unresolved, error: null }).mockResolvedValueOnce({ data: failed, error: null });
  inspectRefund.mockResolvedValueOnce({ ...provider, providerStatus: "failed" });

  const response = await reconcile();

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(failed);
  expect(adminRpc).toHaveBeenLastCalledWith("reconcile_existing_provider_refund", expect.objectContaining({
    p_provider_status: "failed", p_failure_code: "provider_refund_failed",
  }));
});

it("rejects a switched account or workspace before looking up a refund", async () => {
  expect((await reconcile({ organizationId, expectedActorId: unrelatedId })).status).toBe(409);
  getActiveOrganizationId.mockResolvedValueOnce(unrelatedId);
  expect((await reconcile()).status).toBe(409);
  expect(adminRpc).not.toHaveBeenCalled();
  expect(inspectRefund).not.toHaveBeenCalled();
});

it("rejects a foreign origin and caller-supplied provider references before inspecting Stripe", async () => {
  expect((await reconcile({ organizationId, expectedActorId: actorId }, "https://outside.invalid")).status).toBe(403);
  expect((await reconcile({ organizationId, expectedActorId: actorId, providerRefundId: provider.providerRefundId })).status).toBe(400);
  expect(getUser).not.toHaveBeenCalled();
  expect(adminRpc).not.toHaveBeenCalled();
  expect(inspectRefund).not.toHaveBeenCalled();
});

it("denies a foreign or unauthorized refund context before inspecting Stripe", async () => {
  adminRpc.mockResolvedValueOnce({ data: null, error: { code: "42501" } })
    .mockResolvedValueOnce({ data: { ...unresolved, paymentId: unrelatedId }, error: null });
  expect((await reconcile()).status).toBe(403);
  expect((await reconcile()).status).toBe(503);
  expect(inspectRefund).not.toHaveBeenCalled();
});

it("leaves the reservation unresolved when Stripe has no safe matching refund", async () => {
  adminRpc.mockResolvedValueOnce({ data: unresolved, error: null });
  inspectRefund.mockResolvedValueOnce(null);

  const response = await reconcile();

  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ code: "REFUND_PROVIDER_OUTCOME_UNCONFIRMED" });
  expect(adminRpc).toHaveBeenCalledExactlyOnceWith("get_provider_refund_reconciliation_context", scope);
});

it("reports rechecked authority lost after the provider read without returning a receipt", async () => {
  adminRpc.mockResolvedValueOnce({ data: unresolved, error: null }).mockResolvedValueOnce({ data: null, error: { code: "42501" } });
  const response = await reconcile();
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ code: "REFUND_SCOPE_DENIED" });
});
