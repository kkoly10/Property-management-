import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { MoveInState } from "@/lib/tenancies/move-in-state";
import { MoveInForm } from "./move-in-form";

const { record, refresh } = vi.hoisted(() => ({ record: vi.fn(), refresh: vi.fn() }));
vi.mock("@/lib/tenancies/move-in-action", () => ({ recordMoveInAction: record }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const tenancyId = "10000000-0000-4000-8000-000000000001";
const organizationId = "20000000-0000-4000-8000-000000000002";
const actorId = "30000000-0000-4000-8000-000000000003";
const operationId = "40000000-0000-4000-8000-000000000004";
const path = `/app/tenancies/${tenancyId}/move-in?lang=es-MX`;
const moveIn: MoveInState = {
  tenancyId, state: "planned", status: "scheduled", canManage: true, startOn: "2026-12-04", localToday: "2026-12-10",
  endOn: "2026-12-31", handedOverOn: null, plannedOn: "2026-12-10", keysTransferred: null, conditionReference: null, events: [], version: 1,
};

function renderForm(mode: "plan" | "no_show") {
  window.history.replaceState(null, "", path);
  return render(<MoveInForm mode={mode} moveIn={moveIn} organizationId={organizationId} actorId={actorId}
    operationId={operationId} locale="es-MX" />);
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  window.history.replaceState(null, "", "/");
});

it("preserves the exact scheduled date through a lost response and a later refusal", async () => {
  record.mockRejectedValueOnce(new TypeError("Disconnected"))
    .mockResolvedValueOnce({ status: "error", message: "The move-in record changed." })
    .mockResolvedValueOnce({ status: "success", receipt: { tenancyId, version: 2, state: "planned" } });
  renderForm("plan");
  const date = screen.getByLabelText("Appointment date");
  fireEvent.change(date, { target: { value: "2026-12-12" } });
  fireEvent.click(screen.getByRole("button", { name: "Plan or reschedule handover" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("The move-in event could not be confirmed.");
  const retry = screen.getByRole("button", { name: "Retry same move-in event" });
  await waitFor(() => expect(retry).toHaveFocus());
  expect(date).toBeDisabled();
  expect(date).toHaveValue("2026-12-12");
  expect(screen.getByRole("link", { name: /Check saved move-in event/ })).toHaveAttribute("href", `${path}#move-in-event-2`);
  expect(screen.getByRole("link", { name: /Check saved move-in event/ })).toHaveAttribute("target", "_blank");
  const submitted = record.mock.calls[0][0];
  expect(Object.fromEntries(submitted)).toEqual({ organizationId, expectedActorId: actorId, tenancyId, operationId,
    expectedVersion: "1", action: "plan", eventOn: "2026-12-12" });

  fireEvent.click(retry);
  expect(await screen.findByText(/The latest retry was rejected/)).toHaveTextContent("The move-in record changed.");
  expect(date).toBeDisabled();
  fireEvent.click(retry);
  expect(await screen.findByRole("link", { name: "View saved move-in event" })).toHaveAttribute("href", `${path}#move-in-event-2`);
  expect(record.mock.calls[1][0]).toBe(submitted);
  expect(record.mock.calls[2][0]).toBe(submitted);
  expect(refresh).toHaveBeenCalledOnce();
});

it("submits only the no-show date and refuses a differently typed receipt", async () => {
  record.mockResolvedValue({ status: "success", receipt: { tenancyId, version: 2, state: "planned" } });
  renderForm("no_show");
  fireEvent.click(screen.getByRole("button", { name: "Record a no-show" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The move-in event could not be confirmed.");
  expect(Object.fromEntries(record.mock.calls[0][0])).toEqual({ organizationId, expectedActorId: actorId, tenancyId, operationId,
    expectedVersion: "1", action: "no_show", eventOn: moveIn.plannedOn });
  expect(refresh).not.toHaveBeenCalled();
});

it("keeps a definitively refused appointment editable", async () => {
  record.mockResolvedValue({ status: "error", message: "Choose a date within the recorded lease." });
  renderForm("plan");
  fireEvent.click(screen.getByRole("button", { name: "Plan or reschedule handover" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Choose a date within the recorded lease.");
  expect(screen.getByLabelText("Appointment date")).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Retry same move-in event" })).not.toBeInTheDocument();
});
