import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  depositExpectedActorHeader, depositOperationReceiptHeader, depositRejectionHeader, type TenancyDeposit,
} from "@/lib/validation/tenancy-deposit";
import { DepositRegister } from "./deposit-register";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const id = (number: number) => `10000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const actorId = id(8);
const original = { id: id(6), label: "Original condition photo · version 1", documentId: id(5) };
const newer = { id: id(7), label: "Replacement photo · version 2", documentId: null };
const register: TenancyDeposit = {
  tenancyId: id(1), version: 3, currency: "USD", canManage: true, canUploadEvidence: false, localToday: "2026-12-01",
  obligationMinor: "10000", receivedMinor: "10000", disposedMinor: "2500", heldMinor: "7500",
  entries: [{
    id: id(4), kind: "deduction", version: 3, amountMinor: "2500", effectiveOn: "2026-12-01", reference: "Synthetic deduction",
    detail: null, custodian: null, targetId: null, evidenceVersionId: original.id,
    noticeReference: null, approvalReference: null, remainingMinor: null, corrected: false,
  }],
  evidenceOptions: [newer, original],
};

function view(nextRegister: TenancyDeposit, actor: string | null = actorId) {
  return <DepositRegister register={nextRegister} organizationId={id(2)} actorId={actor} property={{ id: id(3), name: "Fixture" }} />;
}

function show(nextRegister: TenancyDeposit) {
  return render(view(nextRegister));
}

function correct() {
  fireEvent.change(screen.getByLabelText("Entry type"), { target: { value: "correction" } });
  fireEvent.change(screen.getByLabelText("Entry to correct"), { target: { value: register.entries[0].id } });
  fireEvent.change(screen.getByLabelText("Correction reason"), { target: { value: "Fix the recorded deduction." } });
  fireEvent.click(screen.getByRole("button", { name: "Save correction" }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("links to the exact saved evidence when a newer eligible version exists", () => {
  show(register);
  expect(screen.getByRole("link", { name: original.label })).toHaveAttribute("href",
    `/api/v1/documents/${original.documentId}/download?versionId=${original.id}`);
  expect(screen.queryByRole("link", { name: newer.label })).not.toBeInTheDocument();
});

it("keeps the original historical identifier when there is no eligible original", () => {
  show({ ...register, evidenceOptions: [newer], canManage: false });
  expect(screen.getByText(`Evidence ${original.id}`)).toBeVisible();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
});

it("preserves the existing label without guessing a link against an older schema", () => {
  show({ ...register, evidenceOptions: [{ id: original.id, label: original.label }] });
  expect(screen.getByText(`Evidence ${original.label}`)).toBeVisible();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
});


it("retains the same correction through transport loss, a denied retry and valid-looking mismatches", async () => {
  const fetchMock = vi.fn()
    .mockRejectedValueOnce(new TypeError("Disconnected"))
    .mockResolvedValueOnce(Response.json({ error: "Sign in as the original operator." }, {
      status: 401, headers: { [depositRejectionHeader]: "true" },
    }))
    .mockImplementationOnce(async (_url, init: RequestInit) => Response.json(
      { tenancyId: register.tenancyId, entryId: id(9), version: 5 },
      { headers: { [depositOperationReceiptHeader]: JSON.parse(String(init.body)).operationKey } },
    ))
    .mockResolvedValueOnce(Response.json({ tenancyId: register.tenancyId, entryId: id(9), version: 4 }, {
      headers: { [depositOperationReceiptHeader]: id(10) },
    }))
    .mockImplementationOnce(async (_url, init: RequestInit) => Response.json(
      { tenancyId: register.tenancyId, entryId: id(9), version: 4 },
      { headers: { [depositOperationReceiptHeader]: JSON.parse(String(init.body)).operationKey } },
    ));
  vi.stubGlobal("fetch", fetchMock);
  show(register);
  correct();

  const retry = await screen.findByRole("button", { name: "Retry same request" });
  await waitFor(() => expect(retry).toHaveFocus());
  const readback = screen.getByRole("link", { name: "Check deposit register" });
  expect(readback).toHaveAttribute("href", `/app/tenancies/${register.tenancyId}/closeout#tenancy-deposit`);
  expect(readback).toHaveAttribute("target", "_blank");
  expect(screen.getByLabelText("Correction reason")).toHaveValue("Fix the recorded deduction.");
  expect(screen.getByRole("button", { name: "Save correction" })).toBeDisabled();

  fireEvent.click(retry);
  expect(await screen.findByRole("alert")).toHaveTextContent(/latest retry was rejected.*original operator/i);
  for (let index = 0; index < 2; index++) {
    fireEvent.click(retry);
    expect(await screen.findByRole("alert")).toHaveTextContent("The result could not be confirmed.");
    expect(screen.getByLabelText("Entry to correct")).toBeDisabled();
  }
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(retry);
  expect(await screen.findByText("Deposit record saved.")).toBeVisible();
  expect(refresh).toHaveBeenCalledOnce();

  const [url, request] = fetchMock.mock.calls[0];
  expect(url).toBe(`/api/v1/tenancies/${register.tenancyId}/deposit`);
  expect(request.headers).toMatchObject({ [depositExpectedActorHeader]: actorId });
  expect(JSON.parse(String(request.body))).toEqual({ organizationId: id(2), expectedVersion: 3,
    operationKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
    entry: { kind: "correction", targetId: register.entries[0].id, detail: "Fix the recorded deduction." } });
  expect(fetchMock.mock.calls).toEqual(Array.from({ length: 5 }, () => [url, request]));
});

it("allows editing after one definitive validation rejection but preserves uncertainty for an unmarked reply", async () => {
  const reply = { error: "Check the deposit evidence." };
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json(reply, { status: 422, headers: { [depositRejectionHeader]: "true" } }))
    .mockResolvedValueOnce(Response.json(reply, { status: 422 }));
  vi.stubGlobal("fetch", fetchMock);
  show(register);
  correct();
  expect(await screen.findByRole("alert")).toHaveTextContent(reply.error);
  const reason = screen.getByLabelText("Correction reason");
  expect(reason).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Retry same request" })).not.toBeInTheDocument();
  fireEvent.change(reason, { target: { value: "Different authorized correction." } });
  fireEvent.click(screen.getByRole("button", { name: "Save correction" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The result could not be confirmed.");
  expect(await screen.findByRole("button", { name: "Retry same request" })).toBeEnabled();
  expect(reason).toBeDisabled();
});

it("holds the exact retry without sending it when the rendered actor has changed", async () => {
  const fetchMock = vi.fn().mockRejectedValue(new TypeError("Disconnected"));
  vi.stubGlobal("fetch", fetchMock);
  const { rerender } = show(register);
  correct();
  const retry = await screen.findByRole("button", { name: "Retry same request" });
  await waitFor(() => expect(retry).toBeEnabled());
  rerender(view(register, id(10)));
  fireEvent.click(retry);
  expect(screen.getByRole("alert")).toHaveTextContent("original operator account");
  expect(fetchMock).toHaveBeenCalledOnce();
});
