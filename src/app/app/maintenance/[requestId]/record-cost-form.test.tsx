import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RecordCostForm } from "./record-cost-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const workOrderId = "20000000-0000-4000-8000-000000000002";
const actorId = "30000000-0000-4000-8000-000000000004";
const approvalReceipt = { workOrderId, version: 8, approvalStatus: "pending", approvalRound: 2,
  amountMinor: 147500, currencyCode: "USD" };
const costReceipt = { workOrderId, journalTransactionId: "30000000-0000-4000-8000-000000000003",
  amountMinor: 147500, currencyCode: "USD" };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("requests owner review after finance posting requires approval", async () => {
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(Response.json({
      code: "WORK_ORDER_COST_APPROVAL_REQUIRED",
      error: "Request owner approval before posting.",
    }, { status: 422 }))
    .mockResolvedValueOnce(Response.json(approvalReceipt));
  vi.stubGlobal("fetch", fetch);
  render(<RecordCostForm workOrderId={workOrderId} organizationId={organizationId} actorId={actorId}
    version={7} mode="cost" defaultCurrencyCode="USD" suggestedAmountMinor={147500} disabled={false} />);

  fireEvent.click(screen.getByRole("button", { name: /post cost to ledger/i }));
  fireEvent.click(await screen.findByRole("button", { name: /request owner approval/i }));
  await waitFor(() => expect(screen.getByText("Owner review requested")).toBeInTheDocument());
  expect(screen.queryByText("Cost posted to the ledger")).toBeNull();
  const [post, review] = fetch.mock.calls;
  expect(post[0]).toBe(`/api/v1/work-orders/${workOrderId}/cost`);
  expect(review[0]).toBe(`/api/v1/work-orders/${workOrderId}/cost-approval`);
  expect(JSON.parse(String(review[1].body))).toMatchObject({ organizationId, expectedVersion: 7, amountMinor: 147500, currencyCode: "USD" });
  expect(new Headers(post[1].headers).get("idempotency-key")).not.toBe(new Headers(review[1].headers).get("idempotency-key"));
});

it("retries an unconfirmed owner approval request with the same key", async () => {
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(Response.json({ error: "Retry to confirm the approval request." }, { status: 502 }))
    .mockResolvedValueOnce(Response.json(approvalReceipt));
  vi.stubGlobal("fetch", fetch);
  render(<RecordCostForm workOrderId={workOrderId} organizationId={organizationId} actorId={actorId}
    version={7} mode="cost-approval" defaultCurrencyCode="USD" suggestedAmountMinor={147500} disabled={false} />);

  fireEvent.click(screen.getByRole("button", { name: /request owner approval/i }));
  await screen.findByText("Approval request unconfirmed");
  expect(screen.getByRole("textbox", { name: "Cost amount" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Retry approval confirmation" }));
  await screen.findByText("Owner review requested");
  const [first, retry] = fetch.mock.calls;
  const firstKey = new Headers(first[1].headers).get("idempotency-key");
  expect(firstKey).toBeTruthy();
  expect(retry).toEqual(first);
});

it("submits the revised estimate and its reason without exposing ledger posting", async () => {
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(Response.json({ ...approvalReceipt, version: 5, amountMinor: 125000 }));
  vi.stubGlobal("fetch", fetch);
  render(<RecordCostForm workOrderId={workOrderId} organizationId={organizationId} actorId={actorId}
    version={4} mode="estimate" defaultCurrencyCode="USD" suggestedAmountMinor={140000} disabled={false} />);

  expect(screen.queryByRole("button", { name: /post cost to ledger/i })).toBeNull();
  const openReview = screen.getByRole("button", { name: /request estimate approval/i });
  fireEvent.click(openReview);
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("New estimate"), { target: { value: "1250.00" } });
  fireEvent.change(screen.getByLabelText("Reason for revision"), { target: { value: "Updated vendor quote" } });
  fireEvent.click(openReview);
  await screen.findByText("Owner review requested");
  const [[url, request]] = fetch.mock.calls;
  expect(url).toBe(`/api/v1/work-orders/${workOrderId}/estimate-approval`);
  expect(JSON.parse(String(request.body))).toEqual({ organizationId, expectedActorId: actorId, amountMinor: 125000, currencyCode: "USD",
    memo: "Updated vendor quote", expectedVersion: 4 });
});

it("keeps the ledger posting unconfirmed through a denied exact retry and confirms only its own receipt", async () => {
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(Response.json({ code: "COMMAND_IN_PROGRESS", error: "Posting is already in progress." }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ error: "You do not have finance access for this property." }, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ ...costReceipt, amountMinor: 148500 }, { status: 201 }))
    .mockResolvedValueOnce(Response.json(costReceipt, { status: 201 }));
  vi.stubGlobal("fetch", fetch);
  render(<RecordCostForm workOrderId={workOrderId} organizationId={organizationId} actorId={actorId}
    version={7} mode="cost" defaultCurrencyCode="USD" suggestedAmountMinor={147500} disabled={false} />);

  fireEvent.change(screen.getByRole("textbox", { name: "Memo (optional)" }), { target: { value: "Exact vendor invoice" } });
  fireEvent.click(screen.getByRole("button", { name: "Post cost to ledger" }));
  await screen.findByText("Ledger posting unconfirmed");
  expect(screen.getByRole("textbox", { name: "Cost amount" })).toBeDisabled();
  expect(screen.getByRole("textbox", { name: "Memo (optional)" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Retry cost confirmation" }));
  await screen.findByText("You do not have finance access for this property.");
  expect(screen.queryByRole("button", { name: "Post cost to ledger" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry cost confirmation" }));
  await waitFor(() => expect(screen.queryByText("You do not have finance access for this property.")).not.toBeInTheDocument());
  expect(screen.queryByText("Cost posted to the ledger")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry cost confirmation" }));
  await screen.findByText("Cost posted to the ledger");

  const [first, ...retries] = fetch.mock.calls;
  expect(retries).toEqual([first, first, first]);
  expect(JSON.parse(String(first[1].body))).toEqual({ organizationId, expectedActorId: actorId, expectedVersion: 7,
    amountMinor: 147500, currencyCode: "USD", memo: "Exact vendor invoice" });
});
