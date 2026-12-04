import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ active: vi.fn(), getUser: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: mocks.active }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: mocks.getUser }, rpc: mocks.rpc }),
}));

const organizationId = "10000000-0000-4000-8000-000000000001";
const propertyId = "20000000-0000-4000-8000-000000000002";
const unitId = "30000000-0000-4000-8000-000000000003";
const signedDocumentId = "40000000-0000-4000-8000-000000000004";
const signedDocumentVersionId = "50000000-0000-4000-8000-000000000005";
const household = { displayName: "Fixture household", members: [
  { firstName: "External", lastName: "Renter", primaryContact: true, financiallyResponsible: true },
] };
const lease = {
  source: "operator_supplied", startDate: "2026-01-01", endDate: "2026-12-31", rentAmountMinor: 185000,
  currencyCode: "USD", rentFrequency: "monthly", signedDocumentId, signedDocumentVersionId,
};
const request = (reviewedVersion: string | null = signedDocumentVersionId) => new Request(
  "https://app.crecyos.com/api/v1/tenancies/activate-existing-lease", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "exact-signed-lease-request" },
    body: JSON.stringify({
      organizationId, propertyId, unitId, household,
      lease: { ...lease, signedDocumentVersionId: reviewedVersion },
    }),
  },
);

describe("direct existing lease activation", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.active.mockResolvedValue(organizationId);
    mocks.getUser.mockResolvedValue({ data: { user: { id: "operator" } } });
    mocks.rpc.mockResolvedValue({ data: { tenancyId: unitId, signedDocumentVersionId } });
  });

  it("forwards the exact reviewed version and returns the pinned receipt", async () => {
    const response = await POST(request());
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ signedDocumentVersionId });
    expect(mocks.rpc).toHaveBeenCalledWith("activate_existing_lease", {
      p_organization_id: organizationId, p_property_id: propertyId, p_unit_id: unitId, p_household: household,
      p_lease: lease, p_opening_balance_minor: 0, p_first_charge_due_date: null, p_idempotency_key: "exact-signed-lease-request",
    });
  });

  it("keeps an old form out of a different active workspace", async () => {
    mocks.active.mockResolvedValue(unitId);
    const response = await POST(request());
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "The active workspace changed. Reopen lease recording in the intended workspace." });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects a missing version before calling the activation command", async () => {
    expect((await POST(request(null))).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("asks the operator to review again when an upload replaced the chosen version", async () => {
    mocks.rpc.mockResolvedValue({ error: { message: "SIGNED_DOCUMENT_VERSION_CHANGED" } });
    const response = await POST(request());
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "A newer signed lease PDF was added. Refresh and review its scanned version before activating.",
    });
  });

  it("withholds success if the command does not confirm that version", async () => {
    mocks.rpc.mockResolvedValue({ data: { tenancyId: unitId } });
    expect((await POST(request())).status).toBe(502);
  });
});
