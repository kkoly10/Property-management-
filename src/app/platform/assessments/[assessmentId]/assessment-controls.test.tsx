import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(), revalidate: vi.fn(), redirect: vi.fn(() => { throw new Error("Next.js redirect"); }),
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));

import { updateAssessment } from "./actions";
import { AssessmentControl } from "./assessment-controls";
import type { AssessmentUpdate } from "@/lib/validation/enterprise-assessment";

const [assessmentId, otherAssessmentId, originalAssignee, nextAssignee, operationKey, refreshedKey] = Array.from({ length: 6 },
  (_, index) => `a0000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`);
const revision = 5;
const queue = "/platform/assessments";
const exactReceipt = { assessmentId, revision: revision + 1, status: "reviewing" };

function form(action: AssessmentUpdate["action"], assignedActorId?: string) {
  const formData = new FormData();
  Object.entries({ assessmentId, revision: String(revision), action, operationKey }).forEach(([key, value]) => formData.set(key, value));
  if (assignedActorId !== undefined) formData.set("assignedActorId", assignedActorId);
  return formData;
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it("retries the exact assignment from the form after an unconfirmed result", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, status: 503, error: { code: "PGRST002", message: "Unavailable" } })
    .mockResolvedValueOnce({ data: null, status: 200, error: null });
  const assignees = [{ actorId: originalAssignee, label: "Original reviewer" }, { actorId: nextAssignee, label: "Requested reviewer" }];
  const props = { assessmentId, revision, action: "assign" as const, assignedActorId: originalAssignee };
  const view = render(<AssessmentControl {...props} assignees={assignees} operationKey={operationKey} />);
  const field = screen.getByRole("combobox", { name: "Responsible staff member" });
  fireEvent.change(field, { target: { value: nextAssignee } });
  fireEvent.click(screen.getByRole("button", { name: "Save assignment" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The update could not be confirmed.");
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  expect(screen.getByText("Requested assignment · Requested reviewer")).toBeVisible();

  view.rerender(<AssessmentControl {...props} assignees={assignees.slice(0, 1)} operationKey={refreshedKey} />);
  expect(screen.getByText("Requested assignment · Previously selected staff member")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Save assignment again" }));
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2));
  for (const [rpc, args] of mocks.rpc.mock.calls) {
    expect(rpc).toBe("update_enterprise_assessment");
    expect(args).toEqual({ p_assessment_id: assessmentId, p_expected_revision: revision, p_action: "assign",
      p_assigned_actor_id: nextAssignee, p_operation_key: operationKey });
  }
  expect(mocks.revalidate).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it.each([
  ["empty", null],
  ["wrong case", { ...exactReceipt, assessmentId: otherAssessmentId }],
  ["wrong revision", { ...exactReceipt, revision: revision + 2 }],
  ["wrong status", { ...exactReceipt, status: "closed" }],
  ["wrong assignment state", { ...exactReceipt, status: "new" }],
])("preserves retry data for a %s intake receipt", async (_label, data) => {
  mocks.rpc.mockResolvedValue({ data, status: 200, error: null });
  await expect(updateAssessment({ error: "" }, form("assign", nextAssignee))).resolves.toMatchObject({
    retry: { assessmentId, expectedRevision: revision, action: "assign", assignedActorId: nextAssignee, operationKey },
  });
  expect(mocks.revalidate).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it.each([
  ["assign", nextAssignee, "reviewing"],
  ["assign", null, "new"],
  ["assign", null, "contacted"],
  ["assign", nextAssignee, "accepted"],
  ["assign", nextAssignee, "validation_handoff"],
  ["contact", null, "contacted"],
  ["accept", null, "accepted"],
  ["handoff", null, "validation_handoff"],
  ["close", null, "closed"],
] as const)("redirects only after an exact %s confirmation for %s with status %s", async (action, assignee, status) => {
  mocks.rpc.mockResolvedValue({ data: { ...exactReceipt, status }, status: 200, error: null });
  const input = form(action, assignee ?? undefined);
  input.set("assessmentId", assessmentId.toUpperCase());
  await expect(updateAssessment({ error: "" }, input)).rejects.toThrow("Next.js redirect");
  expect(mocks.revalidate).toHaveBeenCalledExactlyOnceWith(queue);
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith(`${queue}/${assessmentId}`);
});

it("accepts the matching receipt after retrying a thrown RPC response with the same handoff command", async () => {
  mocks.rpc.mockRejectedValueOnce(new Error("RPC response unavailable"))
    .mockResolvedValueOnce({ data: { ...exactReceipt, status: "validation_handoff" }, error: null, status: 200 });
  const request = form("handoff");
  const result = await updateAssessment({ error: "" }, request);
  expect(result).toMatchObject({ retry: { assessmentId, expectedRevision: revision, action: "handoff", assignedActorId: null, operationKey } });
  expect(mocks.redirect).not.toHaveBeenCalled();
  await expect(updateAssessment(result, request)).rejects.toThrow("Next.js redirect");
  expect(mocks.rpc.mock.calls[1]).toEqual(mocks.rpc.mock.calls[0]);
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith(`${queue}/${assessmentId}`);
});

it("shows the reassigned reviewer's scope denial when PostgREST maps P0002 to HTTP 500", async () => {
  mocks.rpc.mockResolvedValue({ data: null, status: 500, error: { code: "P0002", message: "ASSESSMENT_NOT_FOUND" } });
  render(<AssessmentControl assessmentId={assessmentId} revision={revision} action="close" operationKey={operationKey} />);
  fireEvent.click(screen.getByRole("button", { name: "Close assessment" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The assessment could not be updated. Refresh and try again.");
  expect(screen.queryByRole("button", { name: "Close assessment again" })).not.toBeInTheDocument();
  expect(mocks.revalidate).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it.each([
  ["MFA_STEP_UP_REQUIRED", 403, "Verify with MFA and try again."],
  ["ASSESSMENT_REVISION_CHANGED", 409, "Someone updated this assessment. Refresh before continuing."],
  ["ASSESSMENT_TRANSITION_UNAVAILABLE", 400, "This action is unavailable at the current stage. Refresh and review the assessment."],
  ["ASSESSMENT_ASSIGNEE_UNAVAILABLE", 404, "That staff member is unavailable. Refresh and choose an active reviewer."],
  ["ASSESSMENT_NOT_FOUND", 404, "The assessment could not be updated. Refresh and try again."],
  ["NOT_PLATFORM_ADMIN", 403, "The assessment could not be updated. Refresh and try again."],
] as const)("preserves the explicit %s denial", async (message, status, error) => {
  mocks.rpc.mockResolvedValue({ data: null, status, error: { message } });
  await expect(updateAssessment({ error: "" }, form("assign", nextAssignee))).resolves.toEqual({ error });
  expect(mocks.revalidate).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});
