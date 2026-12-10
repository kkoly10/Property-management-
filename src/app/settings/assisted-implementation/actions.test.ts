import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(), rpc: vi.fn(), revalidate: vi.fn(),
  redirect: vi.fn(() => { throw new Error("Next.js redirect"); }),
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));

import { saveAssistedImplementation, saveAssistedPossessionStage } from "./actions";

const [organizationId, importJobId, propertyId, reviewId, operationKey, cursor, stageActionId] =
  Array.from({ length: 7 }, (_, index) => `20000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`);
const proofHash = "a".repeat(64);
const settings = "/settings/assisted-implementation";
const recovery = `${settings}?possessionProperty=${propertyId}&importJob=${importJobId}`;
const assessmentId = "ab000000-0000-4000-8000-000000000001";
const validationReceiptId = "ab000000-0000-4000-8000-000000000002";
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
    organizationId, importJobId, propertyId, reviewId, operationKey, proofHash, state, version: "1", confirmed: "on",
  })) form.set(name, value);
  if (possessionAfter !== undefined) form.set("possessionAfter", possessionAfter);
  return form;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { roleCode: "org_owner", organizationId } });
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

it.each([
  ["held", undefined],
  ["released", cursor],
] as const)("returns to the exact property after a confirmed %s receipt", async (state, after) => {
  mocks.rpc.mockResolvedValue({ data: { stageActionId, state, version: 2 }, error: null });
  await expect(saveAssistedPossessionStage({ error: "" }, input(state, after))).rejects.toThrow("Next.js redirect");
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("record_assisted_possession_stage", {
    p_organization_id: organizationId, p_import_job_id: importJobId, p_property_id: propertyId,
    p_review_id: reviewId, p_proof_hash: proofHash, p_expected_version: 1,
    p_state: state, p_confirmed: true, p_operation_key: operationKey,
  });
  expect(mocks.revalidate).toHaveBeenCalledExactlyOnceWith(settings);
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith(
    `${recovery}${after ? `&possessionAfter=${after}` : ""}#scheduled-possession`,
  );
});

it("keeps the operator on the form when MFA or receipt confirmation fails", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "MFA_REQUIRED" } })
    .mockResolvedValueOnce({ data: { stageActionId, state: "released", version: 3 }, error: null });
  const form = input("released", cursor);
  await expect(saveAssistedPossessionStage({ error: "" }, form)).resolves.toEqual({
    error: "Verify with your authenticator and try again.",
  });
  await expect(saveAssistedPossessionStage({ error: "" }, form)).resolves.toEqual({
    error: "The action could not be confirmed. Retry the same form.",
  });
  expect(mocks.revalidate).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});
