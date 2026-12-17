import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/v1/payments/[paymentId]/refunds/route";
import type { PaymentDetail } from "@/lib/data/finance";
import { RefundForm } from "./refund-form";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), workspace: vi.fn(), userRpc: vi.fn(), adminRpc: vi.fn(), from: vi.fn(),
  select: vi.fn(), eq: vi.fn(), readReservation: vi.fn(), stripeRefund: vi.fn(), refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: mocks.workspace }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({
  auth: { getUser: mocks.getUser }, rpc: mocks.userRpc, from: mocks.from,
}) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: mocks.adminRpc }) }));
vi.mock("stripe", () => ({ default: class { refunds = { create: mocks.stripeRefund }; } }));

const uuid = (value: number) => `c1000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const actorId = uuid(1), organizationId = uuid(2), paymentId = uuid(3), refundId = uuid(4), journalId = uuid(5);
const payment = { paymentId, organizationId, status: "succeeded", version: 1, currencyCode: "USD",
  amountMinor: 10000, refundableMinor: 10000, canRefund: true } as PaymentDetail;
const path = `/api/v1/payments/${paymentId}/refunds`;
const receipt = { paymentId, refundId, refundStatus: "requested", paymentStatus: "succeeded", correctiveJournalTransactionId: null };
const stripeContext = { organizationId, paymentId, refundId, amountMinor: 2500, providerAccountId: "acct_Fixture",
  providerChargeId: "ch_Fixture", providerRefundId: null, idempotencyKey: `crecy-provider-refund:${refundId}` };
const input = { organizationId, expectedActorId: actorId, amountMinor: 2500, reason: "Verified original partial refund",
  expectedStatus: "succeeded", expectedVersion: 1, idempotencyKey: uuid(6) };
const result = (data: unknown) => ({ data, error: null });
const fail = (code: string) => ({ data: null, error: { code, message: code } });
const invoke = (body = input) => POST(new Request(`http://localhost${path}`, { method: "POST", body: JSON.stringify(body) }),
  { params: Promise.resolve({ paymentId }) });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_nonsecret_fixture");
  mocks.getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  mocks.workspace.mockResolvedValue(organizationId);
  mocks.userRpc.mockImplementation((method: string) => {
    if (method === "get_payment_detail") return result({ paymentId, organizationId });
    if (method === "request_provider_refund") return result(receipt);
    throw new Error(`Unexpected user operation ${method}`);
  });
  mocks.adminRpc.mockImplementation((method: string) => {
    if (method === "get_provider_refund_context") return result(stripeContext);
    throw new Error(`Unexpected service operation ${method}`);
  });
  const lookup = { select: mocks.select, eq: mocks.eq, maybeSingle: mocks.readReservation };
  mocks.from.mockReturnValue(lookup);
  mocks.select.mockReturnValue(lookup);
  mocks.eq.mockReturnValue(lookup);
  mocks.readReservation.mockResolvedValue(result({ requested_at: new Date().toISOString() }));
});

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function reviewRefund() {
  fireEvent.change(screen.getByLabelText("Refund amount"), { target: { value: "25.00" } });
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: input.reason } });
  fireEvent.click(screen.getByRole("button", { name: "Review refund" }));
  expect(mocks.stripeRefund).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm refund" }));
}

