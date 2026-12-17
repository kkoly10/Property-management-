import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inspectExistingDirectChargeRefund, StripeConnectConfigurationError } from "@/lib/stripe/connect";

const { retrieve, list } = vi.hoisted(() => ({ retrieve: vi.fn(), list: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("stripe", () => ({ default: class { refunds = { retrieve, list }; } }));

const input = {
  organizationId: "10000000-0000-4000-8000-000000000001",
  paymentId: "20000000-0000-4000-8000-000000000002",
  refundId: "30000000-0000-4000-8000-000000000003",
  amountMinor: 15000,
  currencyCode: "USD",
  providerAccountId: "acct_Fixture",
  providerChargeId: "ch_Fixture",
  providerRefundId: null,
};
const known = { ...input, providerRefundId: "re_Fixture" };
const options = { stripeAccount: input.providerAccountId, timeout: 5_000, maxNetworkRetries: 0 };
const refund = {
  object: "refund",
  id: known.providerRefundId,
  charge: input.providerChargeId,
  amount: input.amountMinor,
  currency: "usd",
  metadata: {
    crecy_organization_id: input.organizationId,
    crecy_payment_id: input.paymentId,
    crecy_refund_id: input.refundId,
  },
  status: "succeeded",
  created: 1_780_000_000,
};
const matched = {
  providerRefundId: refund.id,
  providerStatus: "succeeded",
  providerCreatedAt: "2026-05-28T20:26:40.000Z",
  failureCode: null,
  failureDetail: null,
};

describe("inspectExistingDirectChargeRefund", () => {
  beforeEach(() => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_synthetic_fixture");
    retrieve.mockReset();
    list.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("retrieves the exact known refund on the connected account with a bounded request", async () => {
    retrieve.mockResolvedValue({ ...refund, charge: { id: input.providerChargeId } });
    await expect(inspectExistingDirectChargeRefund(known)).resolves.toEqual(matched);
    expect(retrieve).toHaveBeenCalledExactlyOnceWith(known.providerRefundId, {}, options);
    expect(list).not.toHaveBeenCalled();
  });

  it("never sends a provider request without a connected account and charge", async () => {
    await expect(inspectExistingDirectChargeRefund({ ...known, providerAccountId: "" })).resolves.toBeNull();
    await expect(inspectExistingDirectChargeRefund({ ...input, providerChargeId: "" })).resolves.toBeNull();
    expect(retrieve).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });

  it.each([
    { id: "re_Other" }, { charge: "ch_Other" }, { amount: 15001 }, { currency: "cad" },
    { metadata: { ...refund.metadata, crecy_organization_id: "other" } },
    { metadata: { ...refund.metadata, crecy_payment_id: "other" } },
    { metadata: { ...refund.metadata, crecy_refund_id: "other" } },
    { status: "unrecognized" }, { created: 1.5 }, { created: Number.MAX_SAFE_INTEGER },
  ])("does not accept or fall back from a mismatched or invalid known record %o", async (change) => {
    retrieve.mockResolvedValue({ ...refund, ...change });
    await expect(inspectExistingDirectChargeRefund(known)).resolves.toBeNull();
    expect(list).not.toHaveBeenCalled();
  });

  it("surfaces a normalized failed status and bounded failure reason", async () => {
    retrieve.mockResolvedValue({ ...refund, status: "canceled", failure_reason: "merchant_request" });
    await expect(inspectExistingDirectChargeRefund(known)).resolves.toEqual({
      ...matched, providerStatus: "failed", failureCode: "merchant_request", failureDetail: "Stripe refund failed: merchant_request",
    });
  });

  it("returns no match for an explicitly missing known ID and propagates transport and configuration errors", async () => {
    retrieve.mockRejectedValueOnce({ type: "StripeInvalidRequestError", code: "resource_missing", statusCode: 404 });
    await expect(inspectExistingDirectChargeRefund(known)).resolves.toBeNull();
    expect(list).not.toHaveBeenCalled();
    const offline = new Error("Provider response unavailable");
    retrieve.mockRejectedValueOnce(offline);
    await expect(inspectExistingDirectChargeRefund(known)).rejects.toBe(offline);
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    await expect(inspectExistingDirectChargeRefund(input)).rejects.toBeInstanceOf(StripeConnectConfigurationError);
    expect(list).not.toHaveBeenCalled();
  });

  it("reads the remaining charge-scoped page before returning a unique match", async () => {
    const other = { ...refund, id: "re_Other", metadata: null };
    list.mockResolvedValueOnce({ object: "list", data: [refund], has_more: true })
      .mockResolvedValueOnce({ object: "list", data: [other], has_more: false });
    await expect(inspectExistingDirectChargeRefund(input)).resolves.toEqual(matched);
    expect(list).toHaveBeenNthCalledWith(1, { charge: input.providerChargeId, limit: 100, starting_after: undefined }, options);
    expect(list).toHaveBeenNthCalledWith(2, { charge: input.providerChargeId, limit: 100, starting_after: refund.id }, options);
    expect(list).toHaveBeenCalledTimes(2);
    expect(retrieve).not.toHaveBeenCalled();
  });

  it.each([
    { object: "list", data: [{ ...refund, id: "re_SecondMatch" }], has_more: false },
    { object: "list", data: [refund], has_more: true },
    { object: "list", data: [], has_more: true },
    { object: "list", data: [{ ...refund, id: null }], has_more: false },
    { object: "list", data: [], has_more: "false" },
  ])("withholds a partial match on an ambiguous or malformed next page %o", async (page) => {
    list.mockResolvedValueOnce({ object: "list", data: [refund], has_more: true }).mockResolvedValueOnce(page);
    await expect(inspectExistingDirectChargeRefund(input)).resolves.toBeNull();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("stops after four pages and leaves an early match unresolved when more pages remain", async () => {
    list.mockResolvedValueOnce({ object: "list", data: [refund], has_more: true });
    for (const id of ["re_Page2", "re_Page3", "re_Page4"]) {
      list.mockResolvedValueOnce({ object: "list", data: [{ ...refund, id, metadata: null }], has_more: true });
    }
    await expect(inspectExistingDirectChargeRefund(input)).resolves.toBeNull();
    expect(list).toHaveBeenCalledTimes(4);
  });

  it("propagates transport failure even after finding a candidate on an earlier page", async () => {
    const offline = new Error("Provider response unavailable");
    list.mockResolvedValueOnce({ object: "list", data: [refund], has_more: true }).mockRejectedValueOnce(offline);
    await expect(inspectExistingDirectChargeRefund(input)).rejects.toBe(offline);
    expect(list).toHaveBeenCalledTimes(2);
  });
});
