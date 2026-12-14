import { beforeEach, expect, it, vi } from "vitest";
import { ownershipSetupHref, parseOwnershipSetupScope } from "@/lib/organization/ownership-setup";

const { configure, rpc } = vi.hoisted(() => ({ configure: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: configure }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

import { getFirstPropertyOwnershipSetup } from "./ownership-setup";

const organizationId = "ab000000-0000-4000-8000-000000000010";
const propertyId = "ab000000-0000-4000-8000-000000000011";
const siblingId = "ab000000-0000-4000-8000-000000000012";
const target = { organizationId, propertyId, propertyName: "Toronto House" };

beforeEach(() => {
  vi.resetAllMocks();
  configure.mockReturnValue(true);
});

it("passes the exact workspace and property to the first ownership reader", async () => {
  rpc.mockResolvedValue({ data: target, error: null });
  expect(await getFirstPropertyOwnershipSetup(organizationId, propertyId)).toEqual({ mode: "ready", target });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_first_property_ownership_setup", {
    p_organization_id: organizationId, p_property_id: propertyId,
  });
});

it("rejects a result for a sibling property or different workspace", async () => {
  rpc.mockResolvedValueOnce({ data: { ...target, propertyId: siblingId }, error: null })
    .mockResolvedValueOnce({ data: { ...target, organizationId: siblingId }, error: null });
  expect(await getFirstPropertyOwnershipSetup(organizationId, propertyId)).toEqual({ mode: "unavailable" });
  expect(await getFirstPropertyOwnershipSetup(organizationId, null)).toEqual({ mode: "unavailable" });
});

it("distinguishes ineligible setup and access denial from an unavailable read", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: null })
    .mockResolvedValueOnce({ data: null, error: { code: "42501" } })
    .mockResolvedValueOnce({ data: null, error: { code: "57014" } });
  expect(await getFirstPropertyOwnershipSetup(organizationId, null)).toEqual({ mode: "none" });
  expect(await getFirstPropertyOwnershipSetup(organizationId, null)).toEqual({ mode: "none" });
  expect(await getFirstPropertyOwnershipSetup(organizationId, null)).toEqual({ mode: "unavailable" });
});

it("keeps guided navigation bound to a single property, workspace and explicit Spanish choice", () => {
  const url = new URL(ownershipSetupHref("/app/owners", target, "es-MX"), "https://app.crecyos.com");
  expect(url.searchParams.get("lang")).toBe("es-MX");
  expect(parseOwnershipSetupScope(Object.fromEntries(url.searchParams))).toEqual({ mode: "exact", organizationId, propertyId });
  expect(parseOwnershipSetupScope({ setupWorkspace: organizationId })).toEqual({ mode: "invalid" });
  expect(parseOwnershipSetupScope({ setupWorkspace: organizationId, setupProperty: [propertyId, siblingId] })).toEqual({ mode: "invalid" });
});
