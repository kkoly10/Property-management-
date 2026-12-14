import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { VendorSettlementForm } from "./vendor-settlement-form";

const action = vi.hoisted(() => vi.fn());
vi.mock("@/lib/operations/vendor-settlement-action", () => ({ updateVendorSettlement: action }));
const uuid = (n: number) => `99100000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { organizationId: uuid(1), workOrderId: uuid(2), requestId: uuid(3), actorId: uuid(4), costDate: "2026-12-01" };
const settlementId = uuid(5);
const history = `/app/maintenance/${scope.requestId}/vendor-settlements`;
const reason = "Synthetic external check voided.";
const retry = () => screen.getByRole("button", { name: "Retry same vendor settlement" });
const fields = (call: number) => Object.fromEntries(action.mock.calls[call][0] as FormData);
const confirmed = (form: FormData, id: string) => ({ status: "confirmed", receipt: {
  organizationId: form.get("organizationId"), workOrderId: form.get("workOrderId"), requestId: form.get("requestId"),
  expectedActorId: form.get("expectedActorId"), action: form.get("action"), operationId: form.get("operationId"), settlementId: id,
} });

afterEach(() => { cleanup(); action.mockReset(); });

it("keeps an exact interrupted correction after the payable reopens and recovers its original receipt", async () => {
  action.mockRejectedValueOnce(new Error("response lost"))
    .mockImplementationOnce(async (form: FormData) => confirmed(form, uuid(9)))
    .mockImplementationOnce(async (form: FormData) => confirmed(form, settlementId));
  const { rerender } = render(<VendorSettlementForm {...scope} settlementId={settlementId} />);
  fireEvent.change(screen.getByLabelText("Correction reason"), { target: { value: reason } });
  fireEvent.submit(screen.getByRole("button", { name: "Record correction" }).closest("form")!);
  await screen.findByText("The vendor settlement outcome could not be confirmed.");
  await waitFor(() => expect(retry()).toHaveFocus());
  expect(screen.getByLabelText("Correction reason")).toBeDisabled();
  expect(screen.getByRole("link", { name: "Check vendor payment records (opens in a new tab)" })).toHaveAttribute("href", `${history}?receipt=${settlementId}`);

  rerender(<VendorSettlementForm {...scope} actorId={uuid(10)} />);
  expect(screen.queryByRole("button", { name: "Retry same vendor settlement" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Record external payment" })).toBeDisabled();
  expect(action).toHaveBeenCalledTimes(1);
  rerender(<VendorSettlementForm {...scope} />);
  fireEvent.click(retry());
  await waitFor(() => expect(retry()).toBeEnabled());
  expect(screen.queryByText("Settlement correction recorded.")).not.toBeInTheDocument();
  fireEvent.click(retry());
  expect(await screen.findByRole("link", { name: "View vendor payment receipt" })).toHaveAttribute("href", `${history}?receipt=${settlementId}`);
  expect(fields(0)).toEqual({ organizationId: scope.organizationId, workOrderId: scope.workOrderId, requestId: scope.requestId,
    expectedActorId: scope.actorId, action: "reverse", reason, settlementId, operationId: expect.any(String) });
  expect(fields(1)).toEqual(fields(0));
  expect(fields(2)).toEqual(fields(0));
});

it("keeps the reviewed external payment through ambiguous and subsequently rejected responses", async () => {
  action.mockResolvedValueOnce({ status: "unconfirmed" }).mockResolvedValueOnce({ status: "rejected", message: "Verify with MFA." })
    .mockImplementationOnce(async (form: FormData) => confirmed(form, settlementId));
  const { rerender } = render(<VendorSettlementForm {...scope} />);
  fireEvent.change(screen.getByLabelText("Date paid"), { target: { value: scope.costDate } });
  fireEvent.change(screen.getByLabelText("Payment method"), { target: { value: "check" } });
  fireEvent.change(screen.getByLabelText("Bank or receipt reference"), { target: { value: "EXTERNAL-ONE" } });
  fireEvent.submit(screen.getByRole("button", { name: "Record external payment" }).closest("form")!);
  await screen.findByText("The vendor settlement outcome could not be confirmed.");
  expect(screen.getByRole("link", { name: "Check vendor payment records (opens in a new tab)" })).toHaveAttribute("href", history);
  rerender(<VendorSettlementForm {...scope} settlementId={settlementId} />);
  fireEvent.click(retry());
  expect(await screen.findByText("The latest retry was rejected. Verify with MFA.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Record correction" })).toBeDisabled();
  fireEvent.click(retry());
  expect(await screen.findByText("External vendor settlement recorded.")).toBeVisible();
  expect(fields(0)).toEqual({ organizationId: scope.organizationId, workOrderId: scope.workOrderId, requestId: scope.requestId,
    expectedActorId: scope.actorId, action: "record", reference: "EXTERNAL-ONE", method: "check", settledOn: scope.costDate,
    operationId: expect.any(String) });
  expect(fields(1)).toEqual(fields(0));
  expect(fields(2)).toEqual(fields(0));
});
