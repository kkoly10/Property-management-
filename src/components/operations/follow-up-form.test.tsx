import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FollowUpForm } from "./follow-up-form";

const { record, refresh } = vi.hoisted(() => ({ record: vi.fn(), refresh: vi.fn() }));
vi.mock("@/lib/operations/follow-up-action", () => ({ recordFollowUpAction: record }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const actorId = "a0000000-0000-4000-8000-000000000001";
const successor = "a0000000-0000-4000-8000-000000000002";
const organizationId = "a0000000-0000-4000-8000-000000000003";
const resourceId = "a0000000-0000-4000-8000-000000000004";
const requestId = "a0000000-0000-4000-8000-000000000005";
const membershipId = "a0000000-0000-4000-8000-000000000006";
const dueOn = "2026-12-16";
const props = {
  actorId, organizationId, kind: "work_order", resourceId, requestId,
  detail: {
    revision: 4, isOpen: true, assigneeMembershipId: null, dueOn: null, waitingReason: null, assignmentEnded: false,
    candidates: [{ membershipId, label: "Current operator", isCurrentUser: true }],
  },
} as const;
const formProps = { ...props, detail: { ...props.detail, candidates: [...props.detail.candidates] } };

function fill() {
  fireEvent.change(screen.getByLabelText("Responsible teammate"), { target: { value: membershipId } });
  fireEvent.change(screen.getByLabelText("Follow-up date"), { target: { value: dueOn } });
  fireEvent.change(screen.getByLabelText("Waiting for"), { target: { value: "vendor" } });
}

function confirmed(form: FormData, patch: Record<string, unknown> = {}) {
  return {
    status: "confirmed",
    receipt: { organizationId, kind: "work_order", resourceId, actorId, operationId: form.get("operationId"),
      revision: 5, assigneeMembershipId: membershipId, dueOn, waitingReason: "vendor", ...patch },
  };
}

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

it("locks a lost save and verifies the original actor, submitted fields and operation on retry", async () => {
  record.mockRejectedValueOnce(new Error("lost response")).mockImplementationOnce((form: FormData) => confirmed(form));
  render(<FollowUpForm {...formProps} />);
  fill();
  fireEvent.click(screen.getByRole("button", { name: "Save follow-up" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("The follow-up could not be confirmed.");
  expect(screen.getByLabelText("Responsible teammate")).toBeDisabled();
  expect(screen.getByLabelText("Follow-up date")).toHaveValue(dueOn);
  expect(screen.getByRole("link", { name: "Check this follow-up" })).toHaveAttribute("href", `#follow-up-${resourceId}`);
  expect(screen.queryByRole("button", { name: "Save follow-up" })).not.toBeInTheDocument();
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Retry same follow-up" }));

  expect(await screen.findByRole("status")).toHaveTextContent("Follow-up saved.");
  expect(record).toHaveBeenCalledTimes(2);
  expect(record.mock.calls[1][0]).toBe(record.mock.calls[0][0]);
  expect(Object.fromEntries(record.mock.calls[0][0] as FormData)).toEqual({
    organizationId, expectedActorId: actorId, kind: "work_order", resourceId, requestId,
    assignee: membershipId, dueOn, waiting: "vendor", expectedRevision: "4", operationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
  });
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("keeps a fresh definitive refusal editable with the previously entered fields", async () => {
  record.mockResolvedValueOnce({ status: "rejected", message: "That teammate is no longer eligible for this property." });
  render(<FollowUpForm {...formProps} />);
  fill();
  fireEvent.click(screen.getByRole("button", { name: "Save follow-up" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("That teammate is no longer eligible for this property.");
  expect(screen.getByLabelText("Responsible teammate")).toHaveValue(membershipId);
  expect(screen.getByLabelText("Follow-up date")).toHaveValue(dueOn);
  expect(screen.getByLabelText("Waiting for")).toHaveValue("vendor");
  expect(screen.getByRole("button", { name: "Save follow-up" })).toBeEnabled();
});

it("does not unlock an unconfirmed save after a denied retry or allow replay from a new actor", async () => {
  record.mockResolvedValueOnce({ status: "unconfirmed" })
    .mockResolvedValueOnce({ status: "rejected", message: "This follow-up is no longer available in your property scope." });
  const { rerender } = render(<FollowUpForm {...formProps} />);
  fill();
  fireEvent.click(screen.getByRole("button", { name: "Save follow-up" }));
  const retry = await screen.findByRole("button", { name: "Retry same follow-up" });
  fireEvent.click(retry);

  expect(await screen.findByText("This follow-up is no longer available in your property scope.")).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("The follow-up could not be confirmed.");
  expect(screen.getByLabelText("Responsible teammate")).toBeDisabled();
  expect(refresh).not.toHaveBeenCalled();
  rerender(<FollowUpForm {...formProps} actorId={successor} />);
  expect(retry).toBeDisabled();
  expect(record).toHaveBeenCalledTimes(2);
});

it.each([{ resourceId: organizationId }, { actorId: successor }, { operationId: resourceId }, { revision: 6 }, { dueOn: null }])(
  "does not accept a success with mismatched receipt fields %j", async (patch) => {
    record.mockImplementationOnce((form: FormData) => confirmed(form, patch));
    render(<FollowUpForm {...formProps} />);
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Save follow-up" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The follow-up could not be confirmed.");
    expect(refresh).not.toHaveBeenCalled();
  },
);

it("leaves the saved details visible and writes unavailable when session verification is unavailable", () => {
  render(<FollowUpForm {...formProps} actorId={null} detail={{ ...formProps.detail, dueOn }} />);
  expect(screen.getByLabelText("Follow-up date")).toHaveValue(dueOn);
  expect(screen.getByRole("button", { name: "Save follow-up" })).toBeDisabled();
  expect(record).not.toHaveBeenCalled();
});
