import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { workspaceClosureSettingsPath as page } from "@/lib/validation/workspace-archive-filename";
import { IntakeActionForm } from "./intake-action-form";

const mocks = vi.hoisted(() => ({ save: vi.fn(), push: vi.fn(), refresh: vi.fn() }));
vi.mock("./actions", () => ({ saveWorkspaceIntakeAction: mocks.save }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }) }));

const props = {
  organizationId: "10000000-0000-4000-8000-000000000001",
  expectedActorId: "10000000-0000-4000-8000-000000000002",
  caseId: "10000000-0000-4000-8000-000000000003", version: 1, caseVersion: 2,
  operationId: "10000000-0000-4000-8000-000000000004", action: "pause" as const,
};
const refreshedId = "10000000-0000-4000-8000-000000000005";

beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, "", page);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

it.each([
  ["pause", "Pause workspace intake", "Retry the same pause"],
  ["resume", "Resume workspace intake", "Retry the same resume"],
] as const)("replays an unconfirmed %s with the original operation and confirmation", async (action, label, retryLabel) => {
  const control = action === "pause" ? { caseId: props.caseId, caseVersion: props.caseVersion } : { caseId: "", caseVersion: "" as const };
  mocks.save.mockRejectedValueOnce(new TypeError("Disconnected"))
    .mockResolvedValueOnce({ status: "confirmed", operationKey: props.operationId });
  const view = render(<IntakeActionForm {...props} {...control} action={action} />);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: label }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Retry the same action.");
  view.rerender(<IntakeActionForm {...props} {...control} action={action} operationId={refreshedId} />);
  expect(screen.getByRole("checkbox")).toBeDisabled();
  const retry = screen.getByRole("button", { name: retryLabel });
  await waitFor(() => expect(retry).toHaveFocus());
  fireEvent.click(retry);
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
  expect(mocks.push).not.toHaveBeenCalled();
  expect(mocks.save.mock.calls.map(([form]) => Object.fromEntries(form))).toEqual(Array.from({ length: 2 }, () => ({
    organizationId: props.organizationId, expectedActorId: props.expectedActorId, operationId: props.operationId,
    intakeVersion: "1", intakeAction: action, caseId: control.caseId, caseVersion: String(control.caseVersion), confirmed: "on",
  })));
});

it("retains the canonical MFA recovery link when a definitive response requires verification", async () => {
  const recoveryHref = `/settings/security/mfa?returnTo=${encodeURIComponent(page)}`;
  mocks.save.mockResolvedValueOnce({ status: "rejected", error: "Verify with your authenticator before changing intake.", recoveryHref });
  render(<IntakeActionForm {...props} />);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Pause workspace intake" }));
  expect(await screen.findByRole("link", { name: "Continue to security check" })).toHaveAttribute("href", recoveryHref);
  expect(screen.queryByRole("button", { name: "Retry the same pause" })).not.toBeInTheDocument();
});

it("does not expose a captured retry after the signed-in actor changes", async () => {
  mocks.save.mockResolvedValueOnce({ status: "uncertain" });
  const view = render(<IntakeActionForm {...props} />);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Pause workspace intake" }));
  expect(await screen.findByRole("button", { name: "Retry the same pause" })).toBeVisible();
  view.rerender(<IntakeActionForm {...props} expectedActorId={refreshedId} operationId={refreshedId} />);
  expect(screen.queryByRole("button", { name: "Retry the same pause" })).not.toBeInTheDocument();
  expect(screen.getByRole("checkbox")).not.toBeChecked();
  expect(mocks.save).toHaveBeenCalledOnce();
});
