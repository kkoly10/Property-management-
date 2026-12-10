import { expect, it, vi } from "vitest";
import { getResidentDirectory } from "./leasing";

const mock = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mock.rpc }) }));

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
