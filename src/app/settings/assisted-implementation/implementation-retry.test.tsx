import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ context: vi.fn(), getUser: vi.fn(), rpc: vi.fn(), revalidate: vi.fn(), redirect: vi.fn(), push: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect, useRouter: () => ({ push: mocks.push }) }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser }, rpc: mocks.rpc }) }));

import * as actions from "./actions";
import { CutoverReviewForm } from "./cutover-review-form";
import { ImplementationForm } from "./implementation-form";
import { ImportStageForm } from "./import-stage-form";
import { PossessionStageForm } from "./possession-stage-form";

const [organizationId, assessmentId, operationKey, refreshedKey, importJobId, validationReceiptId] = Array.from({ length: 6 },
  (_, index) => `a0000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`);
const proofHash = "a".repeat(64);
const transportFailure = { data: null, error: { code: "", message: "Unconfirmed" }, status: 0 };
const propertyId = "a0000000-0000-4000-8000-000000000007";
const reviewId = "a0000000-0000-4000-8000-000000000008";
const possessionCursor = "a0000000-0000-4000-8000-000000000009";
const actorId = "a0000000-0000-4000-8000-000000000010";
const path = "/settings/assisted-implementation";
const recordedAt = "2026-12-11T05:00:00+00:00";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId, roleCode: "org_owner" } });
  mocks.getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  mocks.rpc.mockResolvedValue(transportFailure);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function retry(label: string) {
  fireEvent.click(screen.getByRole("button", { name: label }));
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2));
  expect(mocks.rpc.mock.calls[1]).toEqual(mocks.rpc.mock.calls[0]);
  expect(mocks.revalidate).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
}

it("holds the typed claim reference and original operation across an unconfirmed response", async () => {
  const view = render(<ImplementationForm organizationId={organizationId} operationKey={operationKey} requestedImport={importJobId} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Assessment reference" }), { target: { value: assessmentId.toUpperCase() } });
  fireEvent.click(screen.getByRole("button", { name: "Link assessment to workspace" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Retry the same action.");
  expect(screen.getByText(assessmentId, { exact: true })).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Assessment reference" })).not.toBeInTheDocument();
  view.rerender(<ImplementationForm organizationId={organizationId} operationKey={refreshedKey} requestedImport={importJobId} />);
  await retry("Link the same assessment");
  expect(mocks.rpc).toHaveBeenLastCalledWith("claim_assisted_workspace", {
    p_organization_id: organizationId, p_assessment_id: assessmentId, p_operation_key: operationKey,
  });
});

it("navigates after the first confirmed hold without issuing a retry or catching a redirect", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: { actionId: validationReceiptId, state: "held", version: 1, recordedAt }, error: null, status: 200 });
  render(<ImportStageForm organizationId={organizationId} actorId={actorId} assessmentId={assessmentId} importJobId={importJobId}
    proofHash={proofHash} version={0} nextState="held" operationKey={operationKey} />);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Hold for owner review" }));
  await waitFor(() => expect(mocks.push).toHaveBeenCalledExactlyOnceWith(`${path}?importJob=${importJobId}`));
  expect(mocks.rpc).toHaveBeenCalledOnce();
  expect(mocks.revalidate.mock.calls).toEqual([[path], [`/app/imports/${importJobId}`]]);
  expect(mocks.redirect).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("does not navigate on a confirmation for a different operation key", async () => {
  vi.spyOn(actions, "saveAssistedImportStage").mockResolvedValueOnce({ status: "confirmed", operationKey: refreshedKey });
  render(<ImportStageForm organizationId={organizationId} actorId={actorId} assessmentId={assessmentId} importJobId={importJobId}
    proofHash={proofHash} version={0} nextState="held" operationKey={operationKey} />);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Hold for owner review" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Retry the same action.");
  expect(mocks.push).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Retry the same hold" })).toBeEnabled();
});

it("replays the exact validation revision, hash and operation", async () => {
  const props = { organizationId, validation: { assessmentId, importJobId, validationHash: proofHash, revision: 3 } };
  const view = render(<ImplementationForm {...props} operationKey={operationKey} />);
  fireEvent.click(screen.getByRole("button", { name: "Record exact validation" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Retry the same action.");
  view.rerender(<ImplementationForm {...props} operationKey={refreshedKey} />);
  await retry("Record exact validation again");
  expect(mocks.rpc).toHaveBeenLastCalledWith("record_assisted_import_validation", {
    p_organization_id: organizationId, p_assessment_id: assessmentId, p_operation_key: operationKey,
    p_import_job_id: importJobId, p_expected_validation_hash: proofHash, p_expected_revision: 3,
  });
});

it("retains the exact cutover confirmation and selected property through a refreshed form", async () => {
  const props = { organizationId, assessmentId, validationReceiptId, proofHash };
  const continuation = { returnImportJobId: importJobId, returnPropertyId: propertyId, returnTenancyAfter: possessionCursor };
  const view = render(<CutoverReviewForm {...props} operationKey={operationKey} continuation={continuation} />);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Record cutover review" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Retry the same action.");
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  view.rerender(<CutoverReviewForm {...props} operationKey={refreshedKey}
    continuation={{ returnImportJobId: importJobId, returnPropertyAfter: possessionCursor }} />);
  const retryButton = screen.getByRole<HTMLButtonElement>("button", { name: "Record cutover review again" });
  const payload = new FormData(retryButton.form!);
  expect(payload.get("returnImportJobId")).toBe(importJobId);
  expect(payload.get("returnPropertyId")).toBe(propertyId);
  expect(payload.get("returnTenancyAfter")).toBe(possessionCursor);
  expect(payload.has("returnPropertyAfter")).toBe(false);
  await retry("Record cutover review again");
  expect(mocks.rpc).toHaveBeenLastCalledWith("record_assisted_cutover_review", {
    p_organization_id: organizationId, p_assessment_id: assessmentId, p_operation_key: operationKey,
    p_validation_receipt_id: validationReceiptId, p_expected_proof_hash: proofHash, p_review_confirmed: true,
  });
});

it("retains a captured cancellation after the browser loses the Server Action response", async () => {
  const action = vi.spyOn(actions, "saveAssistedImportStage").mockRejectedValueOnce(new TypeError("Transport closed"));
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "MFA_REQUIRED" }, status: 403 })
    .mockResolvedValueOnce({ data: { actionId: validationReceiptId, state: "canceled", version: 4, recordedAt }, error: null, status: 200 });
  const props = { organizationId, actorId, assessmentId, importJobId, proofHash, version: 3, nextState: "canceled" } as const;
  const view = render(<ImportStageForm {...props} operationKey={operationKey} />);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Cancel staged import" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Retry the same action.");
  expect(screen.getByRole("checkbox")).toBeDisabled();
  await waitFor(() => expect(screen.getByRole("button", { name: "Retry the same cancellation" })).toHaveFocus());
  view.rerender(<ImportStageForm {...props} operationKey={refreshedKey} />);
  fireEvent.click(screen.getByRole("button", { name: "Retry the same cancellation" }));
  expect(await screen.findByText(/The latest retry was rejected/)).toHaveTextContent("Verify with your authenticator and try again.");
  expect(mocks.push).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Retry the same cancellation" }));
  await waitFor(() => expect(mocks.push).toHaveBeenCalledExactlyOnceWith(`${path}?importJob=${importJobId}`));
  expect(action).toHaveBeenCalledTimes(3);
  for (const [form] of action.mock.calls) {
    expect(Object.fromEntries(form)).toEqual({ organizationId, expectedActorId: actorId, assessmentId, importJobId,
      proofHash, operationKey, version: "3", state: "canceled", confirmed: "on" });
  }
  expect(mocks.rpc).toHaveBeenLastCalledWith("record_assisted_import_stage", {
    p_organization_id: organizationId, p_assessment_id: assessmentId, p_import_job_id: importJobId,
    p_operation_key: operationKey, p_expected_version: 3, p_expected_proof_hash: proofHash, p_state: "canceled", p_confirmed: true,
  });

});

