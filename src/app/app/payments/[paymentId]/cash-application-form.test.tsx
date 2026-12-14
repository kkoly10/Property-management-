import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PaymentDetail } from "@/lib/data/finance";
import { cashApplicationActorHeader } from "@/lib/validation/finance";
import { CashApplicationForm } from "./cash-application-form";
import PaymentDetailPage from "./page";

const { refresh, getPaymentDetail, activeOrganization, getUser } = vi.hoisted(() => ({
  refresh: vi.fn(), getPaymentDetail: vi.fn(), activeOrganization: vi.fn(), getUser: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/lib/data/finance", () => ({ getPaymentDetail }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: activeOrganization }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser } }) }));

const uuid = (n: number) => `99500000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const actorId = uuid(1);
const organizationId = uuid(2);
const paymentId = uuid(3);
const chargeId = uuid(4);
const applicationId = uuid(5);
const reversalId = uuid(6);
const targets = [{ chargeId, description: "Scheduled rent", availableMinor: 1000 }];
const payment: PaymentDetail = {
  paymentId, organizationId, version: 1, publicReference: "PAY-SYNTHETIC", propertyName: "Property", unitCode: "Unit",
  source: "provider", status: "succeeded", currencyCode: "USD", amountMinor: 1000, reason: null,
  receivedAt: "2026-12-11T00:00:00Z", receiptDocumentId: uuid(7), journalTransactionId: uuid(8), canCorrect: false, canRefund: true,
  refundableMinor: 1000, unappliedMinor: 1000, unappliedTargets: targets, allocations: [], eligibleCharges: [],
  refunds: [], disputes: [], settlements: [], attempts: [], corrections: [],
};
const applied: PaymentDetail = { ...payment, version: 2, unappliedMinor: 0, unappliedTargets: [],
  reversibleCashApplications: [{ journalId: applicationId, amountMinor: 1000, postedAt: "2026-12-12T00:00:00Z", reason: "Reviewed rent" }] };
const giveReceipt = (patch = {}, status = 201) => new Response(JSON.stringify({ paymentId, action: "apply",
  journalTransactionId: applicationId, amountMinor: 1000, unappliedMinor: 0, version: 2, ...patch }), { status });
const retryButton = () => screen.getByRole("button", { name: "Retry the same allocation change" });

function enterApplicationFields() {
  fireEvent.change(screen.getByLabelText("Charge"), { target: { value: chargeId } });
  fireEvent.change(screen.getByLabelText("Amount (USD)"), { target: { value: "10.00" } });
  fireEvent.change(screen.getByLabelText("Reason", { selector: "#cash-reason" }), { target: { value: "Reviewed rent" } });
}

function enterApplication() {
  enterApplicationFields();
  fireEvent.click(screen.getByRole("button", { name: "Apply payment" }));
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("recovers the original allocation after the available cash reaches zero and verifies the receipt", async () => {
  const transport = vi.fn().mockResolvedValueOnce(new Response("lost receipt", { status: 502 }))
    .mockResolvedValueOnce(giveReceipt({ amountMinor: 999 })).mockResolvedValueOnce(giveReceipt());
  vi.stubGlobal("fetch", transport);
  const { rerender } = render(<CashApplicationForm payment={payment} actorId={actorId} />);
  enterApplication();
  await screen.findByText("Allocation outcome unconfirmed");
  expect(screen.getByRole("button", { name: "Apply payment" })).toBeDisabled();
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  expect(refresh).not.toHaveBeenCalled();

  rerender(<CashApplicationForm payment={applied} actorId={uuid(99)} />);
  expect(retryButton()).toBeDisabled();
  rerender(<CashApplicationForm payment={{ ...applied, organizationId: uuid(99) }} actorId={actorId} />);
  expect(retryButton()).toBeDisabled();
  expect(transport).toHaveBeenCalledTimes(1);
  rerender(<CashApplicationForm payment={applied} actorId={actorId} />);
  expect(screen.getByText("$0.00 available to apply.")).toBeInTheDocument();
  fireEvent.click(retryButton());
  await waitFor(() => expect(retryButton()).toBeEnabled());
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(retryButton());
  expect(await screen.findByRole("status")).toHaveTextContent(applicationId);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(transport).toHaveBeenCalledTimes(3);
  expect(transport.mock.calls[1]).toEqual(transport.mock.calls[0]);
  expect(transport.mock.calls[2]).toEqual(transport.mock.calls[0]);
  const [href, request] = transport.mock.calls[0];
  expect(href).toBe(`/api/v1/payments/${paymentId}/unapplied-cash`);
  expect(request.headers[cashApplicationActorHeader]).toBe(actorId);
  expect(JSON.parse(request.body)).toEqual({ organizationId, expectedVersion: 1, operationKey: expect.any(String),
    reason: "Reviewed rent", action: "apply", allocations: [{ chargeId, amountMinor: 1000 }] });
});

it("retains the original correction after the application disappears and throws during confirmation", async () => {
  const transport = vi.fn().mockRejectedValueOnce(new Error("connection closed"))
    .mockResolvedValueOnce(giveReceipt({ action: "reverse", journalTransactionId: reversalId, unappliedMinor: 1000, version: 3 }));
  vi.stubGlobal("fetch", transport);
  const { rerender } = render(<CashApplicationForm payment={applied} actorId={actorId} />);
  fireEvent.change(screen.getByLabelText("Application to reverse"), { target: { value: applicationId } });
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Correct selected rent" } });
  fireEvent.click(screen.getByRole("button", { name: "Reverse application" }));
  await screen.findByText("Retry the original $10.00 reversal to recover its result.");
  rerender(<CashApplicationForm payment={{ ...payment, version: 3 }} actorId={actorId} />);
  fireEvent.click(retryButton());
  expect(await screen.findByRole("status")).toHaveTextContent(reversalId);
  expect(transport.mock.calls[1]).toEqual(transport.mock.calls[0]);
  expect(JSON.parse(transport.mock.calls[0][1].body)).toEqual({ organizationId, expectedVersion: 2,
    operationKey: expect.any(String), action: "reverse", applicationJournalId: applicationId, reason: "Correct selected rent" });
});

it("shows a known first rejection and allows a reviewed change", async () => {
  const rejection = Response.json({ code: "CASH_APPLICATION_REJECTED", error: "The selected charge changed." }, { status: 409 });
  const transport = vi.fn().mockResolvedValueOnce(rejection).mockResolvedValueOnce(giveReceipt());
  vi.stubGlobal("fetch", transport);
  render(<CashApplicationForm payment={payment} actorId={actorId} />);
  enterApplication();
  expect(await screen.findByRole("alert")).toHaveTextContent("The selected charge changed.");
  expect(screen.queryByRole("button", { name: "Retry the same allocation change" })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Reviewed changed scope" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply payment" }));
  expect(await screen.findByRole("status")).toHaveTextContent(applicationId);
  expect(JSON.parse(transport.mock.calls[0][1].body).operationKey).not.toBe(JSON.parse(transport.mock.calls[1][1].body).operationKey);
});


it("keeps exact recovery mounted on the payment detail page when current posting controls disappear", async () => {
  let resolveFirstResponse!: (response: Response) => void;
  const firstResponse = new Promise<Response>((resolve) => { resolveFirstResponse = resolve; });
  const transport = vi.fn().mockReturnValueOnce(firstResponse).mockResolvedValueOnce(giveReceipt());
  vi.stubGlobal("fetch", transport);
  activeOrganization.mockResolvedValue(organizationId);
  getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  const blocked = { ...applied, version: 3, reversibleCashApplications: [], canRefund: false };
  const params = { params: Promise.resolve({ paymentId }) };
  const page = (detail: PaymentDetail) => {
    getPaymentDetail.mockResolvedValueOnce({ mode: "ready", payment: detail });
    return PaymentDetailPage(params);
  };
  const { rerender } = render(await page(blocked));
  expect(screen.queryByText("Unapplied payment")).not.toBeInTheDocument();
  rerender(await page(payment));
  enterApplication();
  rerender(await page(blocked));
  expect(getPaymentDetail).toHaveBeenLastCalledWith(organizationId, paymentId);
  expect(screen.getByText("Checking the allocation outcome…")).toBeInTheDocument();
  expect(screen.queryByLabelText("Application to reverse")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Apply payment" })).not.toBeInTheDocument();
  resolveFirstResponse(new Response("lost receipt", { status: 502 }));
  await screen.findByText("Allocation outcome unconfirmed");
  fireEvent.click(retryButton());
  expect(await screen.findByRole("status")).toHaveTextContent(applicationId);
  expect(transport).toHaveBeenCalledTimes(2);
  expect(transport.mock.calls[1]).toEqual(transport.mock.calls[0]);
  expect(screen.queryByLabelText("Action", { exact: true })).not.toBeInTheDocument();
});

it("clears unsent fields when the current payment version or operator changes", () => {
  const transport = vi.fn();
  vi.stubGlobal("fetch", transport);
  const { rerender } = render(<CashApplicationForm payment={payment} actorId={actorId} />);
  enterApplicationFields();
  expect(screen.getByRole("button", { name: "Apply payment" })).toBeEnabled();
  const current = { ...payment, version: 2 };
  rerender(<CashApplicationForm payment={current} actorId={actorId} />);
  expect(screen.getByLabelText("Charge")).toHaveValue("");
  expect(screen.getByLabelText("Reason")).toHaveValue("");
  expect(screen.getByRole("button", { name: "Apply payment" })).toBeDisabled();

  enterApplicationFields();
  rerender(<CashApplicationForm payment={current} actorId={uuid(99)} />);
  expect(screen.getByLabelText("Amount (USD)")).toHaveValue("");
  expect(screen.getByRole("button", { name: "Apply payment" })).toBeDisabled();
  expect(transport).not.toHaveBeenCalled();
});
