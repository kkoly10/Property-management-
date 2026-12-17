import { beforeEach, expect, it, vi } from "vitest";
import { getAssistedCutoverReview, getAssistedPossessionPropertyPage, getAssistedPossessionReceipt } from "./assisted-implementation";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const receipt = { reviewId: "10000000-0000-4000-8000-000000000002", proofHash: "a".repeat(64),
  recordedAt: "2026-12-11T05:00:00+00:00", current: false };

beforeEach(() => { vi.resetAllMocks(); });

it("retains the exact saved review digest when current evidence is unavailable", async () => {
  rpc.mockResolvedValue({ data: { proof: null, latestReview: { ...receipt, extraMetadata: "ignored" } }, error: null });
  await expect(getAssistedCutoverReview(organizationId)).resolves.toEqual({ proof: null, latestReview: receipt });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_assisted_cutover_review", { p_organization_id: organizationId });
});

it("does not return a saved receipt with an invalid digest", async () => {
  rpc.mockResolvedValue({ data: { proof: null, latestReview: { ...receipt, proofHash: "invalid" } }, error: null });
  await expect(getAssistedCutoverReview(organizationId)).resolves.toBeNull();
});

it("does not expose historical review metadata when the scoped read is denied", async () => {
  rpc.mockResolvedValue({ data: { proof: null, latestReview: receipt }, error: { code: "42501", message: "MFA_REQUIRED" } });
  await expect(getAssistedCutoverReview(organizationId)).resolves.toBeNull();
  expect(rpc).toHaveBeenCalledOnce();
});

const jobId = "10000000-0000-4000-8000-000000000003";
const propertyId = "10000000-0000-4000-8000-000000000004";
const otherId = "10000000-0000-4000-8000-000000000005";
const possessionReceipt = { organizationId, importJobId: jobId, propertyId, stageActionId: otherId, reviewId: receipt.reviewId,
  state: "released", version: 2, tenancies: 2, proofHash: receipt.proofHash, recordedAt: receipt.recordedAt };

it("returns only the scoped saved possession receipt fields", async () => {
  rpc.mockResolvedValueOnce({ data: { ...possessionReceipt, tenancyIds: [otherId], actorId: otherId } });
  await expect(getAssistedPossessionReceipt(organizationId, jobId, propertyId)).resolves.toEqual(possessionReceipt);
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_assisted_possession_receipt", {
    p_organization_id: organizationId, p_import_job_id: jobId, p_property_id: propertyId,
  });
});

it.each([{ organizationId: otherId }, { importJobId: otherId }, { propertyId: otherId }, { proofHash: "invalid" }, { tenancies: 101 }])(
  "withholds a possession receipt with unexpected scope or evidence", async (change) => {
    rpc.mockResolvedValueOnce({ data: { ...possessionReceipt, ...change } });
    await expect(getAssistedPossessionReceipt(organizationId, jobId, propertyId)).resolves.toBeNull();
  },
);

it("withholds a possession receipt when MFA fails at the database read", async () => {
  rpc.mockResolvedValueOnce({ data: possessionReceipt, error: { code: "42501", message: "MFA_REQUIRED" } });
  await expect(getAssistedPossessionReceipt(organizationId, jobId, propertyId)).resolves.toBeNull();
});

const selected = { propertyId, propertyName: "Synthetic property", tenancies: 1, scheduled: 1, cleanAgreements: 0,
  version: 1, state: "held", recordedAt: receipt.recordedAt };
const propertyPage = { organizationId, importJobId: jobId, validationReceiptId: receipt.reviewId,
  items: [], selected, nextId: null, invalidCursor: false };

it("binds the page and exact selection to the requested organization, job and validation receipt", async () => {
  rpc.mockResolvedValueOnce({ data: propertyPage });
  await expect(getAssistedPossessionPropertyPage(organizationId, jobId, receipt.reviewId, otherId, propertyId))
    .resolves.toEqual({ mode: "ready", ...propertyPage });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_assisted_possession_property_page", {
    p_organization_id: organizationId, p_import_job_id: jobId, p_validation_receipt_id: receipt.reviewId,
    p_after_property_id: otherId, p_selected_property_id: propertyId, p_limit: 25,
  });
});

it.each([
  { importJobId: otherId }, { validationReceiptId: otherId },
  { selected: { ...selected, propertyId: otherId } },
  { items: Array.from({ length: 26 }, () => selected) },
])("withholds a response that no longer matches its exact case, selected property or bound", async (different) => {
  rpc.mockResolvedValueOnce({ data: { ...propertyPage, ...different } });
  await expect(getAssistedPossessionPropertyPage(organizationId, jobId, receipt.reviewId, undefined, propertyId)).resolves.toEqual({ mode: "unavailable" });
});

it("preserves a stale cursor error and never retries as the first property page", async () => {
  rpc.mockResolvedValueOnce({ data: { ...propertyPage, selected: null, invalidCursor: true } });
  await expect(getAssistedPossessionPropertyPage(organizationId, jobId, receipt.reviewId, otherId)).resolves.toEqual({ mode: "invalid_cursor" });
  expect(rpc).toHaveBeenCalledOnce();
});
