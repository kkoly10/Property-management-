import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ManualPaymentOption } from "@/lib/data/finance";
import { ManualPaymentForm } from "./manual-payment-form";

const id = (number: number) => `90000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const option: ManualPaymentOption = { organizationId: id(1), tenancyId: id(2), currencyCode: "USD", propertyName: "Fixture court",
  unitCode: "101", householdName: "Former household", tenancyStatus: "closed", evidenceThresholdMinor: 2000,
  charges: [{ chargeId: id(3), description: "Fixture rent", dueDate: "2026-12-01", amountMinor: 10000, allocatedMinor: 0, remainingMinor: 10000 }],
  evidenceDocuments: [{ documentId: id(4), title: "Synthetic scanned evidence" }] };
const receipt = { paymentId: id(5), receiptDocumentId: id(6), publicReference: "PAY-RETAINED", reconciliationStatus: "unreconciled" };
const reason = "Partial check received after handback.";
const reviewProps = { options: [option], organizationId: option.organizationId, actorId: id(10), disabled: false };

function enterPayment() {
  const view = render(<ManualPaymentForm {...reviewProps} />);
  fireEvent.change(screen.getByLabelText("Amount (USD)"), { target: { value: "25.00" } });
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: reason } });
  fireEvent.change(screen.getByLabelText("Scanned-clean evidence"), { target: { value: id(4) } });
  fireEvent.change(screen.getByLabelText("Apply"), { target: { value: "25.00" } });
  return view;
}

function reviewedPayment() {
  const view = enterPayment();
  fireEvent.click(screen.getByRole("button", { name: "Review payment" }));
  expect(screen.getByText("Final review")).toBeVisible();
  return view;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("requires a rendered review before confirmation even with two synchronous submit events", async () => {
  const submit = vi.fn().mockResolvedValue(new Response(JSON.stringify(receipt), { status: 201 }));
  vi.stubGlobal("fetch", submit);
  enterPayment();
  const form = screen.getByRole("button", { name: "Review payment" }).closest("form")!;
  act(() => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(submit).not.toHaveBeenCalled();
  expect(screen.getByText("Final review")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and record payment" }));
  expect(await screen.findByRole("link", { name: "Open receipt" })).toBeVisible();
  expect(submit).toHaveBeenCalledTimes(1);
});

it("locks a reviewed payment through a gateway loss and retries the exact partial payment and key", async () => {
  let finishFirst!: (response: Response) => void;
  const submit = vi.fn().mockImplementationOnce(() => new Promise<Response>((resolve) => { finishFirst = resolve; }))
    .mockResolvedValueOnce(new Response(JSON.stringify(receipt), { status: 201 }));
  vi.stubGlobal("fetch", submit);
  reviewedPayment();
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and record payment" }));
  expect(screen.getByLabelText("Amount (USD)")).toBeDisabled();
  expect(screen.getByLabelText("Reason")).toBeDisabled();
  await act(async () => finishFirst(new Response(JSON.stringify({ error: "Gateway response lost" }), { status: 502 })));
  expect(screen.getByText("Payment outcome unconfirmed")).toBeVisible();
  expect(screen.queryByText("Payment stopped")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Scanned-clean evidence")).toBeDisabled();
  expect(screen.getByLabelText("Apply")).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Retry payment confirmation" }));
  expect(await screen.findByRole("link", { name: "Open receipt" })).toHaveAttribute("href", `/receipts/${receipt.receiptDocumentId}?from=operator`);
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit.mock.calls[0]).toEqual(submit.mock.calls[1]);
  const [path, request] = submit.mock.calls[0];
  expect(path).toBe("/api/v1/manual-payments");
  expect(request.headers["x-crecy-expected-actor-id"]).toBe(reviewProps.actorId);
  expect(JSON.parse(request.body)).toEqual({ organizationId: option.organizationId, tenancyId: option.tenancyId, source: "check",
    amountMinor: 2500, currencyCode: "USD", receivedAt: expect.any(String), reason, evidenceDocumentId: id(4),
    allocations: [{ chargeId: id(3), amountMinor: 2500 }] });
});

it("freezes the actor and bytes at Final review and retains the same confirmation after switching back", async () => {
  const changed = "The signed-in account or workspace changed. Return to the original account and workspace to continue.";
  const away = () => new Response(JSON.stringify({ code: "REVIEW_SCOPE_CHANGED", error: changed }), { status: 409 });
  const submit = vi.fn().mockResolvedValueOnce(away())
    .mockResolvedValueOnce(new Response("", { status: 502 }))
    .mockResolvedValueOnce(away())
    .mockResolvedValueOnce(new Response(JSON.stringify(receipt), { status: 201 }));
  vi.stubGlobal("fetch", submit);
  const view = reviewedPayment();
  view.rerender(<ManualPaymentForm {...reviewProps} actorId={id(11)} />);
  fireEvent.click(screen.getByRole("button", { name: "Confirm and record payment" }));
  expect(submit).not.toHaveBeenCalled();
  expect(screen.getByText("Return to the original account and workspace to continue.")).toBeVisible();
  view.rerender(<ManualPaymentForm {...reviewProps} />);
  fireEvent.click(screen.getByRole("button", { name: "Confirm and record payment" }));
  expect(await screen.findByText(changed)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and record payment" }));
  await screen.findByText("Payment outcome unconfirmed");
  fireEvent.click(screen.getByRole("button", { name: "Retry payment confirmation" }));
  expect(await screen.findByText(changed)).toBeVisible();
  expect(screen.getByText("Payment outcome unconfirmed")).toBeVisible();
  expect(screen.getByLabelText("Reason")).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Retry payment confirmation" }));
  expect(await screen.findByRole("link", { name: "Open receipt" })).toHaveAttribute("href", `/receipts/${receipt.receiptDocumentId}?from=operator`);
  expect(submit.mock.calls).toEqual(Array.from({ length: 4 }, () => submit.mock.calls[0]));
});

it.each(["<html>", "{}"])("keeps confirmation unverified on an invalid successful response (%s)", async (invalid) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(invalid, { status: 201 })));
  reviewedPayment();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and record payment" }));
  expect(await screen.findByText("Payment outcome unconfirmed")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Open receipt" })).not.toBeInTheDocument();
});

it("keeps an interrupted result unconfirmed if the exact retry is rejected", async () => {
  const rejection = "Sign in to record a payment.";
  const submit = vi.fn().mockRejectedValueOnce(new Error("Response interrupted"))
    .mockResolvedValueOnce(new Response(JSON.stringify({ error: rejection }), { status: 401 }));
  vi.stubGlobal("fetch", submit);
  reviewedPayment();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and record payment" }));
  await screen.findByText("Payment outcome unconfirmed");
  fireEvent.click(screen.getByRole("button", { name: "Retry payment confirmation" }));
  expect(await screen.findByText(rejection)).toBeVisible();
  expect(screen.getByText("Payment outcome unconfirmed")).toBeVisible();
  expect(screen.getByLabelText("Reason")).toBeDisabled();
  expect(screen.queryByText("Payment stopped")).not.toBeInTheDocument();
  expect(submit.mock.calls[0]).toEqual(submit.mock.calls[1]);
});

it("preserves a definitive error and requires fresh review and key after an edit", async () => {
  const rejection = "The selected evidence is unavailable or has not passed scanning.";
  const submit = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ error: rejection }), { status: 422 }))
    .mockResolvedValueOnce(new Response(JSON.stringify(receipt), { status: 201 }));
  vi.stubGlobal("fetch", submit);
  reviewedPayment();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and record payment" }));
  expect(await screen.findByText(rejection)).toBeVisible();
  expect(screen.getByText("Payment stopped")).toBeVisible();
  expect(screen.getByLabelText("Reason")).toBeEnabled();
  const edited = "Verified source and reference after review.";
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: edited } });
  fireEvent.click(screen.getByRole("button", { name: "Review payment" }));
  expect(submit).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Confirm and record payment" }));
  expect(await screen.findByRole("link", { name: "Open receipt" })).toBeVisible();
  const [first, second] = submit.mock.calls.map(([, request]) => request);
  expect(second.headers["idempotency-key"]).not.toBe(first.headers["idempotency-key"]);
  expect(JSON.parse(second.body)).toEqual({ ...JSON.parse(first.body), reason: edited });
});
