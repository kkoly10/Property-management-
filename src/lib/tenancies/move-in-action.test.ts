import { beforeEach, expect, it, vi } from "vitest";
import { confirmMoveInHandoverAction, recordMoveInAction, releaseReservationAction } from "./move-in-action";

const mocks = vi.hoisted(() => ({ activeOrg: vi.fn(), context: vi.fn(), getUser: vi.fn(), rpc: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: mocks.activeOrg, getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser }, rpc: mocks.rpc }) }));

const tenancyId = "10000000-0000-4000-8000-000000000001";
const organizationId = "20000000-0000-4000-8000-000000000002";
const actorId = "30000000-0000-4000-8000-000000000003";
const operationId = "40000000-0000-4000-8000-000000000004";
const receipt = { tenancyId, state: "handed_over", version: 2 };

function attempt() {
  const form = new FormData();
  const values = { organizationId, expectedActorId: actorId, tenancyId, operationId, expectedVersion: "1", action: "handover",
    eventOn: "2026-12-10", keys: "02", condition: "  Operator checklist 42  ", keepDates: "on" };
  for (const [name, value] of Object.entries(values)) form.set(name, value);
  return form;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.activeOrg.mockResolvedValue(organizationId);
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId } });
  mocks.getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
});

it("validates the exact committed receipt and repeats the same normalized command", async () => {
  mocks.rpc.mockResolvedValue({ data: receipt, error: null });
  const form = attempt();
  expect(await confirmMoveInHandoverAction(form)).toEqual({ status: "success", receipt });
  expect(await confirmMoveInHandoverAction(form)).toEqual({ status: "success", receipt });
  expect(mocks.rpc.mock.calls).toEqual(Array(2).fill(["record_tenancy_move_in", {
    p_organization_id: organizationId, p_tenancy_id: tenancyId, p_expected_version: 1, p_operation_id: operationId,
    p_action: "handover", p_event_on: "2026-12-10", p_keys_transferred: 2, p_condition_reference: "Operator checklist 42", p_keep_financial_dates: true,
  }]));
  expect(mocks.revalidatePath).toHaveBeenCalledWith(`/app/tenancies/${tenancyId}/move-in`);
});

it("requires date acknowledgment and the same live workspace and verified actor before sending the command", async () => {
  const unsigned = attempt();
  unsigned.delete("keepDates");
  expect(await confirmMoveInHandoverAction(unsigned)).toMatchObject({ status: "error", message: expect.stringContaining("confirm the lease and rent dates") });
  mocks.activeOrg.mockResolvedValueOnce(null);
  expect(await confirmMoveInHandoverAction(attempt())).toMatchObject({ status: "error", message: expect.stringContaining("workspace changed") });
  expect(mocks.getUser).not.toHaveBeenCalled();
  mocks.getUser.mockResolvedValueOnce({ data: { user: { id: tenancyId } }, error: null });
  expect(await confirmMoveInHandoverAction(attempt())).toMatchObject({ status: "error", message: expect.stringContaining("signed-in account") });
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it("keeps known refusals actionable and no success for transport failure or mismatched receipt", async () => {
  const form = attempt();
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "23514", message: "MOVE_IN_POSSESSION_UNAVAILABLE" } })
    .mockRejectedValueOnce(new TypeError("Connection lost"))
    .mockResolvedValueOnce({ data: null, error: { code: "PGRST000", message: "Connection lost" } })
    .mockResolvedValueOnce({ data: { ...receipt, tenancyId: organizationId }, error: null })
    .mockResolvedValueOnce({ data: { ...receipt, version: 3 }, error: null })
    .mockResolvedValueOnce({ data: { ...receipt, state: "planned" }, error: null });
  expect(await confirmMoveInHandoverAction(form)).toMatchObject({ status: "error", message: expect.stringContaining("still has possession") });
  for (let index = 0; index < 5; index++) expect(await confirmMoveInHandoverAction(form)).toEqual({ status: "uncertain" });
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});

function appointment(action: "plan" | "no_show") {
  const form = attempt();
  form.set("action", action);
  form.delete("keys");
  form.delete("condition");
  form.delete("keepDates");
  return form;
}

it.each([
  ["plan", "planned"], ["no_show", "no_show"],
] as const)("confirms exact %s and retains the original non-handover inputs on replay", async (action, state) => {
  const saved = { tenancyId, state, version: 2 };
  mocks.rpc.mockResolvedValue({ data: saved, error: null });
  const form = appointment(action);
  expect(await recordMoveInAction(form)).toEqual({ status: "success", receipt: saved });
  expect(await recordMoveInAction(form)).toEqual({ status: "success", receipt: saved });
  expect(mocks.rpc.mock.calls).toEqual(Array(2).fill(["record_tenancy_move_in", {
    p_organization_id: organizationId, p_tenancy_id: tenancyId, p_expected_version: 1, p_operation_id: operationId,
    p_action: action, p_event_on: "2026-12-10", p_keys_transferred: null, p_condition_reference: null, p_keep_financial_dates: false,
  }]));
  expect(mocks.getUser).toHaveBeenCalledTimes(2);
  expect(mocks.revalidatePath.mock.calls).toEqual(Array(2).fill([`/app/tenancies/${tenancyId}/move-in`]));
});

