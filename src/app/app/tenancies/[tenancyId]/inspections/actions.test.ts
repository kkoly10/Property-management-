import { beforeEach, expect, it, vi } from "vitest";
import { saveInspectionAction } from "./actions";

const { activeOrg, getUser, rpc, revalidatePath } = vi.hoisted(() => ({
  activeOrg: vi.fn(), getUser: vi.fn(), rpc: vi.fn(), revalidatePath: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: activeOrg }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, rpc }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const tenancyId = "20000000-0000-4000-8000-000000000002";
const id = "30000000-0000-4000-8000-000000000003";
const operationId = "40000000-0000-4000-8000-000000000004";
const actorId = "50000000-0000-4000-8000-000000000005";
const receipt = { id, version: 2, finalizedAt: "2026-12-11T14:21:54.123456+00:00" };

function attempt() {
  const form = new FormData();
  for (const [name, value] of Object.entries({ organizationId, tenancyId, id, operationId, expectedActorId: actorId,
    expectedVersion: "1", purpose: "move_out", observedOn: "2026-12-10", notes: "Inspection notes", command: "finalize" })) {
    form.set(name, value);
  }
  for (const [label, condition, notes] of [[" Hall closet ", "worn", "Latch worn "], ["Kitchen", "good", ""]]) {
    form.append("itemLabel", label);
    form.append("itemCondition", condition);
    form.append("itemNotes", notes);
  }
  return form;
}

beforeEach(() => {
  vi.resetAllMocks();
  activeOrg.mockResolvedValue(organizationId);
  getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
});

it("returns the exact server receipt and sends the same normalized command on replay", async () => {
  rpc.mockResolvedValue({ data: receipt, error: null });
  const form = attempt();
  expect(await saveInspectionAction(form)).toEqual({ status: "success", receipt });
  expect(await saveInspectionAction(form)).toEqual({ status: "success", receipt });
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(rpc).toHaveBeenCalledWith("save_tenancy_condition_inspection", {
    p_organization_id: organizationId, p_tenancy_id: tenancyId, p_inspection_id: id, p_operation_id: operationId,
    p_expected_version: 1, p_purpose: "move_out", p_observed_on: "2026-12-10", p_notes: "Inspection notes", p_finalize: true,
    p_checklist: [{ label: "Hall closet", condition: "worn", notes: "Latch worn" }, { label: "Kitchen", condition: "good", notes: "" }],
  });
  expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
  expect(revalidatePath).toHaveBeenCalledWith(`/app/tenancies/${tenancyId}/inspections`);
});

it("checks the current workspace and verified actor before sending the held command", async () => {
  activeOrg.mockResolvedValueOnce(null);
  expect(await saveInspectionAction(attempt())).toMatchObject({ status: "error", message: expect.stringContaining("workspace changed") });
  expect(getUser).not.toHaveBeenCalled();
  getUser.mockResolvedValueOnce({ data: { user: { id: organizationId } }, error: null });
  expect(await saveInspectionAction(attempt())).toMatchObject({ status: "error", message: expect.stringContaining("account changed") });
  expect(rpc).not.toHaveBeenCalled();
});

it("returns a known version rejection and treats an unconfirmed transport or receipt as uncertain", async () => {
  const form = attempt();
  rpc.mockResolvedValueOnce({ data: null, error: { code: "23505", message: "INSPECTION_VERSION_CONFLICT" } })
    .mockRejectedValueOnce(new TypeError("disconnected"))
    .mockResolvedValueOnce({ data: { ...receipt, id: tenancyId }, error: null })
    .mockResolvedValueOnce({ data: { ...receipt, finalizedAt: null }, error: null });
  expect(await saveInspectionAction(form)).toMatchObject({ status: "error", message: expect.stringContaining("edited elsewhere") });
  for (let index = 0; index < 3; index++) expect(await saveInspectionAction(form)).toEqual({ status: "uncertain" });
  expect(revalidatePath).not.toHaveBeenCalled();
});
