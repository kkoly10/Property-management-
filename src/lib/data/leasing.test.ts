import { beforeEach, expect, it, vi } from "vitest";
import { getExistingLeaseOptionsPage, getResidentDirectory } from "./leasing";

const mock = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mock.rpc }) }));

beforeEach(() => mock.rpc.mockReset());

it("loads one exact setup episode and retains the normalized pending invitation delivery state", async () => {
  const organizationId = "32000000-0000-4000-8000-000000000001";
  const personId = "32000000-0000-4000-8000-000000000002";
  const tenancyId = "32000000-0000-4000-8000-000000000003";
  mock.rpc.mockResolvedValueOnce({ data: { items: [{
    organizationId, personId, tenancyId, name: "Fixture Resident", email: null, phoneE164: null, householdName: "Fixture household",
    propertyName: "Fixture property", unitCode: "101", tenancyStatus: "scheduled", leaseStart: "2026-12-25", leaseEnd: null,
    rentAmountMinor: 100000, currencyCode: "USD", invitationState: "invited",
  }], summary: { all: 1, current: 0, scheduled: 1 }, next: null, invalidCursor: false }, error: null });
  mock.rpc.mockResolvedValueOnce({ data: [{ relationshipId: personId, deliveryState: "retrying" }], error: null });

  const result = await getResidentDirectory(organizationId, { tenancyId });
  expect(mock.rpc).toHaveBeenNthCalledWith(1, "get_operator_resident_directory_page", {
    p_organization_id: organizationId, p_view: "all", p_after_person_id: null, p_after_tenancy_id: null, p_tenancy_id: tenancyId, p_limit: 25,
  });
  expect(mock.rpc).toHaveBeenNthCalledWith(2, "list_relationship_invitation_delivery", { p_organization_id: organizationId });
  expect(result.residents).toMatchObject([{ personId, tenancyId, invitationState: "invited", invitationDelivery: "retrying" }]);
});

const organizationId = "10000000-0000-4000-8000-000000000001";
const propertyId = "20000000-0000-4000-8000-000000000002";
const unitId = "30000000-0000-4000-8000-000000000003";
const versionId = "40000000-0000-4000-8000-000000000004";
const otherId = "50000000-0000-4000-8000-000000000005";
const reviewedDocument = {
  id: otherId, versionId, versionNumber: 3, propertyId, unitId: null, title: "Reviewed PDF", filename: "reviewed.pdf",
};
const documentPage = { items: [], total: 0, nextId: null, selected: reviewedDocument, invalidCursor: true, scopeUnavailable: false };

it("binds the lease options cursor and exact reviewed version to all parent dimensions", async () => {
  mock.rpc.mockResolvedValueOnce({ data: documentPage, error: null });
  const result = await getExistingLeaseOptionsPage(organizationId, {
    kind: "documents", propertyId, unitId, afterId: otherId, selectedId: versionId, query: "  signed  ",
  });
  expect(result).toEqual({ mode: "ready", ...documentPage });
  expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("get_professional_existing_lease_options_page", {
    p_organization_id: organizationId, p_kind: "documents", p_property_id: propertyId, p_unit_id: unitId,
    p_query: "signed", p_after_id: otherId, p_selected_id: versionId, p_limit: 25,
  });
});

it("does not surface a mismatched unit, workspace, or replacement PDF from a stale response", async () => {
  const base = { kind: "documents", propertyId, unitId, selectedId: versionId } as const;
  mock.rpc.mockResolvedValueOnce({ data: { ...documentPage, selected: { ...reviewedDocument, unitId: otherId } }, error: null })
    .mockResolvedValueOnce({ data: { ...documentPage, selected: { ...reviewedDocument, versionId: otherId } }, error: null })
    .mockResolvedValueOnce({ data: { ...documentPage, selected: null,
      items: [{ id: propertyId, organizationId: otherId, name: "Other workspace", currencyCode: "USD" }] }, error: null });

  await expect(getExistingLeaseOptionsPage(organizationId, base)).resolves.toEqual({ mode: "error", requestId: expect.any(String) });
  await expect(getExistingLeaseOptionsPage(organizationId, base)).resolves.toEqual({ mode: "error", requestId: expect.any(String) });
  await expect(getExistingLeaseOptionsPage(organizationId, { kind: "properties" })).resolves.toEqual({ mode: "error", requestId: expect.any(String) });
});

it("preserves scope denial without an organization or when PostgreSQL refuses the read", async () => {
  await expect(getExistingLeaseOptionsPage(null, { kind: "properties" })).resolves.toEqual({ mode: "forbidden" });
  expect(mock.rpc).not.toHaveBeenCalled();
  mock.rpc.mockResolvedValueOnce({ data: null, error: { code: "42501" } });
  await expect(getExistingLeaseOptionsPage(organizationId, { kind: "properties" })).resolves.toEqual({ mode: "forbidden" });
});
