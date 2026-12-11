import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { TenancyCloseout } from "@/lib/validation/tenancy-closeout";
import { TenancyCloseoutView } from "./tenancy-closeout-view";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const tenancyId = "10000000-0000-4000-8000-000000000001";
const organizationId = "20000000-0000-4000-8000-000000000002";
const handbackActorId = "30000000-0000-4000-8000-000000000003";
const date = "2026-12-09";
const closeout: TenancyCloseout = { tenancyId, state: "planned", version: 2, plannedReturnOn: "2026-12-08", returnedOn: null,
  propertyId: "40000000-0000-4000-8000-000000000004", propertyName: "Fixture property", householdName: "Fixture resident",
  unitCode: "Unit 1", tenancyStatus: "active", leaseStart: "2026-12-04", leaseEnd: null, possessionStart: "2026-12-04", localToday: "2026-12-10",
  canManage: true, accounting: null };
const receipt = { tenancyId, state: "returned", version: 3, plannedReturnOn: closeout.plannedReturnOn, returnedOn: date };

function renderCloseout(actor: string | null = handbackActorId) {
  render(<TenancyCloseoutView closeout={closeout} organizationId={organizationId} handbackActorId={actor} />);
}

function submit() {
  fireEvent.change(screen.getByLabelText("Actual handback date"), { target: { value: date } });
  fireEvent.click(screen.getByRole("checkbox", { name: /I confirm the household has returned possession/ }));
  fireEvent.click(screen.getByRole("button", { name: "Record handback", exact: true }));
}

afterEach(() => {
  cleanup();
  refresh.mockReset();
  vi.unstubAllGlobals();
});

it("retries the exact same handback after a lost response and a rejected retry", async () => {
  const fetchCommand = vi.fn().mockRejectedValueOnce(new TypeError("Connection lost"))
    .mockResolvedValueOnce(Response.json({ rejected: true, error: "Sign in as the original operator to finish this handback." }, { status: 401 }))
    .mockResolvedValueOnce(Response.json(receipt));
  vi.stubGlobal("fetch", fetchCommand);
  renderCloseout();
  submit();
  const retry = await screen.findByRole("button", { name: "Retry same handback" });
  await waitFor(() => expect(retry).toHaveFocus());
  expect(screen.getByLabelText("Actual handback date")).toHaveValue(date);
  expect(screen.getByLabelText("Actual handback date")).toBeDisabled();
  expect(screen.getByLabelText("Planned handback date")).toBeDisabled();
  const readback = screen.getByRole("link", { name: "Check recorded handback" });
  const path = `/app/tenancies/${tenancyId}/closeout`;
  expect(readback).toHaveAttribute("href", `${path}#returned-possession`);
  expect(readback).toHaveAttribute("target", "_blank");
  const exactBody = fetchCommand.mock.calls[0][1].body;
  expect(JSON.parse(exactBody)).toEqual({ organizationId, expectedActorId: handbackActorId, expectedVersion: 2,
    idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/), action: "record_return", effectiveOn: date, returnConfirmed: true });
  fireEvent.click(retry);
  expect(await screen.findByText(/The latest retry was rejected/)).toBeVisible();
  expect(screen.getByLabelText("Actual handback date")).toBeDisabled();
  fireEvent.click(retry);
  expect(await screen.findByRole("status")).toHaveTextContent("Possession returned.");
  expect(fetchCommand.mock.calls.map(([url, request]) => [url, request.body])).toEqual(Array(3).fill([`/api/v1/tenancies/${tenancyId}/closeout`, exactBody]));
  expect(refresh).toHaveBeenCalledOnce();
});

it.each([
  { data: { ...receipt, returnedOn: "2026-12-10" }, status: 200 },
  { data: { error: "Unrecognized gateway response" }, status: 409 },
])("retains a handback after an unmatched response $status", async ({ data, status }) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(data, { status })));
  renderCloseout();
  submit();
  expect(await screen.findByRole("button", { name: "Retry same handback" })).toBeVisible();
  expect(screen.queryByRole("status")).toBeNull();
  expect(refresh).not.toHaveBeenCalled();
});

it("allows a date correction after a definite initial date rejection", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ rejected: true, error: "Choose a date in range." }, { status: 422 })));
  renderCloseout();
  submit();
  expect(await screen.findByRole("alert")).toHaveTextContent("Choose a date in range.");
  expect(screen.getByLabelText("Actual handback date")).toHaveValue(date);
  expect(screen.getByLabelText("Actual handback date")).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Retry same handback" })).toBeNull();
});

it("keeps the other closeout controls available when the handback operator cannot be verified", () => {
  renderCloseout(null);
  expect(screen.getByRole("alert")).toHaveTextContent("The signed-in operator could not be verified.");
  expect(screen.getByRole("button", { name: "Record handback", exact: true })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Update plan", exact: true })).toBeEnabled();
});
