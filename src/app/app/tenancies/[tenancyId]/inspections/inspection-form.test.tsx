import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { InspectionDetail } from "@/lib/tenancies/condition-inspection";
import { InspectionForm } from "./inspection-form";

const { save, push, refresh } = vi.hoisted(() => ({ save: vi.fn(), push: vi.fn(), refresh: vi.fn() }));
vi.mock("./actions", () => ({ saveInspectionAction: save }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const tenancyId = "20000000-0000-4000-8000-000000000002";
const id = "30000000-0000-4000-8000-000000000003";
const operationId = "40000000-0000-4000-8000-000000000004";
const actorId = "50000000-0000-4000-8000-000000000005";
const path = `/app/tenancies/${tenancyId}/inspections`;
const href = `${path}?inspection=${id}`;
const draft: InspectionDetail = {
  id, version: 1, purpose: "move_out", observedOn: "2026-12-10", finalizedAt: null,
  checklist: [{ label: "Kitchen", condition: "good", notes: "Counters clean" }], notes: "Observed in person",
};

function form(inspection: InspectionDetail | null = draft) {
  render(<InspectionForm organizationId={organizationId} actorId={actorId} tenancyId={tenancyId} id={id}
    operationId={operationId} inspection={inspection} />);
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  window.history.replaceState(null, "", path);
});

it("retains the exact finalize attempt through a lost response and a rejected retry", async () => {
  window.history.replaceState(null, "", href);
  save.mockRejectedValueOnce(new TypeError("Disconnected"))
    .mockResolvedValueOnce({ status: "error", message: "Reopen the inspection with the intended account." })
    .mockResolvedValueOnce({ status: "success", receipt: { id, version: 2, finalizedAt: "2026-12-11T14:21:54.123456+00:00" } });
  form();
  fireEvent.change(screen.getByLabelText("Inspection notes"), { target: { value: "Retained report notes" } });
  fireEvent.click(screen.getByRole("button", { name: "Finalize inspection" }));

  const retry = await screen.findByRole("button", { name: "Retry same inspection save" });
  await waitFor(() => expect(retry).toHaveFocus());
  expect(screen.getByRole("link", { name: "Check saved inspection" })).toHaveAttribute("href", href);
  expect(screen.getByRole("link", { name: "Check saved inspection" })).toHaveAttribute("target", "_blank");
  expect(screen.getByLabelText("Inspection notes")).toBeDisabled();
  expect(screen.getByLabelText("Inspection notes")).toHaveValue("Retained report notes");
  expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
  const submitted: FormData = save.mock.calls[0][0];
  expect(Object.fromEntries(submitted)).toEqual({ organizationId, expectedActorId: actorId, tenancyId, id, operationId,
    expectedVersion: "1", purpose: "move_out", observedOn: "2026-12-10", itemLabel: "Kitchen", itemCondition: "good",
    itemNotes: "Counters clean", notes: "Retained report notes", command: "finalize" });

  fireEvent.click(retry);
  expect(await screen.findByText(/The latest retry was rejected/)).toBeVisible();
  expect(screen.getByLabelText("Observed date")).toBeDisabled();
  fireEvent.click(retry);
  expect(await screen.findByText(/Inspection save confirmed/)).toBeVisible();
  expect(save.mock.calls.map(([captured]) => captured)).toEqual([submitted, submitted, submitted]);
  expect(refresh).toHaveBeenCalledOnce();
  expect(push).not.toHaveBeenCalled();
});

it("keeps a wrong receipt in recovery and opens the new draft after its matching receipt", async () => {
  save.mockResolvedValueOnce({ status: "success", receipt: { id, version: 2, finalizedAt: null } })
    .mockResolvedValueOnce({ status: "success", receipt: { id, version: 1, finalizedAt: null } });
  form(null);
  fireEvent.change(screen.getByLabelText("Observed date"), { target: { value: "2026-12-10" } });
  fireEvent.change(screen.getByLabelText("Room or item"), { target: { value: "Kitchen" } });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  const retry = await screen.findByRole("button", { name: "Retry same inspection save" });
  expect(push).not.toHaveBeenCalled();
  expect(save.mock.calls[0][0].get("command")).toBe("draft");
  fireEvent.click(retry);
  expect(await screen.findByText(/Inspection save confirmed/)).toBeVisible();
  expect(save.mock.calls[1][0]).toBe(save.mock.calls[0][0]);
  expect(push).toHaveBeenCalledWith(href);
});

it("allows edits after a definite initial rejection", async () => {
  save.mockResolvedValueOnce({ status: "error", message: "Check the observed date, checklist and notes." });
  form();
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Check the observed date, checklist and notes.");
  expect(screen.getByLabelText("Observed date")).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Retry same inspection save" })).toBeNull();
});
