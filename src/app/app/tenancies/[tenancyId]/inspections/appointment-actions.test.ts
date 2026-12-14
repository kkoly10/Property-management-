import { beforeEach, expect, it, vi } from "vitest";
import { recordInspectionAppointmentAction } from "./appointment-actions";

const { context, getUser, rpc, revalidatePath } = vi.hoisted(() => ({
  context: vi.fn(), getUser: vi.fn(), rpc: vi.fn(), revalidatePath: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, rpc }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const tenancyId = "20000000-0000-4000-8000-000000000002";
const id = "30000000-0000-4000-8000-000000000003";
const operationId = "40000000-0000-4000-8000-000000000004";
const actorId = "50000000-0000-4000-8000-000000000005";
const assigneeMembershipId = "60000000-0000-4000-8000-000000000006";
const scheduledLocal = "2026-12-20T10:45";
const receipt = { id, version: 2, status: "scheduled" };

function attempt() {
  const form = new FormData();
  for (const [name, value] of Object.entries({ organizationId, expectedActorId: actorId, tenancyId, id,
    operationId, expectedVersion: "1", command: "change", scheduledLocal, assigneeMembershipId })) form.set(name, value);
  return form;
}

beforeEach(() => {
  vi.resetAllMocks();
  context.mockResolvedValue({ state: "active", active: { organizationId } });
  getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
});

it("accepts the exact receipt and submits the same scoped property-local change on replay", async () => {
  rpc.mockResolvedValue({ data: receipt, error: null });
  const form = attempt();
  expect(await recordInspectionAppointmentAction(form)).toEqual({ status: "success", receipt });
  expect(await recordInspectionAppointmentAction(form)).toEqual({ status: "success", receipt });
  const command = ["record_tenancy_inspection_appointment", {
    p_organization_id: organizationId, p_tenancy_id: tenancyId, p_appointment_id: id, p_operation_id: operationId,
    p_expected_version: 1, p_action: "change", p_purpose: null, p_scheduled_local: scheduledLocal,
    p_assignee_membership_id: assigneeMembershipId, p_reason: null, p_inspection_id: null,
  }];
  expect(rpc.mock.calls).toEqual([command, command]);
  expect(revalidatePath).toHaveBeenCalledWith(`/app/tenancies/${tenancyId}/inspections`);
});

it("blocks a held command after a workspace or actor switch", async () => {
  context.mockResolvedValueOnce({ state: "active", active: { organizationId: tenancyId } });
  expect(await recordInspectionAppointmentAction(attempt())).toMatchObject({ status: "error", message: expect.stringContaining("workspace changed") });
  expect(getUser).not.toHaveBeenCalled();
  getUser.mockResolvedValueOnce({ data: { user: { id: organizationId } }, error: null });
  expect(await recordInspectionAppointmentAction(attempt())).toMatchObject({ status: "error", message: expect.stringContaining("original operator") });
  expect(rpc).not.toHaveBeenCalled();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it("distinguishes a definite rejection from a failed read or an unconfirmed receipt", async () => {
  const form = attempt();
  rpc.mockResolvedValueOnce({ data: null, error: { code: "40001", message: "INSPECTION_APPOINTMENT_VERSION_CONFLICT" } })
    .mockRejectedValueOnce(new TypeError("Disconnected"))
    .mockResolvedValueOnce({ data: null, error: { code: "", message: "Connection reset" } })
    .mockResolvedValueOnce({ data: { ...receipt, id: tenancyId }, error: null })
    .mockResolvedValueOnce({ data: { ...receipt, version: 1 }, error: null })
    .mockResolvedValueOnce({ data: { ...receipt, status: "canceled" }, error: null });
  expect(await recordInspectionAppointmentAction(form)).toMatchObject({ status: "error", message: expect.stringContaining("appointment changed") });
  for (let index = 0; index < 5; index++) expect(await recordInspectionAppointmentAction(form)).toEqual({ status: "uncertain" });
  expect(revalidatePath).not.toHaveBeenCalled();
});