it.each([
  ["held", undefined, possessionCursor, "Hold scheduled possession", "Retry the same hold"],
  ["released", possessionCursor, undefined, "Release possession hold", "Retry the same release"],
] as const)("retains the original %s payload and return cursor through a refreshed form", async (state, cursor, refreshedCursor, label, retryLabel) => {
  const action = vi.spyOn(actions, "saveAssistedPossessionStage").mockRejectedValueOnce(new TypeError("Transport closed"));
  mocks.rpc.mockResolvedValueOnce({ data: { stageActionId: reviewId, state, version: 4, recordedAt }, error: null, status: 200 });
  const props = { organizationId, actorId, importJobId, propertyId, reviewId, proofHash, version: 3, state };
  const view = render(<PossessionStageForm {...props} operationKey={operationKey} possessionAfter={cursor} />);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: label }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Retry the same action.");
  view.rerender(<PossessionStageForm {...props} operationKey={refreshedKey} possessionAfter={refreshedCursor} />);
  expect(screen.getByRole("checkbox")).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: retryLabel }));
  await waitFor(() => expect(mocks.push).toHaveBeenCalledExactlyOnceWith(
    `${path}?possessionProperty=${propertyId}&importJob=${importJobId}${cursor ? `&possessionAfter=${cursor}` : ""}#scheduled-possession`,
  ));
  expect(action).toHaveBeenCalledTimes(2);
  for (const [form] of action.mock.calls) {
    expect(Object.fromEntries(form)).toEqual({ organizationId, expectedActorId: actorId, importJobId, propertyId, reviewId,
      proofHash, operationKey, version: "3", state, confirmed: "on", ...(cursor ? { possessionAfter: cursor } : {}) });
  }
  expect(mocks.rpc).toHaveBeenLastCalledWith("record_assisted_possession_stage", {
    p_organization_id: organizationId, p_import_job_id: importJobId, p_property_id: propertyId, p_review_id: reviewId,
    p_proof_hash: proofHash, p_expected_version: 3, p_state: state, p_confirmed: true, p_operation_key: operationKey,
  });
});

it("does not carry a lost possession receipt to a different property, import, review or action", async () => {
  const props = { organizationId, actorId, importJobId, propertyId, reviewId, proofHash, version: 3, state: "released" } as const;
  const view = render(<PossessionStageForm {...props} operationKey={operationKey} possessionAfter={possessionCursor} />);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Release possession hold" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Retry the same action.");

  const mismatches = [{ propertyId: assessmentId }, { importJobId: assessmentId }, { organizationId: assessmentId }, { actorId: assessmentId },
    { reviewId: assessmentId }, { proofHash: "b".repeat(64) }, { version: 4 }, { state: "held" as const }];
  for (const changes of mismatches) {
    view.rerender(<PossessionStageForm {...props} {...changes} operationKey={refreshedKey} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Retry the same/ })).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox")).not.toBeChecked();
  }
  expect(mocks.rpc).toHaveBeenCalledOnce();
});
