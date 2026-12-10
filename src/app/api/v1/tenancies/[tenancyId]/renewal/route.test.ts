import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ context: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const tenancyId = "20000000-0000-4000-8000-000000000002";
const documentVersionId = "30000000-0000-4000-8000-000000000003";
const operationKey = "40000000-0000-4000-8000-000000000004";
const priorLeaseId = "50000000-0000-4000-8000-000000000005";
const renewalId = "60000000-0000-4000-8000-000000000006";
const expectedRevision = "a".repeat(64);
const approvalRevision = "b".repeat(64);
const request = { organizationId, action: "schedule", operationKey, priorLeaseId, endOn: "2027-04-30",
  firstChargeOn: "2026-12-07", documentVersionId, confirmed: true };
const baseReceipt = { tenancyId, renewalId, state: "scheduled", startOn: "2026-12-07", endOn: "2027-04-30", leaseId: null };
const changed = { amountMinor: "137500", approvalRevision };

function post(body: object) {
  return POST(new Request("https://app.crecyos.com/api/v1/tenancies/" + tenancyId + "/renewal", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ tenancyId }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId } });
  mocks.rpc.mockResolvedValue({ data: { ...baseReceipt, amendedRent: changed } });
});

it("forwards the explicit signed amount, prior term revision and exact PDF", async () => {
  const response = await post({ ...request, amendedRent: { amountMinor: 137500, expectedRevision } });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ amendedRent: changed });
  expect(mocks.rpc).toHaveBeenCalledWith("transition_tenancy_renewal", expect.objectContaining({
    p_organization_id: organizationId, p_prior_lease_id: priorLeaseId, p_document_version_id: documentVersionId,
    p_amended_rent_minor: 137500, p_expected_revision: expectedRevision, p_confirmed: true,
  }));
});

it("keeps the legacy same-rent RPC signature", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: baseReceipt });
  expect((await post(request)).status).toBe(200);
  expect(mocks.rpc.mock.calls[0][1]).not.toHaveProperty("p_expected_revision");
});

it("refuses a response to applying a different approval", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: { ...baseReceipt, state: "effective", amendedRent: changed } });
  const response = await post({ organizationId, operationKey, action: "apply", renewalId, approvalRevision: "c".repeat(64) });
  expect(response.status).toBe(502);
});

it("returns the exact local date requirement only for a signed rent change", async () => {
  mocks.rpc.mockResolvedValue({ error: { code: "23514", message: "RENEWAL_EFFECTIVE_DATE_UNAVAILABLE" } });
  const apply = { organizationId, operationKey, action: "apply", renewalId };
  const signed = await post({ ...apply, approvalRevision });
  expect(signed.status).toBe(422);
  expect(await signed.json()).toEqual({
    error: "Apply the signed rent change on its reviewed effective date in the property's local time while the tenancy is active.",
  });

  const sameRate = await post(apply);
  expect(sameRate.status).toBe(422);
  expect(await sameRate.json()).toEqual({ error: "Apply the renewal within its term while the same household still holds possession." });
});

it("returns recoverable evidence errors for scheduling and applying an exact renewal", async () => {
  mocks.rpc.mockResolvedValue({ error: { code: "23514", message: "RENEWAL_DOCUMENT_NOT_READY" } });

  const schedule = await post(request);
  expect(schedule.status).toBe(422);
  expect(await schedule.json()).toEqual({
    code: "RENEWAL_SOURCE_CHANGED",
    error: "The selected renewal PDF is no longer eligible. Choose a current clean PDF and confirm your review again.",
  });
  expect(mocks.rpc).toHaveBeenNthCalledWith(1, "transition_tenancy_renewal", expect.objectContaining({
    p_action: "schedule", p_document_version_id: documentVersionId,
  }));

  const apply = await post({ organizationId, operationKey, action: "apply", renewalId, approvalRevision });
  expect(apply.status).toBe(422);
  expect(await apply.json()).toEqual({
    code: "RENEWAL_PIN_UNAVAILABLE",
    error: "The PDF reviewed for this scheduled renewal is no longer eligible. Cancel the scheduled renewal before reviewing a current clean PDF.",
  });
  expect(mocks.rpc).toHaveBeenNthCalledWith(2, "transition_tenancy_renewal", expect.objectContaining({
    p_action: "apply", p_document_version_id: null, p_renewal_id: renewalId, p_expected_revision: approvalRevision,
  }));
});

it("returns the canceled receipt for the exact signed approval", async () => {
  mocks.rpc.mockResolvedValue({ data: { ...baseReceipt, state: "canceled", amendedRent: changed } });
  const response = await post({ organizationId, operationKey, action: "cancel", renewalId, approvalRevision });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ...baseReceipt, state: "canceled", amendedRent: changed });
  expect(mocks.rpc).toHaveBeenCalledWith("transition_tenancy_renewal", expect.objectContaining({
    p_organization_id: organizationId, p_tenancy_id: tenancyId, p_action: "cancel", p_operation_key: operationKey,
    p_renewal_id: renewalId, p_amended_rent_minor: null, p_expected_revision: approvalRevision, p_confirmed: false,
  }));
});

it("returns a review conflict and a workspace owner MFA prompt", async () => {
  const command = { ...request, amendedRent: { amountMinor: 137500, expectedRevision } };
  mocks.rpc.mockResolvedValueOnce({ error: { code: "40001", message: "RENEWAL_APPROVAL_CHANGED" } });
  expect((await post(command)).status).toBe(409);
  mocks.rpc.mockResolvedValueOnce({ error: { code: "42501", message: "MFA_REQUIRED" } });
  expect((await post(command)).status).toBe(403);
});

it("rejects changed-rent requests with an unreviewed amount or workspace mismatch", async () => {
  expect((await post({ ...request, amendedRent: { amountMinor: 0, expectedRevision } })).status).toBe(422);
  mocks.context.mockResolvedValueOnce({ state: "active", active: { organizationId: tenancyId } });
  expect((await post({ ...request, amendedRent: { amountMinor: 137500, expectedRevision } })).status).toBe(409);
  expect(mocks.rpc).not.toHaveBeenCalled();
});
