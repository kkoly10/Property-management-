import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), activeOrganization: vi.fn(), redirect: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: mocks.activeOrganization }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

import { createPropertyAction } from "./actions";

const organizationId = "10000000-0000-4000-8000-000000000001";
const accountingBookId = "10000000-0000-4000-8000-000000000002";
const propertyId = "10000000-0000-4000-8000-000000000003";
const idempotencyKey = "10000000-0000-4000-8000-000000000004";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.activeOrganization.mockResolvedValue(organizationId);
  mocks.redirect.mockImplementation((path: string) => { throw new Error(path); });
});

it.each([
  { lang: "en-US", search: "fromSetup=1" },
  { lang: "es-MX", search: "fromSetup=1&lang=es-MX" },
  { lang: "fr-CA", search: "fromSetup=1" },
])("continues from the committed property with $lang presentation", async ({ lang, search }) => {
  mocks.rpc.mockResolvedValueOnce({ data: { propertyId }, error: null });
  const form = new FormData();
  for (const [field, value] of Object.entries({
    organizationId, accountingBookId, idempotencyKey, lang, revision: "2", name: "Ontario property",
    propertyType: "multifamily", addressLine1: "34 Sample Avenue", countryCode: "CA", timeZone: "America/Toronto",
  })) form.set(field, value);

  await expect(createPropertyAction({ status: "idle" }, form)).rejects.toThrow(`/app/properties/${propertyId}?${search}`);
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("complete_inventory_setup", {
    p_organization_id: organizationId, p_kind: "property", p_expected_revision: 2, p_operation_key: idempotencyKey,
    p_details: expect.objectContaining({ accountingBookId, countryCode: "CA" }), p_first_action: null,
  });
});