it("recovers one accepted partial provider refund after confirmation failed, including after payment props change", async () => {
  const reservations = new Map<string, string>();
  const providerRefunds = new Map<string, string>();
  const requestedBodies: unknown[] = [];
  const responses: number[] = [];
  const completedRefunds = new Set<string>();
  mocks.userRpc.mockImplementation((method: string, args: { p_idempotency_key: string }) => {
    if (method === "get_payment_detail") return result({ paymentId, organizationId });
    if (method !== "request_provider_refund") throw new Error(`Unexpected user operation ${method}`);
    requestedBodies.push(args);
    const id = reservations.get(args.p_idempotency_key) ?? uuid(4 + reservations.size);
    reservations.set(args.p_idempotency_key, id);
    return result({ ...receipt, refundId: id });
  });
  mocks.adminRpc.mockImplementation((method: string, args: { p_refund_id: string; p_provider_refund_id: string }) => {
    if (method === "get_provider_refund_context") return result({ ...stripeContext, refundId: args.p_refund_id,
      idempotencyKey: `crecy-provider-refund:${args.p_refund_id}` });
    if (method !== "complete_provider_refund") throw new Error(`Unexpected service operation ${method}`);
    if (responses.length === 0) return fail("CONNECTION_INTERRUPTED");
    expect(args.p_provider_refund_id).toBe("re_Fixture1");
    completedRefunds.add(args.p_refund_id);
    return result({ ...receipt, refundId: args.p_refund_id, refundStatus: "succeeded", paymentStatus: "partially_refunded",
      correctiveJournalTransactionId: journalId });
  });
  mocks.stripeRefund.mockImplementation((_params, options: { idempotencyKey: string }) => {
    const id = providerRefunds.get(options.idempotencyKey) ?? `re_Fixture${providerRefunds.size + 1}`;
    providerRefunds.set(options.idempotencyKey, id);
    return { id, status: "succeeded", created: Math.floor(Date.now() / 1000) };
  });
  const fetch = vi.fn(async (route: string, init: RequestInit) => {
    const response = await POST(new Request(`http://localhost${route}`, init), { params: Promise.resolve({ paymentId }) });
    responses.push(response.status);
    return response;
  });
  vi.stubGlobal("fetch", fetch);
  const { rerender } = render(<RefundForm payment={payment} actorId={actorId} disabled={false} />);
  reviewRefund();
  await screen.findByText("Refund outcome unconfirmed");
  expect(screen.getByText(/Crecy has not confirmed the refund outcome/)).toBeVisible();
  expect(reservations.size).toBe(1);
  expect(providerRefunds.size).toBe(1);
  expect(completedRefunds.size).toBe(0);
  expect(screen.getByLabelText("Refund amount")).toBeDisabled();

  const refreshed = { ...payment, status: "partially_refunded", version: 2, refundableMinor: 0, canRefund: false };
  rerender(<RefundForm payment={refreshed} actorId={uuid(7)} disabled={false} />);
  expect(screen.getByText("Refund review unavailable")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Retry refund confirmation" })).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(1);
  rerender(<RefundForm payment={refreshed} actorId={actorId} disabled={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Retry refund confirmation" }));
  await screen.findByText("Refund completed");

  expect(responses).toEqual([503, 200]);
  expect(fetch.mock.calls[1]).toEqual(fetch.mock.calls[0]);
  expect(requestedBodies[1]).toEqual(requestedBodies[0]);
  expect(requestedBodies[0]).toMatchObject({ p_amount_minor: 2500, p_expected_version: 1, p_expected_status: "succeeded" });
  expect(mocks.stripeRefund.mock.calls[1]).toEqual(mocks.stripeRefund.mock.calls[0]);
  expect([...reservations.values()]).toEqual([refundId]);
  expect([...providerRefunds.values()]).toEqual(["re_Fixture1"]);
  expect([...completedRefunds]).toEqual([refundId]);
  expect(mocks.from).toHaveBeenCalledWith("payment_refunds");
  expect(mocks.select).toHaveBeenCalledWith("requested_at");
  expect(mocks.eq.mock.calls.slice(0, 4)).toEqual([["organization_id", organizationId], ["payment_id", paymentId],
    ["id", refundId], ["created_by", actorId]]);
});

it("uses the existing pending receipt without sending a provider create request", async () => {
  mocks.userRpc.mockResolvedValueOnce(result({ paymentId, organizationId })).mockResolvedValueOnce(result({ ...receipt, refundStatus: "pending" }));
  expect((await invoke()).status).toBe(202);
  expect(mocks.adminRpc).not.toHaveBeenCalled();
  expect(mocks.stripeRefund).not.toHaveBeenCalled();
});

it.each(["old", "missing", "invalid", "future"])("requires reconciliation for a %s timestamp without contacting Stripe", async (age) => {
  const timestamps: Record<string, unknown> = { old: { requested_at: new Date(Date.now() - 86400000).toISOString() },
    missing: null, invalid: { requested_at: "invalid" }, future: { requested_at: new Date(Date.now() + 60000).toISOString() } };
  mocks.readReservation.mockResolvedValue(result(timestamps[age]));
  const response = await invoke();
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ code: "REFUND_RECONCILIATION_REQUIRED", paymentId, refundId });
  expect(mocks.stripeRefund).not.toHaveBeenCalled();
});

it("links to the recorded refund and keeps submission closed when reconciliation is required", async () => {
  mocks.readReservation.mockResolvedValue(result({ requested_at: new Date(Date.now() - 86400000).toISOString() }));
  vi.stubGlobal("fetch", (route: string, init: RequestInit) =>
    POST(new Request(`http://localhost${route}`, init), { params: Promise.resolve({ paymentId }) }));
  render(<RefundForm payment={payment} actorId={actorId} disabled={false} />);
  reviewRefund();
  await screen.findByText("Refund needs reconciliation");
  expect(screen.getByRole("link", { name: "View recorded refund" })).toHaveAttribute("href", `#payment-refund-${refundId}`);
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Refund amount")).toBeDisabled();
  expect(mocks.stripeRefund).not.toHaveBeenCalled();
});

it("keeps a definitive provider decline unconfirmed until its exact failure is recorded", async () => {
  mocks.stripeRefund.mockRejectedValue({ type: "StripeCardError", code: "card_declined", message: "fixture provider decline" });
  const failed = { ...receipt, refundStatus: "failed", failureCode: "card_declined" };
  mocks.adminRpc.mockResolvedValueOnce(result(stripeContext)).mockResolvedValueOnce(fail("CONNECTION_INTERRUPTED"))
    .mockResolvedValueOnce(result(stripeContext)).mockResolvedValueOnce(result(failed));
  const uncertain = await invoke();
  expect(uncertain.status).toBe(503);
  expect(await uncertain.json()).toMatchObject({ code: "REFUND_CONFIRMATION_PENDING" });
  const definitive = await invoke();
  expect(definitive.status).toBe(422);
  expect(await definitive.json()).toEqual({ code: "card_declined", error: "Stripe rejected this refund.", paymentId, refundId, refundStatus: "failed" });
});

it("denies a switched actor, workspace or mismatched payment before reserving an operation", async () => {
  expect((await invoke({ ...input, expectedActorId: uuid(7) })).status).toBe(409);
  mocks.workspace.mockResolvedValueOnce(uuid(8));
  expect((await invoke()).status).toBe(409);
  mocks.userRpc.mockResolvedValueOnce(result({ paymentId: uuid(9), organizationId }));
  expect((await invoke()).status).toBe(404);
  expect(mocks.userRpc.mock.calls.map(([method]) => method)).toEqual(["get_payment_detail"]);
  expect(mocks.adminRpc).not.toHaveBeenCalled();
  expect(mocks.stripeRefund).not.toHaveBeenCalled();
});
