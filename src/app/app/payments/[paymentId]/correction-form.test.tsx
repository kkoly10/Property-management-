import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PaymentDetail } from "@/lib/data/finance";
import { CorrectionForm } from "./correction-form";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const id = (number: number) => `90000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const actorId = id(4);
const payment: PaymentDetail = {
  paymentId: id(1), organizationId: id(5), version: 3, status: "succeeded", canCorrect: true, amountMinor: 4500,
  publicReference: "PAYMENT-FIXTURE", propertyName: "Maple Court", unitCode: "1A", source: "check",
  reason: "Original payment", externalReference: "FIXTURE-CHECK", currencyCode: "USD",
  receivedAt: "2026-12-10T10:00:00Z", receiptDocumentId: id(6), journalTransactionId: id(7),
  canRefund: false, refundableMinor: 0,
  allocations: [], eligibleCharges: [], refunds: [], disputes: [], settlements: [], attempts: [], corrections: [],
};
const receipt = { paymentId: id(1), correctionType: "reversal", paymentStatus: "reversed", version: 4,
  correctiveJournalTransactionId: id(2), correctedAt: "2026-12-11T10:00:00.123456+00:00" };
const reason = "External receipt entered against the wrong tenancy.";

function reviewedCorrection() {
  const view = render(<CorrectionForm payment={payment} actorId={actorId} disabled={false} />);
  fireEvent.change(screen.getByLabelText("Why is this correction required?"), { target: { value: reason } });
  fireEvent.click(screen.getByRole("button", { name: "Review correction" }));
  expect(screen.getByText("Final confirmation")).toBeVisible();
  return view;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); refresh.mockClear(); });

it("retries the exact correction after a gateway failure even after the payment view advances", async () => {
  let finishFirst!: (response: Response) => void;
  const submit = vi.fn().mockImplementationOnce(() => new Promise<Response>((resolve) => { finishFirst = resolve; }))
    .mockResolvedValueOnce(Response.json(receipt));
  vi.stubGlobal("fetch", submit);
  const view = reviewedCorrection();
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and post correction" }));
  expect(screen.getByLabelText("Correction type")).toBeDisabled();
  await act(async () => finishFirst(Response.json({ error: "Gateway response lost" }, { status: 502 })));
  expect(screen.getByText("Correction outcome unconfirmed")).toBeVisible();
  expect(screen.queryByText("Correction stopped")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Why is this correction required?")).toBeDisabled();

  view.rerender(<CorrectionForm payment={{ ...payment, status: "reversed", version: 4, canCorrect: false }} actorId={actorId} disabled={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Retry correction confirmation" }));
  expect(await screen.findByText("Correction posted")).toBeVisible();
  expect(refresh).toHaveBeenCalledOnce();
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]);
  const [path, request] = submit.mock.calls[0];
  expect(path).toBe(`/api/v1/payments/${payment.paymentId}/corrections`);
  expect(JSON.parse(request.body)).toEqual({ organizationId: payment.organizationId, expectedActorId: actorId,
    correctionType: "reversal", reason, expectedStatus: "succeeded", expectedVersion: 3 });
});

it.each(["account", "workspace"] as const)("keeps an unconfirmed correction bound after switching %s", async (scope) => {
  const submit = vi.fn().mockRejectedValueOnce(new Error("Connection interrupted")).mockResolvedValueOnce(Response.json(receipt));
  vi.stubGlobal("fetch", submit);
  const view = reviewedCorrection();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and post correction" }));
  await screen.findByText("Correction outcome unconfirmed");
  view.rerender(<CorrectionForm payment={scope === "workspace" ? { ...payment, organizationId: id(6) } : payment}
    actorId={scope === "account" ? id(6) : actorId} disabled={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Retry correction confirmation" }));
  expect(screen.getByText(/Reopen this payment with the original account and workspace/)).toBeVisible();
  expect(submit).toHaveBeenCalledTimes(1);

  view.rerender(<CorrectionForm payment={payment} actorId={actorId} disabled={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Retry correction confirmation" }));
  expect(await screen.findByText("Correction posted")).toBeVisible();
  expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]);
});

it("does not confirm a still-unsubmitted review using a newly rendered actor", () => {
  const submit = vi.fn();
  vi.stubGlobal("fetch", submit);
  const view = reviewedCorrection();
  view.rerender(<CorrectionForm payment={payment} actorId={id(6)} disabled={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Confirm and post correction" }));
  expect(screen.getByText(/Reopen this payment with the original account and workspace/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Review correction" })).toBeVisible();
  expect(submit).not.toHaveBeenCalled();
});

it.each(["<html>", JSON.stringify({ ...receipt, paymentId: id(3) })])(
  "keeps an unusable HTTP success unconfirmed (%s)", async (body) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body)));
    reviewedCorrection();
    fireEvent.click(screen.getByRole("button", { name: "Confirm and post correction" }));
    expect(await screen.findByText("Correction outcome unconfirmed")).toBeVisible();
    expect(screen.queryByText("Correction posted")).not.toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();
  },
);

it("keeps the original outcome uncertain if authority is denied on retry", async () => {
  const rejection = "You do not have finance access for this property.";
  const submit = vi.fn().mockRejectedValueOnce(new Error("Connection interrupted"))
    .mockResolvedValueOnce(Response.json({ error: rejection }, { status: 403 }));
  vi.stubGlobal("fetch", submit);
  reviewedCorrection();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and post correction" }));
  await screen.findByText("Correction outcome unconfirmed");
  fireEvent.click(screen.getByRole("button", { name: "Retry correction confirmation" }));
  expect(await screen.findByText(rejection, { exact: false })).toBeVisible();
  expect(screen.getByText("Correction outcome unconfirmed")).toBeVisible();
  expect(screen.queryByText("Correction stopped")).not.toBeInTheDocument();
  expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]);
});

it("shows a definitive rejection and starts a freshly reviewed operation after an edit", async () => {
  const rejection = "This payment changed after you opened it. Refresh before correcting it.";
  const submit = vi.fn().mockResolvedValueOnce(Response.json({ error: rejection }, { status: 409 }))
    .mockResolvedValueOnce(Response.json(receipt));
  vi.stubGlobal("fetch", submit);
  reviewedCorrection();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and post correction" }));
  expect(await screen.findByText(rejection)).toBeVisible();
  expect(screen.getByText("Correction stopped")).toBeVisible();
  const reasonField = screen.getByLabelText("Why is this correction required?");
  expect(reasonField).toBeEnabled();
  const edited = "Record the corrected external receipt reference.";
  fireEvent.change(reasonField, { target: { value: edited } });
  fireEvent.click(screen.getByRole("button", { name: "Review correction" }));
  expect(submit).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Confirm and post correction" }));
  expect(await screen.findByText("Correction posted")).toBeVisible();
  const [first, second] = submit.mock.calls.map(([, request]) => request);
  expect(second.headers["idempotency-key"]).not.toBe(first.headers["idempotency-key"]);
  expect(JSON.parse(second.body)).toEqual({ ...JSON.parse(first.body), reason: edited });
});
