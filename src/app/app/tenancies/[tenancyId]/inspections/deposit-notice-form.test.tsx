import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { InspectionDepositNoticeForm } from "./deposit-notice-form";

const shareNotice = vi.hoisted(() => vi.fn());
vi.mock("./delivery-action", () => ({ shareInspectionDepositNotice: shareNotice }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const tenancyId = "20000000-0000-4000-8000-000000000002";
const inspectionId = "30000000-0000-4000-8000-000000000003";
const actorId = "40000000-0000-4000-8000-000000000004";
const deliveryId = "50000000-0000-4000-8000-000000000005";
const entryId = "60000000-0000-4000-8000-000000000006";
const noticeId = "70000000-0000-4000-8000-000000000007";
const otherDeliveryId = "80000000-0000-4000-8000-000000000008";
const refundEntryId = "90000000-0000-4000-8000-000000000009";
const explanation = "The earlier deduction was corrected.";
const notice = { organizationId, tenancyId, inspectionId, expectedActorId: actorId, deliveryId, entryId, explanation };
const rejection = "The notice could not be shared. Check the resident, deposit entry, and inspection evidence.";
const success = "Deposit notice shared in the resident portal.";
const retryLabel = "Retry same notice";

function noticeForm(currentActorId = actorId, currentInspectionId = inspectionId) {
  return <InspectionDepositNoticeForm organizationId={organizationId} actorId={currentActorId} tenancyId={tenancyId}
    inspectionId={currentInspectionId} options={{
      recipients: [{ deliveryId, label: "Former resident" }, { deliveryId: otherDeliveryId, label: "Other resident" }],
      entries: [
        { id: entryId, version: 5, kind: "correction", amountMinor: "2500", currency: "USD", effectiveOn: "2026-12-14" },
        { id: refundEntryId, version: 4, kind: "refund", amountMinor: "7500", currency: "USD", effectiveOn: "2026-12-14" },
      ],
    }} />;
}

function fillNotice(value: string) {
  const recipient = screen.getByRole("combobox", { name: "Resident" });
  const entry = screen.getByRole("combobox", { name: "Deposit entry" });
  const comment = screen.getByRole("textbox", { name: "Explanation for the resident" });
  fireEvent.change(recipient, { target: { value: deliveryId } });
  fireEvent.change(entry, { target: { value: entryId } });
  fireEvent.change(comment, { target: { value } });
  return { recipient, entry, comment };
}

afterEach(() => {
  cleanup();
  shareNotice.mockReset();
});

it("preserves the exact submitted notice through loss, later refusal and a mismatched receipt", async () => {
  shareNotice.mockRejectedValueOnce(new TypeError("The response was lost"))
    .mockResolvedValueOnce({ status: "error", message: rejection })
    .mockResolvedValueOnce({ status: "success", receipt: { ...notice, noticeId, deliveryId: otherDeliveryId } })
    .mockResolvedValueOnce({ status: "success", receipt: { ...notice, noticeId } });
  const { container } = render(noticeForm());
  const rawExplanation = `  ${explanation}  `;
  const { recipient, entry, comment } = fillNotice(rawExplanation);
  const form = container.querySelector("form")!;
  fireEvent.submit(form);
  const retry = await screen.findByRole("button", { name: retryLabel });
  // Focus moves in an effect after the failed request settles, so wait for it as the sibling forms do.
  await waitFor(() => expect(retry).toHaveFocus());
  expect(recipient).toHaveValue(deliveryId);
  expect(entry).toHaveValue(entryId);
  expect(comment).toHaveValue(rawExplanation);
  for (const field of [recipient, entry, comment]) expect(field).toBeDisabled();
  fireEvent.submit(form);
  expect(shareNotice).toHaveBeenCalledOnce();
  fireEvent.click(retry);
  expect(await screen.findByText(`The latest retry was rejected. ${rejection}`)).toBeVisible();
  fireEvent.click(retry);
  await screen.findByRole("button", { name: retryLabel });
  expect(screen.queryByText(success)).not.toBeInTheDocument();
  expect(comment).toBeDisabled();
  fireEvent.click(retry);
  expect(await screen.findByText(success)).toBeVisible();
  expect(shareNotice).toHaveBeenCalledTimes(4);
  for (const [fields] of shareNotice.mock.calls) {
    expect(fields).toBe(shareNotice.mock.calls[0][0]);
    expect(Object.fromEntries(fields)).toEqual({ ...notice, explanation: rawExplanation });
  }
  expect(comment).toBeEnabled();
  expect(comment).toHaveValue("");
  expect(recipient).toHaveValue("");
  expect(entry).toHaveValue("");

  const refundExplanation = "The agreed refund was handled externally.";
  const refund = { ...notice, entryId: refundEntryId, explanation: refundExplanation };
  shareNotice.mockResolvedValueOnce({ status: "success", receipt: { ...refund, noticeId: otherDeliveryId } });
  fillNotice(refundExplanation);
  fireEvent.change(entry, { target: { value: refundEntryId } });
  fireEvent.submit(form);
  expect(await screen.findByText(success)).toBeVisible();
  expect(shareNotice).toHaveBeenCalledTimes(5);
  expect(shareNotice.mock.calls[4][0]).not.toBe(shareNotice.mock.calls[0][0]);
  expect(Object.fromEntries(shareNotice.mock.calls[4][0])).toEqual(refund);
});

it("leaves a definitively refused first submission editable", async () => {
  shareNotice.mockResolvedValue({ status: "error", message: rejection });
  const { container } = render(noticeForm());
  const { comment } = fillNotice(explanation);
  fireEvent.submit(container.querySelector("form")!);
  expect(await screen.findByRole("alert")).toHaveTextContent(rejection);
  expect(screen.queryByRole("button", { name: retryLabel })).not.toBeInTheDocument();
  expect(comment).toBeEnabled();
  expect(comment).toHaveValue(explanation);
});

it.each([[otherDeliveryId, inspectionId], [actorId, otherDeliveryId]])(
  "discards an uncertain attempt when the authenticated actor or selected inspection changes",
  async (currentActorId, currentInspectionId) => {
    shareNotice.mockResolvedValue({ status: "uncertain" });
    const { container, rerender } = render(noticeForm());
    fillNotice(explanation);
    fireEvent.submit(container.querySelector("form")!);
    await screen.findByRole("button", { name: retryLabel });
    rerender(noticeForm(currentActorId, currentInspectionId));
    expect(screen.queryByRole("button", { name: retryLabel })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Explanation for the resident" })).toHaveValue("");
    expect(shareNotice).toHaveBeenCalledOnce();
  },
);
