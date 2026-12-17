import { beforeEach, expect, it, vi } from "vitest";
import { getFirstTeamSetup } from "./staff";

const { rpc, from, maybeSingle } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), maybeSingle: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc, from }) }));

const organizationId = "a9000000-0000-4000-8000-000000000010";
const staffWorkspace = {
  organization: { organizationId, organizationName: "Selected workspace", planCode: "growth", canInviteStaff: true },
  staffSeatCount: 1,
  staffSeatLimit: 5,
  properties: [{ propertyId: "a9000000-0000-4000-8000-000000000011", propertyName: "First property" }],
  invitations: [],
};

beforeEach(() => {
  vi.resetAllMocks();
  rpc.mockResolvedValue({ data: staffWorkspace, error: null });
  const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle };
  from.mockReturnValue(query);
});

it("offers first team setup using the exact workspace staff read", async () => {
  await expect(getFirstTeamSetup(organizationId)).resolves.toBe("available");
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_staff_management_workspace", { p_organization_id: organizationId });
  expect(from).not.toHaveBeenCalled();
});

it.each([
  { case: "denied authority", update: { organization: null } },
  { case: "a mismatched workspace", update: { organization: { ...staffWorkspace.organization, organizationId: "other" } } },
  { case: "paused invitations", update: { organization: { ...staffWorkspace.organization, canInviteStaff: false } } },
  { case: "no eligible property", update: { properties: [] } },
  { case: "a full plan", update: { staffSeatLimit: 1 } },
  { case: "another staff seat already in use", update: { staffSeatCount: 2 } },
  { case: "an invitation already pending", update: { invitations: [{ status: "pending" }] } },
])("withholds first team setup with $case", async ({ update }) => {
  rpc.mockResolvedValueOnce({ data: { ...staffWorkspace, ...update }, error: null });
  await expect(getFirstTeamSetup(organizationId)).resolves.toBe("none");
});

it.each([
  { case: "unlimited staff entitlement", result: { data: { plan_code: "pro" }, error: null }, expected: "available" },
  { case: "missing staff entitlement", result: { data: null, error: null }, expected: "none" },
  { case: "unavailable entitlement read", result: { data: null, error: new Error("unavailable") }, expected: "unavailable" },
])("distinguishes an $case from a null seat limit", async ({ result, expected }) => {
  rpc.mockResolvedValueOnce({ data: { ...staffWorkspace, staffSeatLimit: null, organization: { ...staffWorkspace.organization, planCode: "pro" } }, error: null });
  maybeSingle.mockResolvedValueOnce(result);
  await expect(getFirstTeamSetup(organizationId)).resolves.toBe(expected);
  expect(from).toHaveBeenCalledExactlyOnceWith("plan_entitlements");
  expect(from.mock.results[0].value.eq.mock.calls).toEqual([["plan_code", "pro"], ["feature_code", "core.staff"], ["enabled", true]]);
});

it("does not report an unavailable staff read as an empty team", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: new Error("unavailable") });
  await expect(getFirstTeamSetup(organizationId)).resolves.toBe("unavailable");
});
