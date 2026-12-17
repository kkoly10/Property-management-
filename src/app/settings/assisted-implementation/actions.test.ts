import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(), getUser: vi.fn(), rpc: vi.fn(), revalidate: vi.fn(),
  redirect: vi.fn(() => { throw new Error("Next.js redirect"); }),
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser }, rpc: mocks.rpc }) }));

import { saveAssistedImplementation, saveAssistedImportStage, saveAssistedPossessionStage } from "./actions";

const [organizationId, importJobId, propertyId, reviewId, operationKey, cursor, stageActionId] =
  Array.from({ length: 7 }, (_, index) => `20000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`);
const proofHash = "a".repeat(64);
const settings = "/settings/assisted-implementation";
const assessmentId = "ab000000-0000-4000-8000-000000000001";
const validationReceiptId = "ab000000-0000-4000-8000-000000000002";
const expectedActorId = "ab000000-0000-4000-8000-000000000003";
const timestamp = "2026-12-10T20:00:00+00:00";

function implementationInput(action: "claim" | "validation" | "cutover-review") {
  const form = new FormData();
  const fields = action === "claim" ? { requestedImport: importJobId }
    : action === "validation" ? { importJobId, validationHash: proofHash, revision: "3" }
      : { validationReceiptId, proofHash, confirmed: "on" };
  for (const [name, value] of Object.entries({ action, assessmentId: assessmentId.toUpperCase(), organizationId, operationKey, ...fields })) {
    if (value !== undefined) form.set(name, value);
  }
  return form;
}

function input(state: "held" | "released", possessionAfter?: string) {
  const form = new FormData();
  for (const [name, value] of Object.entries({
    organizationId, expectedActorId, importJobId, propertyId, reviewId, operationKey, proofHash, state, version: "1", confirmed: "on",
  })) form.set(name, value);
  if (possessionAfter !== undefined) form.set("possessionAfter", possessionAfter);
  return form;
}

function importStageInput(state: "held" | "approved" | "canceled" = "canceled") {
  const fields = { organizationId, expectedActorId, assessmentId, importJobId, operationKey, proofHash, state, version: "1", confirmed: "on" };
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { roleCode: "org_owner", organizationId } });
  mocks.getUser.mockResolvedValue({ data: { user: { id: expectedActorId } }, error: null });
});

it.each([
  ["claim", { assessmentId, claimedAt: timestamp }, "claim_assisted_workspace", { }, `${settings}?importJob=${importJobId}`],
  ["validation", { receiptId: validationReceiptId, revision: 4, recordedAt: timestamp }, "record_assisted_import_validation",
    { p_expected_revision: 3, p_import_job_id: importJobId, p_expected_validation_hash: proofHash }, `${settings}?importJob=${importJobId}`],
  ["cutover-review", { reviewId, recordedAt: timestamp }, "record_assisted_cutover_review",
    { p_validation_receipt_id: validationReceiptId, p_expected_proof_hash: proofHash, p_review_confirmed: true }, settings],
] as const)("accepts only the existing %s receipt and preserves its continuation", async (action, data, rpc, details, redirect) => {
  mocks.rpc.mockResolvedValue({ data, error: null, status: 200 });
  await expect(saveAssistedImplementation({ error: "" }, implementationInput(action))).rejects.toThrow("Next.js redirect");
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith(rpc, {
    p_organization_id: organizationId, p_assessment_id: assessmentId, p_operation_key: operationKey, ...details,
  });
  expect(mocks.revalidate).toHaveBeenCalledExactlyOnceWith(settings);
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith(redirect);
});

it.each([
  [{ returnPropertyId: propertyId, returnTenancyAfter: cursor },
    `${settings}?possessionProperty=${propertyId}&importJob=${importJobId}&possessionAfter=${cursor}#scheduled-possession`],
  [{ returnPropertyAfter: cursor },
    `${settings}?importJob=${importJobId}&possessionPropertyAfter=${cursor}#scheduled-possession`],
] as const)("keeps the exact cutover review navigation separate from the mutation (%j)", async (navigation, target) => {
  const form = implementationInput("cutover-review");
  form.set("returnImportJobId", importJobId.toUpperCase());
  for (const [field, value] of Object.entries(navigation)) form.set(field, value);
  mocks.rpc.mockResolvedValue({ data: { reviewId, recordedAt: timestamp }, error: null, status: 200 });

  await expect(saveAssistedImplementation({ error: "" }, form)).rejects.toThrow("Next.js redirect");
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith(target);
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("record_assisted_cutover_review", {
    p_organization_id: organizationId, p_assessment_id: assessmentId, p_operation_key: operationKey,
    p_validation_receipt_id: validationReceiptId, p_expected_proof_hash: proofHash, p_review_confirmed: true,
  });
});

