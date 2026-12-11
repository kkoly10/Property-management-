import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WriteOffChargesForm } from "./write-off-charges-form";

const readChargePage = vi.hoisted(() => vi.fn());
vi.mock("./write-off-actions", () => ({ readWriteOffChargePage: readChargePage }));

const id = (index: number) => `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const organizationId = id(1001);
const tenancyId = id(1002);
const charge = (index: number) => ({ chargeId: id(index), description: `Charge ${index}`, dueDate: "2026-12-01", remainingMinor: 1000 });
const page = (start: number, size: number, total: number) => ({
  charges: Array.from({ length: size }, (_, offset) => charge(start + offset)),
  nextId: start + size - 1 < total ? id(start + size - 1) : null, total,
});

function open(initialPage: ReturnType<typeof page>) {
  render(<WriteOffChargesForm organizationId={organizationId} tenancyId={tenancyId} currencyCode="USD"
    initialPage={initialPage} returnHref="/app/payments#write-offs" disabled={false} />);
}

beforeEach(() => readChargePage.mockReset());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("retains exact cross-page selections, payload and key across a failed response and retry", async () => {
  const submit = vi.fn().mockRejectedValueOnce(new Error("Response interrupted"))
    .mockResolvedValueOnce(new Response(JSON.stringify({ writtenOffMinor: 2000, chargeCount: 2, currencyCode: "USD" }), { status: 201 }));
  vi.stubGlobal("fetch", submit);
  readChargePage.mockResolvedValueOnce(page(2, 1, 2)).mockResolvedValueOnce(page(1, 1, 2));
  open(page(1, 1, 2));
  fireEvent.click(screen.getByRole("checkbox", { name: /Charge 1/ }));
  fireEvent.click(screen.getByRole("button", { name: "Next charge page" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: /Charge 2/ }));
  expect(readChargePage).toHaveBeenCalledExactlyOnceWith(tenancyId, id(1));
  expect(screen.getByText("2 selected · $20.00")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Outstanding charges are uncollectible." } });
  fireEvent.click(screen.getByRole("button", { name: "Write off" }));
  await screen.findByText("Write-off outcome unconfirmed");
  expect(screen.queryByText("Not written off")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "First charge page" }));
  expect(await screen.findByRole("checkbox", { name: /Charge 1/ })).toBeChecked();
  expect(screen.getByText("2 selected · $20.00")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Retry write-off" }));
  await screen.findByText("Wrote off $20.00");
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit.mock.calls[0]).toEqual(submit.mock.calls[1]);
  expect(submit.mock.calls[0][0]).toBe("/api/v1/receivable-write-offs");
  expect(JSON.parse(submit.mock.calls[0][1].body)).toEqual({ organizationId, tenancyId, chargeIds: [id(1), id(2)],
    reason: "Outstanding charges are uncollectible." });
});

it("starts a new captured operation when the operator explicitly changes the reason", async () => {
  const submit = vi.fn().mockRejectedValueOnce(new Error("Response interrupted"))
    .mockResolvedValueOnce(new Response(JSON.stringify({ writtenOffMinor: 1000, chargeCount: 1, currencyCode: "USD" }), { status: 201 }));
  vi.stubGlobal("fetch", submit);
  open(page(1, 1, 1));
  fireEvent.click(screen.getByRole("checkbox", { name: /Charge 1/ }));
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Review complete." } });
  fireEvent.click(screen.getByRole("button", { name: "Write off" }));
  await screen.findByText("Write-off outcome unconfirmed");
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Revised after review." } });
  fireEvent.click(screen.getByRole("button", { name: "Write off" }));
  await screen.findByText("Wrote off $10.00");
  const [first, updated] = submit.mock.calls.map(([, request]) => request);
  expect(updated.headers["idempotency-key"]).not.toBe(first.headers["idempotency-key"]);
  expect(JSON.parse(updated.body)).toEqual({ ...JSON.parse(first.body), reason: "Revised after review." });
});

it.each([
  ["gateway failure", 503, JSON.stringify({ error: "Busy" })],
  ["broken response", 201, "<html>"],
  ["missing receipt values", 201, "{}"],
])("prompts for the original retry after a %s", async (_label, status, body) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status })));
  open(page(1, 1, 1));
  fireEvent.click(screen.getByRole("checkbox", { name: /Charge 1/ }));
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Review complete." } });
  fireEvent.click(screen.getByRole("button", { name: "Write off" }));
  expect(await screen.findByText("Write-off outcome unconfirmed")).toBeVisible();
  expect(screen.getByRole("button", { name: "Retry write-off" })).toBeEnabled();
  expect(screen.queryByText("Not written off")).not.toBeInTheDocument();
});

it("retains the expected domain rejection message without claiming an uncertain result", async () => {
  const rejection = "One or more charges are already settled or written off. Refresh and try again.";
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: rejection }), { status: 409 })));
  open(page(1, 1, 1));
  fireEvent.click(screen.getByRole("checkbox", { name: /Charge 1/ }));
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Review complete." } });
  fireEvent.click(screen.getByRole("button", { name: "Write off" }));
  expect(await screen.findByText("Not written off")).toBeVisible();
  expect(screen.getByText(rejection)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Retry write-off" })).not.toBeInTheDocument();
});

it("does not treat a denied retry as confirmation that the interrupted write never posted", async () => {
  const rejection = "Sign in to write off a receivable.";
  const submit = vi.fn().mockRejectedValueOnce(new Error("Response interrupted"))
    .mockResolvedValueOnce(new Response(JSON.stringify({ error: rejection }), { status: 401 }));
  vi.stubGlobal("fetch", submit);
  open(page(1, 1, 1));
  fireEvent.click(screen.getByRole("checkbox", { name: /Charge 1/ }));
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Review complete." } });
  fireEvent.click(screen.getByRole("button", { name: "Write off" }));
  await screen.findByText("Write-off outcome unconfirmed");
  fireEvent.click(screen.getByRole("button", { name: "Retry write-off" }));
  expect(await screen.findByText(rejection)).toBeVisible();
  expect(screen.getByText("Write-off outcome unconfirmed")).toBeVisible();
  expect(screen.queryByText("Not written off")).not.toBeInTheDocument();
  expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]);
});

it("permits the existing 100 selection limit across pages and keeps the older charge reachable", async () => {
  readChargePage.mockResolvedValueOnce(page(26, 25, 101)).mockResolvedValueOnce(page(51, 25, 101))
    .mockResolvedValueOnce(page(76, 25, 101)).mockResolvedValueOnce(page(101, 1, 101));
  open(page(1, 25, 101));
  for (const start of [1, 26, 51, 76]) {
    await screen.findByRole("checkbox", { name: new RegExp(`Charge ${start} due`) });
    for (const box of screen.getAllByRole("checkbox")) fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Next charge page" }));
  }
  const older = await screen.findByRole("checkbox", { name: /Charge 101 due/ });
  expect(older).toBeDisabled();
  expect(screen.getByText("100 selected · $1,000.00")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
  await waitFor(() => expect(older).toBeEnabled());
});
