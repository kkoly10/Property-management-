import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { InspectionAppointment } from "@/lib/tenancies/inspection-appointments";
import { InspectionAppointmentForm } from "./appointment-form";

const { save, push, refresh } = vi.hoisted(() => ({ save: vi.fn(), push: vi.fn(), refresh: vi.fn() }));
vi.mock("./appointment-actions", () => ({ recordInspectionAppointmentAction: save }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const tenancyId = "20000000-0000-4000-8000-000000000002";
const id = "30000000-0000-4000-8000-000000000003";
const operationId = "40000000-0000-4000-8000-000000000004";
const actorId = "50000000-0000-4000-8000-000000000005";
const assigneeMembershipId = "60000000-0000-4000-8000-000000000006";
const path = `/app/tenancies/${tenancyId}/inspections`;
const timeZone = "America/New_York";
const scheduledLocal = "2026-12-20T10:45";
const receipt = { id, version: 2, status: "scheduled" };
const appointment: InspectionAppointment = {
  id, purpose: "periodic", scheduledLocal: "2026-12-19T14:30", startsAt: "2026-12-19T19:30:00Z",
  timeZone, status: "scheduled", version: 1, inspectionId: null, cancellationReason: null,
  assigneeMembershipId: null, assigneeLabel: null, assignmentEnded: false, episodeEnded: false,
};

function form() {
  render(<InspectionAppointmentForm command="change" organizationId={organizationId} actorId={actorId} tenancyId={tenancyId}
    appointment={appointment} operationId={operationId} timeZone={timeZone} candidates={[{ membershipId: assigneeMembershipId, label: "Staff operator" }]} />);
  return screen.getByRole("button", { name: "Save appointment changes", exact: true });
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  window.history.replaceState(null, "", path);
});

it("locks the original reschedule through a lost response and a rejected replay", async () => {
  const href = `${path}#inspection-appointment-${id}`;
  window.history.replaceState(null, "", href);
  save.mockRejectedValueOnce(new TypeError("Disconnected"))
    .mockResolvedValueOnce({ status: "error", message: "Sign in as the original operator to save this appointment." })
    .mockResolvedValueOnce({ status: "success", receipt });
  const submit = form();
  const time = screen.getByLabelText(`Appointment start (${timeZone})`);
  const staff = screen.getByLabelText("Assigned staff");
  fireEvent.change(time, { target: { value: scheduledLocal } });
  fireEvent.change(staff, { target: { value: assigneeMembershipId } });
  fireEvent.click(submit);

  const retry = await screen.findByRole("button", { name: "Retry same appointment save" });
  await waitFor(() => expect(retry).toHaveFocus());
  const check = screen.getByRole("link", { name: "Check saved appointment" });
  expect(check).toHaveAttribute("href", href);
  expect(check).toHaveAttribute("target", "_blank");
  expect(time).toBeDisabled();
  expect(time).toHaveValue(scheduledLocal);
  expect(staff).toBeDisabled();
  expect(staff).toHaveValue(assigneeMembershipId);
  expect(submit).toBeDisabled();
  const submitted: FormData = save.mock.calls[0][0];
  expect(Object.fromEntries(submitted)).toEqual({ organizationId, expectedActorId: actorId, tenancyId, id, operationId,
    expectedVersion: "1", command: "change", scheduledLocal, assigneeMembershipId });

  fireEvent.click(retry);
  expect(await screen.findByText(/The latest retry was rejected/)).toBeVisible();
  expect(time).toBeDisabled();
  expect(push).not.toHaveBeenCalled();
  fireEvent.click(retry);
  expect(await screen.findByText(/Appointment save confirmed/)).toBeVisible();
  expect(save.mock.calls[1][0]).toBe(submitted);
  expect(save.mock.calls[2][0]).toBe(submitted);
  expect(push).toHaveBeenCalledWith(`${path}#inspection-appointments`);
  expect(refresh).toHaveBeenCalledOnce();
});

it("allows corrections after a definite first rejection and stays on the form for a mismatched receipt", async () => {
  save.mockResolvedValueOnce({ status: "error", message: "Choose a future time in the property's time zone." })
    .mockResolvedValueOnce({ status: "success", receipt: { ...receipt, status: "canceled" } });
  const submit = form();
  const time = screen.getByLabelText(`Appointment start (${timeZone})`);
  fireEvent.click(submit);
  expect(await screen.findByRole("alert")).toHaveTextContent("Choose a future time");
  expect(time).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Retry same appointment save" })).toBeNull();
  fireEvent.change(time, { target: { value: scheduledLocal } });
  fireEvent.click(submit);
  expect(await screen.findByRole("button", { name: "Retry same appointment save" })).toBeVisible();
  expect(time).toBeDisabled();
  expect(save.mock.calls[1][0].get("scheduledLocal")).toBe(scheduledLocal);
  expect(push).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});