it("rejects non-UUID cutover navigation without reaching the review command", async () => {
  const form = implementationInput("cutover-review");
  form.set("returnImportJobId", "https://example.invalid");
  await expect(saveAssistedImplementation({ error: "" }, form)).resolves.toMatchObject({ error: expect.any(String) });
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it.each([
  ["claim", { assessmentId: propertyId, claimedAt: timestamp }],
  ["claim", { assessmentId, claimedAt: "not a timestamp" }],
  ["validation", { receiptId: validationReceiptId, revision: 3, recordedAt: timestamp }],
  ["validation", { receiptId: validationReceiptId, revision: 4 }],
  ["cutover-review", { reviewId: "invalid", recordedAt: timestamp }],
  ["cutover-review", null],
] as const)("does not confirm an incomplete or mismatched %s receipt", async (action, data) => {
  mocks.rpc.mockResolvedValue({ data, error: null, status: 200 });
  await expect(saveAssistedImplementation({ error: "" }, implementationInput(action))).resolves.toMatchObject({
    retry: { action, assessmentId, organizationId, operationKey },
  });
  expect(mocks.revalidate).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it.each([
  [{ code: "P0002", message: "ASSESSMENT_NOT_FOUND" }, 500, "The workspace update could not be recorded."],
  [{ code: "42501", message: "MFA_REQUIRED" }, 403, "Verify with your authenticator and try again."],
  [{ code: "40001", message: "ASSISTED_VALIDATION_REVISION_CHANGED" }, 409, "The import validation or assessment changed. Reopen the validated job before recording it."],
] as const)("preserves a definitive rejection without an uncertain retry (%j)", async (error, status, message) => {
  mocks.rpc.mockResolvedValue({ data: null, error, status });
  await expect(saveAssistedImplementation({ error: "" }, implementationInput("validation"))).resolves.toEqual({ error: message });
  expect(mocks.revalidate).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it("checks the current workspace again before replaying an uncertain claim", async () => {
  mocks.rpc.mockRejectedValueOnce(new Error("Response unavailable"));
  const form = implementationInput("claim");
  const state = await saveAssistedImplementation({ error: "" }, form);
  expect(state).toMatchObject({ retry: { action: "claim", assessmentId, organizationId, operationKey, requestedImport: importJobId } });
  mocks.context.mockResolvedValueOnce({ state: "active", active: { roleCode: "org_owner", organizationId: propertyId } });
  await expect(saveAssistedImplementation(state, form)).resolves.toEqual({
    error: "The selected workspace changed. Reopen its implementation settings.",
  });
  expect(mocks.rpc).toHaveBeenCalledOnce();
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it.each(["held", "approved", "canceled"] as const)("returns confirmation and revalidates the exact job after a %s receipt", async (state) => {
  mocks.rpc.mockResolvedValue({ data: { actionId: stageActionId, state, version: 2, recordedAt: timestamp }, error: null, status: 200 });
  await expect(saveAssistedImportStage(importStageInput(state))).resolves.toEqual({ status: "confirmed", operationKey });
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("record_assisted_import_stage", {
    p_organization_id: organizationId, p_assessment_id: assessmentId, p_import_job_id: importJobId,
    p_operation_key: operationKey, p_expected_version: 1, p_expected_proof_hash: proofHash, p_state: state, p_confirmed: true,
  });
  expect(mocks.revalidate.mock.calls).toEqual([[settings], [`/app/imports/${importJobId}`]]);
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it.each([
  { data: null, error: { code: "", message: "Fetch failed" }, status: 0 },
  { data: null, error: { code: "PGRST000", message: "Temporarily unavailable" }, status: 503 },
  { data: { actionId: stageActionId, state: "canceled", version: 2 }, error: null, status: 200 },
  { data: { actionId: stageActionId, state: "canceled", version: 3, recordedAt: timestamp }, error: null, status: 200 },
  { data: { actionId: stageActionId, state: "approved", version: 2, recordedAt: timestamp }, error: null, status: 200 },
])("returns uncertainty when no exact cancellation receipt is confirmed (%j)", async (response) => {
  mocks.rpc.mockResolvedValue(response);
  await expect(saveAssistedImportStage(importStageInput())).resolves.toEqual({ status: "uncertain" });
  expect(mocks.revalidate).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it.each([
  [{ code: "P0002", message: "IMPORT_NOT_FOUND" }, 500, "The import stage could not be recorded."],
  [{ code: "42501", message: "MFA_REQUIRED" }, 403, "Verify with your authenticator and try again."],
  [{ code: "40001", message: "ASSISTED_IMPORT_STAGE_VERSION_CHANGED" }, 409, "The import stage changed. Refresh to review the latest status."],
  [{ code: "55000", message: "ASSISTED_IMPORT_STAGE_PROOF_CHANGED" }, 409, "The recorded validation or source changed. Review the current import before trying again."],
  [{ code: "55000", message: "WORKSPACE_NEW_WORK_UNAVAILABLE" }, 409, "This workspace has stopped accepting new import stages."],
  [{ code: "55P03", message: "ASSISTED_IMPORT_STAGE_BUSY" }, 500, "Another import update is in progress. Try again after it finishes."],
] as const)("keeps a definitive import stage rejection distinct from an uncertain receipt (%j)", async (error, status, message) => {
  mocks.rpc.mockResolvedValue({ data: null, error, status });
  await expect(saveAssistedImportStage(importStageInput())).resolves.toEqual({ status: "rejected", error: message });
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it("rechecks the current workspace before retrying a cancellation", async () => {
  mocks.rpc.mockRejectedValueOnce(new Error("Response unavailable"));
  const form = importStageInput();
  await expect(saveAssistedImportStage(form)).resolves.toEqual({ status: "uncertain" });
  mocks.context.mockResolvedValueOnce({ state: "active", active: { roleCode: "org_owner", organizationId: propertyId } });
  await expect(saveAssistedImportStage(form)).resolves.toEqual({ status: "rejected", error: "The selected workspace changed. Reopen its implementation settings." });
  expect(mocks.rpc).toHaveBeenCalledOnce();
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it.each([
  ["held", undefined],
  ["released", cursor],
] as const)("revalidates settings and returns a confirmed %s possession receipt", async (state, after) => {
  mocks.rpc.mockResolvedValue({ data: { stageActionId, state, version: 2, recordedAt: timestamp }, error: null, status: 200 });
  await expect(saveAssistedPossessionStage(input(state, after))).resolves.toEqual({ status: "confirmed", operationKey });
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("record_assisted_possession_stage", {
    p_organization_id: organizationId, p_import_job_id: importJobId, p_property_id: propertyId,
    p_review_id: reviewId, p_proof_hash: proofHash, p_expected_version: 1,
    p_state: state, p_confirmed: true, p_operation_key: operationKey,
  });
  expect(mocks.revalidate).toHaveBeenCalledExactlyOnceWith(settings);
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it.each([
  { data: null, error: { code: "", message: "Fetch failed" }, status: 0 },
  { data: null, error: { code: "PGRST000", message: "Temporarily unavailable" }, status: 503 },
  { data: null, error: null, status: 200 },
  { data: { stageActionId, state: "released", version: 2 }, error: null, status: 200 },
  { data: { stageActionId, state: "released", version: 3, recordedAt: timestamp }, error: null, status: 200 },
  { data: { stageActionId, state: "held", version: 2, recordedAt: timestamp }, error: null, status: 200 },
])("keeps the exact release when PostgREST does not confirm its receipt (%j)", async (response) => {
  mocks.rpc.mockResolvedValue(response);
  await expect(saveAssistedPossessionStage(input("released", cursor))).resolves.toEqual({ status: "uncertain" });
  expect(mocks.revalidate).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it.each([
  [{ code: "P0002", message: "IMPORT_NOT_FOUND" }, 500, "The scheduled possession action could not be recorded."],
  [{ code: "42501", message: "MFA_REQUIRED" }, 403, "Verify with your authenticator and try again."],
  [{ code: "23505", message: "ASSISTED_POSSESSION_VERSION_CONFLICT" }, 409, "The property stage changed. Refresh to see its current state."],
  [{ code: "55000", message: "ASSISTED_POSSESSION_REVIEW_CHANGED" }, 409, "The cutover proof changed. Review the current import evidence again."],
  [{ code: "55000", message: "ASSISTED_POSSESSION_CLEAN_AGREEMENTS_REQUIRED" }, 409, "File a clean signed agreement for every scheduled tenancy at this property."],
  [{ code: "55000", message: "ASSISTED_POSSESSION_UNAVAILABLE" }, 409, "The workspace or assessment can no longer accept this action."],
  [{ code: "55P03", message: "ASSISTED_POSSESSION_BUSY" }, 500, "A tenancy is being updated for this property. Retry after it finishes."],
] as const)("keeps the definitive possession error distinct from a lost receipt (%j)", async (error, status, message) => {
  mocks.rpc.mockResolvedValue({ data: null, error, status });
  await expect(saveAssistedPossessionStage(input("released", cursor))).resolves.toEqual({ status: "rejected", error: message });
  expect(mocks.revalidate).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it("rechecks workspace authority before retrying a lost possession receipt", async () => {
  mocks.rpc.mockRejectedValueOnce(new Error("Response unavailable"));
  const form = input("held");
  await expect(saveAssistedPossessionStage(form)).resolves.toEqual({ status: "uncertain" });
  mocks.context.mockResolvedValueOnce({ state: "active", active: { roleCode: "org_admin", organizationId } });
  await expect(saveAssistedPossessionStage(form)).resolves.toEqual({
    status: "rejected", error: "The selected workspace changed. Reopen its implementation settings.",
  });
  expect(mocks.rpc).toHaveBeenCalledOnce();
  expect(mocks.revalidate).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it.each([
  [saveAssistedImportStage, () => importStageInput()],
  [saveAssistedPossessionStage, () => input("released", cursor)],
] as const)("rejects the captured form after switching accounts inside the same workspace", async (action, form) => {
  mocks.getUser.mockResolvedValueOnce({ data: { user: { id: propertyId } }, error: null });
  await expect(action(form())).resolves.toEqual({
    status: "rejected", error: "The signed-in account changed. Reopen implementation settings to review this action.",
  });
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(mocks.revalidate).not.toHaveBeenCalled();
});
