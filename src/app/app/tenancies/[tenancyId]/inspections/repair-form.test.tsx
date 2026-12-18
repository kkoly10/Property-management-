import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { InspectionRepairForm } from "./repair-form";

const createRepair = vi.hoisted(() => vi.fn());
vi.mock("./delivery-action", () => ({ createInspectionRepair: createRepair }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const tenancyId = "20000000-0000-4000-8000-000000000002";
const inspectionId = "30000000-0000-4000-8000-000000000003";
const actorId = "40000000-0000-4000-8000-000000000004";
const requestId = "50000000-0000-4000-8000-000000000005";
const otherId = "60000000-0000-4000-8000-000000000006";
const title = "Repair the window latch";
const description = "Replace the latch and verify the window closes.";
const finding = { index: 1, label: "Window latch" };
const secondFinding = { index: 2, label: "Closet door" };
const receipt = { organizationId, tenancyId, inspectionId, expectedActorId: actorId,
  itemIndex: finding.index, title, description, requestId };
const rejection = "This finding already has a maintenance request. Reload to open it.";
const success = "Maintenance request created.";
const retryLabel = "Retry same repair request";

function form(findings = [finding], expectedActorId = actorId, selectedInspectionId = inspectionId) {
  return <InspectionRepairForm organizationId={organizationId} actorId={expectedActorId}
    tenancyId={tenancyId} inspectionId={selectedInspectionId} findings={findings} />;
}

function fillForm(text = description, index = finding.index) {
  const select = screen.getByRole("combobox", { name: "Finding" });
  const titleInput = screen.getByRole("textbox", { name: "Title" });
  const instructions = screen.getByRole("textbox", { name: "Repair instructions" });
  fireEvent.change(select, { target: { value: String(index) } });
  fireEvent.change(titleInput, { target: { value: ` ${title} ` } });
  fireEvent.change(instructions, { target: { value: ` ${text} ` } });
  return { select, titleInput, instructions };
}

afterEach(() => {
  cleanup();
  createRepair.mockReset();
});

it("retries the exact normalized request after the last finding becomes linked in a refreshed projection", async () => {
  createRepair.mockRejectedValueOnce(new TypeError("Disconnected"))
    .mockResolvedValueOnce({ status: "error", message: rejection })
    .mockResolvedValueOnce({ status: "success", receipt: { ...receipt, itemIndex: 2 } })
    .mockResolvedValueOnce({ status: "success", receipt });
  const { container, rerender } = render(form());
  const { select, titleInput, instructions } = fillForm();
  const element = container.querySelector("form")!;
  fireEvent.submit(element);
  const retry = await screen.findByRole("button", { name: retryLabel });
  // Focus moves in an effect after the failed request settles, so wait for it as the sibling forms do.
  await waitFor(() => expect(retry).toHaveFocus());

  rerender(form([]));
  expect(select).toHaveValue("1");
  expect(screen.getByRole("option", { name: finding.label })).toBeDisabled();
  expect(instructions).toHaveValue(` ${description} `);
  for (const control of [select, titleInput, instructions]) expect(control).toBeDisabled();
  fireEvent.submit(element);
  expect(createRepair).toHaveBeenCalledOnce();

  fireEvent.click(retry);
  expect(await screen.findByText(`The latest retry was rejected. ${rejection}`)).toBeVisible();
  fireEvent.click(retry);
  await screen.findByRole("button", { name: retryLabel });
  expect(screen.queryByText(success)).not.toBeInTheDocument();
  expect(instructions).toBeDisabled();
  fireEvent.click(retry);
  expect(await screen.findByText(success)).toBeVisible();
  expect(screen.queryByRole("combobox", { name: "Finding" })).not.toBeInTheDocument();
  expect(createRepair).toHaveBeenCalledTimes(4);
  for (const [fields] of createRepair.mock.calls) {
    expect(fields).toBe(createRepair.mock.calls[0][0]);
    expect(Object.fromEntries(fields)).toEqual({
      organizationId, tenancyId, inspectionId, expectedActorId: actorId, itemIndex: "1", title, description,
    });
  }
});

it("allows a distinct available finding after the first receipt and removes the linked choice", async () => {
  createRepair.mockResolvedValueOnce({ status: "success", receipt })
    .mockResolvedValueOnce({ status: "success", receipt: { ...receipt, itemIndex: 2, requestId: otherId } });
  const { container, rerender } = render(form([finding, secondFinding]));
  fillForm();
  fireEvent.submit(container.querySelector("form")!);
  expect(await screen.findByText(success)).toBeVisible();
  expect(screen.queryByRole("option", { name: finding.label })).not.toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "Finding" })).toBeDisabled();

  rerender(form([secondFinding]));
  expect(screen.getByRole("combobox", { name: "Finding" })).toBeEnabled();
  fillForm(description, 2);
  fireEvent.submit(container.querySelector("form")!);
  expect(await screen.findByText(success)).toBeVisible();
  expect(createRepair.mock.calls[1][0]).not.toBe(createRepair.mock.calls[0][0]);
  expect(createRepair.mock.calls[1][0].get("itemIndex")).toBe("2");
});

it("keeps the operator's uncommitted instructions editable after a definite first refusal", async () => {
  createRepair.mockResolvedValue({ status: "error", message: rejection });
  const { container } = render(form());
  const { instructions } = fillForm();
  fireEvent.submit(container.querySelector("form")!);
  expect(await screen.findByRole("alert")).toHaveTextContent(rejection);
  expect(screen.queryByRole("button", { name: retryLabel })).not.toBeInTheDocument();
  expect(instructions).toBeEnabled();
  expect(instructions).toHaveValue(` ${description} `);
});

it.each([[otherId, inspectionId], [actorId, otherId]])(
  "does not carry a frozen attempt to a different verified actor or selected inspection", async (currentActor, selectedInspection) => {
    createRepair.mockResolvedValue({ status: "uncertain" });
    const { container, rerender } = render(form());
    fillForm();
    fireEvent.submit(container.querySelector("form")!);
    await screen.findByRole("button", { name: retryLabel });
    rerender(form([finding], currentActor, selectedInspection));
    expect(screen.queryByRole("button", { name: retryLabel })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Repair instructions" })).toHaveValue("");
    expect(createRepair).toHaveBeenCalledOnce();
  },
);