it("blocks plan and no-show for a changed workspace or actor before a write", async () => {
  mocks.context.mockResolvedValueOnce({ state: "active", active: { organizationId: tenancyId } });
  expect(await recordMoveInAction(appointment("plan"))).toMatchObject({
    status: "error", message: expect.stringContaining("workspace changed"),
  });
  expect(mocks.getUser).not.toHaveBeenCalled();
  mocks.getUser.mockResolvedValueOnce({ data: { user: { id: tenancyId } }, error: null });
  expect(await recordMoveInAction(appointment("no_show"))).toMatchObject({
    status: "error", message: expect.stringContaining("signed-in account"),
  });
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});

it("retains a definite missing appointment refusal and leaves inconsistent confirmations uncertain", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "23514", message: "MOVE_IN_NO_APPOINTMENT" } })
    .mockRejectedValueOnce(new TypeError("Connection lost"))
    .mockResolvedValueOnce({ data: null, error: { code: "PGRST000", message: "Connection lost" } })
    .mockResolvedValueOnce({ data: {}, error: null })
    .mockResolvedValueOnce({ data: { tenancyId, state: "planned", version: 2 }, error: null })
    .mockResolvedValueOnce({ data: { tenancyId: actorId, state: "no_show", version: 2 }, error: null })
    .mockResolvedValueOnce({ data: { tenancyId, state: "no_show", version: 3 }, error: null });
  const form = appointment("no_show");
  expect(await recordMoveInAction(form)).toMatchObject({ status: "error", message: expect.stringContaining("planned appointment") });
  for (let attemptIndex = 0; attemptIndex < 6; attemptIndex++) {
    expect(await recordMoveInAction(form)).toEqual({ status: "uncertain" });
  }
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});

function releaseAttempt() {
  const form = new FormData();
  const values = { organizationId, expectedActorId: actorId, tenancyId, operationId, expectedVersion: "2",
    evidenceReference: "  Cancellation 42  ", confirmed: "on" };
  for (const [name, value] of Object.entries(values)) form.set(name, value);
  return form;
}

it("validates the release receipt and recovers the same native release with the original authorization", async () => {
  const release = { tenancyId, releasedAt: "2026-12-11T15:23:46.123456+00:00" };
  const form = releaseAttempt();
  mocks.rpc.mockResolvedValueOnce({ data: { ...release, replayed: false }, error: null })
    .mockResolvedValueOnce({ data: { ...release, replayed: true }, error: null });
  expect(await releaseReservationAction(form)).toEqual({ status: "success", receipt: { ...release, replayed: false } });
  expect(await releaseReservationAction(form)).toEqual({ status: "success", receipt: { ...release, replayed: true } });
  expect(mocks.rpc.mock.calls).toEqual(Array(2).fill(["release_unstarted_tenancy_reservation", {
    p_organization_id: organizationId, p_tenancy_id: tenancyId, p_expected_move_in_version: 2,
    p_operation_id: operationId, p_evidence_reference: "Cancellation 42", p_confirmed: true,
  }]));
  expect(mocks.revalidatePath.mock.calls).toEqual([
    [`/app/tenancies/${tenancyId}/move-in`], [`/app/tenancies/${tenancyId}/closeout`],
    [`/app/tenancies/${tenancyId}/move-in`], [`/app/tenancies/${tenancyId}/closeout`],
  ]);
});

it("requires the original acknowledgment, selected workspace, and verified actor before native release", async () => {
  const unconfirmed = releaseAttempt();
  unconfirmed.delete("confirmed");
  expect(await releaseReservationAction(unconfirmed)).toMatchObject({ status: "error", message: expect.stringContaining("confirm the cancellation") });
  mocks.activeOrg.mockResolvedValueOnce(null);
  expect(await releaseReservationAction(releaseAttempt())).toMatchObject({ status: "error", message: expect.stringContaining("workspace changed") });
  expect(mocks.getUser).not.toHaveBeenCalled();
  mocks.getUser.mockResolvedValueOnce({ data: { user: { id: tenancyId } }, error: null });
  expect(await releaseReservationAction(releaseAttempt())).toMatchObject({ status: "error", message: expect.stringContaining("signed-in account") });
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it("preserves the MFA and funded refusals and treats a lost or mismatched receipt as uncertain", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "MFA_REQUIRED" } })
    .mockResolvedValueOnce({ data: null, error: { code: "23514", message: "RESERVATION_RELEASE_FINANCIAL_REVIEW_REQUIRED" } })
    .mockResolvedValueOnce({ data: null, error: { code: "PGRST000", message: "Connection lost" } })
    .mockRejectedValueOnce(new TypeError("Connection lost"))
    .mockResolvedValueOnce({ data: { tenancyId: organizationId, releasedAt: "2026-12-11T15:23:46Z", replayed: true }, error: null })
    .mockResolvedValueOnce({ data: { tenancyId, releasedAt: "not a timestamp", replayed: true }, error: null });
  const form = releaseAttempt();
  expect(await releaseReservationAction(form)).toMatchObject({ status: "error", message: expect.stringContaining("multi-factor authentication") });
  expect(await releaseReservationAction(form)).toMatchObject({ status: "error", message: expect.stringContaining("financial review") });
  for (let index = 0; index < 4; index++) expect(await releaseReservationAction(form)).toEqual({ status: "uncertain" });
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});
