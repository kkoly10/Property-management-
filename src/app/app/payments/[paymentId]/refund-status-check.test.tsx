import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import PaymentDetailPage from "./page";

const mocks = vi.hoisted(() => ({ workspace: vi.fn(), getUser: vi.fn(), rpc: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }), notFound: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: mocks.workspace }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser }, rpc: mocks.rpc }) }));

const uuid = (index: number) => `a1000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const actorId = uuid(1), organizationId = uuid(2), paymentId = uuid(3), refundId = uuid(4), journalId = uuid(5);
const path = `/api/v1/payments/${paymentId}/refunds/${refundId}/reconcile`;
const existing = { refundId, status: "requested", canCheckProviderStatus: true, amountMinor: 2500,
  reason: "Existing partial refund", requestedAt: "2026-12-01T12:00:00Z" };
const receipt = { paymentId, refundId, refundStatus: "succeeded", paymentStatus: "partially_refunded", correctiveJournalTransactionId: journalId };
const page = () => PaymentDetailPage({ params: Promise.resolve({ paymentId }) });
const button = () => screen.getByRole("button", { name: "Check Stripe status" });
const fetchCheck = vi.fn();
let refundRows: unknown[];

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetchCheck);
  refundRows = [existing];
  mocks.workspace.mockResolvedValue(organizationId);
  mocks.getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  mocks.rpc.mockImplementation(async (method: string) => ({ error: null, data: method === "get_payment_detail"
    ? { paymentId, organizationId, source: "provider", publicReference: "PAY-FIXTURE", currencyCode: "USD", status: "succeeded",
      amountMinor: 10000, version: 1, propertyName: "Fixture property", unitCode: "101", householdName: "Fixture household" }
    : method === "get_payment_refund_eligibility" ? { canRefund: false, refunds: refundRows } : {} }));
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("recovers only the exact already recorded refund after a fresh mount", async () => {
  refundRows.push({ ...existing, refundId: uuid(6), status: "succeeded" },
    { ...existing, refundId: uuid(7), status: "pending", canCheckProviderStatus: "true" },
    { ...existing, refundId: uuid(8), status: "pending", canCheckProviderStatus: undefined });
  const { container, rerender } = render(await page());
  expect(screen.getAllByRole("button", { name: "Check Stripe status" })).toHaveLength(1);
  const row = container.querySelector<HTMLElement>(`#payment-refund-${refundId}`)!;
  expect(within(row).getByRole("button", { name: "Check Stripe status" })).toBeEnabled();
  expect(fetchCheck).not.toHaveBeenCalled();

  fetchCheck.mockResolvedValueOnce(Response.json(receipt));
  fireEvent.click(button());
  expect(await within(row).findByRole("status")).toHaveTextContent("Stripe confirmed the refund succeeded.");
  expect(fetchCheck).toHaveBeenCalledExactlyOnceWith(path, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ organizationId, expectedActorId: actorId }), signal: expect.any(AbortSignal),
  });
  expect(mocks.refresh).toHaveBeenCalledOnce();

  refundRows = [{ ...existing, status: "succeeded", canCheckProviderStatus: false, correctiveJournalTransactionId: journalId }];
  rerender(await page());
  expect(within(row).getByRole("status")).toHaveTextContent("Stripe confirmed the refund succeeded.");
  expect(screen.queryByRole("button", { name: "Check Stripe status" })).not.toBeInTheDocument();
});

it("keeps an unconfirmed reservation in place and checks the same refund again", async () => {
  refundRows = [{ ...existing, status: "pending" }];
  fetchCheck.mockResolvedValueOnce(Response.json({ code: "REFUND_PROVIDER_OUTCOME_UNCONFIRMED", error: "Unconfirmed." }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ ...receipt, refundStatus: "pending", correctiveJournalTransactionId: null }, { status: 202 }));
  render(await page());
  fireEvent.click(button());
  expect(await screen.findByText(/The refund outcome is still unconfirmed/)).toHaveAttribute("role", "alert");
  expect(mocks.refresh).not.toHaveBeenCalled();
  fireEvent.click(button());
  expect(await screen.findByRole("status")).toHaveTextContent("Stripe confirmed the refund is still pending.");
  expect(button()).toBeEnabled();
  expect(mocks.refresh).toHaveBeenCalledOnce();
  expect(fetchCheck.mock.calls.map(([requested]) => requested)).toEqual([path, path]);
});

it.each([{ ...receipt, refundId: uuid(6) }, { ...receipt, paymentId: uuid(7) },
  { ...receipt, refundStatus: "pending", correctiveJournalTransactionId: null }])(
  "does not derive success from the wrong receipt or HTTP status (%j)", async (body) => {
    fetchCheck.mockResolvedValueOnce(Response.json(body));
    render(await page());
    fireEvent.click(button());
    expect(await screen.findByText(/The refund outcome is still unconfirmed/)).toHaveAttribute("role", "alert");
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(button()).toBeEnabled();
  },
);

it.each(["failed", "canceled"] as const)("shows a confirmed terminal %s refund in its own row", async (refundStatus) => {
  fetchCheck.mockResolvedValueOnce(Response.json({ ...receipt, refundStatus, correctiveJournalTransactionId: null }));
  render(await page());
  fireEvent.click(button());
  expect(await screen.findByRole("status")).toHaveTextContent(refundStatus);
  expect(mocks.refresh).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "Check Stripe status" })).not.toBeInTheDocument();
});

it("shows a scoped route refusal without changing the refund row", async () => {
  const error = "Reopen the payment in the verified workspace.";
  fetchCheck.mockResolvedValueOnce(Response.json({ error }, { status: 403 }));
  render(await page());
  fireEvent.click(button());
  expect(await screen.findByText(error)).toHaveAttribute("role", "alert");
  expect(button()).toBeEnabled();
  expect(mocks.refresh).not.toHaveBeenCalled();
});

it("ignores an old request after the exact verified actor or workspace changes", async () => {
  let finish!: (response: Response) => void;
  fetchCheck.mockReturnValueOnce(new Promise<Response>((resolve) => { finish = resolve; }));
  const { rerender } = render(await page());
  fireEvent.click(button());
  expect(screen.getByRole("button", { name: "Checking Stripe status…" })).toBeDisabled();

  mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: { message: "Sign in again" } });
  rerender(await page());
  expect(screen.queryByRole("button", { name: "Check Stripe status" })).not.toBeInTheDocument();
  expect(fetchCheck.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => finish(Response.json(receipt)));
  expect(mocks.refresh).not.toHaveBeenCalled();

  mocks.workspace.mockResolvedValue(uuid(9));
  rerender(await page());
  expect(screen.queryByRole("button", { name: "Check Stripe status" })).not.toBeInTheDocument();
  expect(fetchCheck).toHaveBeenCalledOnce();
});
