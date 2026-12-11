import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ context: vi.fn(), rpc: vi.fn(), revalidate: vi.fn(), redirect: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));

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

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId, roleCode: "org_owner" } });
  mocks.rpc.mockResolvedValue(transportFailure);
});
afterEach(cleanup);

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

it("retains the exact cutover confirmation rather than a reset checkbox", async () => {
  const props = { organizationId, assessmentId, validationReceiptId, proofHash };
  const view = render(<CutoverReviewForm {...props} operationKey={operationKey} />);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Record cutover review" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Retry the same action.");
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  view.rerender(<CutoverReviewForm {...props} operationKey={refreshedKey} />);
  await retry("Record cutover review again");
  expect(mocks.rpc).toHaveBeenLastCalledWith("record_assisted_cutover_review", {
    p_organization_id: organizationId, p_assessment_id: assessmentId, p_operation_key: operationKey,
    p_validation_receipt_id: validationReceiptId, p_expected_proof_hash: proofHash, p_review_confirmed: true,
  });
});

it("retries the already-confirmed cancellation with its original operation and proof", async () => {
  const props = { organizationId, assessmentId, importJobId, proofHash, version: 3, nextState: "canceled" } as const;
  const view = render(<ImportStageForm {...props} operationKey={operationKey} />);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Cancel staged import" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Retry the same action.");
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  view.rerender(<ImportStageForm {...props} operationKey={refreshedKey} />);
  await retry("Retry the same cancellation");
  expect(mocks.rpc).toHaveBeenLastCalledWith("record_assisted_import_stage", {
    p_organization_id: organizationId, p_assessment_id: assessmentId, p_import_job_id: importJobId,
    p_operation_key: operationKey, p_expected_version: 3, p_expected_proof_hash: proofHash, p_state: "canceled", p_confirmed: true,
  });

  view.rerender(<ImportStageForm {...props} importJobId={validationReceiptId} operationKey={refreshedKey} />);
  expect(screen.queryByRole("button", { name: "Retry the same cancellation" })).not.toBeInTheDocument();
  expect(screen.getByRole("checkbox")).not.toBeChecked();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it.each([
  ["held", undefined, possessionCursor, "Hold scheduled possession", "Retry the same hold"],
  ["released", possessionCursor, undefined, "Release possession hold", "Retry the same release"],
] as const)("retains the original %s payload and return cursor through a refreshed form", async (state, cursor, refreshedCursor, label, retryLabel) => {
  const props = { organizationId, importJobId, propertyId, reviewId, proofHash, version: 3, state };
  const view = render(<PossessionStageForm {...props} operationKey={operationKey} possessionAfter={cursor} />);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: label }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Retry the same action.");
  view.rerender(<PossessionStageForm {...props} operationKey={refreshedKey} possessionAfter={refreshedCursor} />);
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  const retryForm = screen.getByRole("button", { name: retryLabel }).closest("form");
  expect(new FormData(retryForm!).get("possessionAfter")).toBe(cursor ?? null);
  await retry(retryLabel);
  expect(mocks.rpc).toHaveBeenLastCalledWith("record_assisted_possession_stage", {
    p_organization_id: organizationId, p_import_job_id: importJobId, p_property_id: propertyId, p_review_id: reviewId,
    p_proof_hash: proofHash, p_expected_version: 3, p_state: state, p_confirmed: true, p_operation_key: operationKey,
  });
});

it("does not carry a lost possession receipt to a different property, import, review or action", async () => {
  const props = { organizationId, importJobId, propertyId, reviewId, proofHash, version: 3, state: "released" } as const;
  const view = render(<PossessionStageForm {...props} operationKey={operationKey} possessionAfter={possessionCursor} />);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Release possession hold" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Retry the same action.");

  const mismatches = [{ propertyId: assessmentId }, { importJobId: assessmentId }, { organizationId: assessmentId },
    { reviewId: assessmentId }, { proofHash: "b".repeat(64) }, { version: 4 }, { state: "held" as const }];
  for (const changes of mismatches) {
    view.rerender(<PossessionStageForm {...props} {...changes} operationKey={refreshedKey} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Retry the same/ })).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox")).not.toBeChecked();
  }
  expect(mocks.rpc).toHaveBeenCalledOnce();
});
