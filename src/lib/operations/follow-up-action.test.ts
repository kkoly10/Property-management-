import { beforeEach, expect, it, vi } from "vitest";
import { recordFollowUpAction } from "./follow-up-action";

const { context, createClient, getUser, rpc, revalidate } = vi.hoisted(() => ({
  context: vi.fn(), createClient: vi.fn(), getUser: vi.fn(), rpc: vi.fn(), revalidate: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: revalidate }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: context }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));

const organizationId = "a0000000-0000-4000-8000-000000000001";
const actorId = "a0000000-0000-4000-8000-000000000002";
const resourceId = "a0000000-0000-4000-8000-000000000003";
const requestId = "a0000000-0000-4000-8000-000000000004";
const operationId = "a0000000-0000-4000-8000-000000000005";
const membershipId = "a0000000-0000-4000-8000-000000000006";
const dueOn = "2026-12-16";
const stored = { revision: 5, assigneeMembershipId: membershipId, dueOn, waitingReason: "vendor" };

function submit(patch: Record<string, string> = {}) {
  const fields = {
    organizationId, expectedActorId: actorId, kind: "work_order", resourceId, requestId, operationId,
    expectedRevision: "4", assignee: membershipId, dueOn, waiting: "vendor", ...patch,
  };
  const form = new FormData();
  for (const [field, value] of Object.entries(fields)) form.set(field, value);
  return recordFollowUpAction(form);
}

beforeEach(() => {
  vi.resetAllMocks();
  context.mockResolvedValue({ state: "active", active: { organizationId } });
  createClient.mockResolvedValue({ auth: { getUser }, rpc });
  getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  rpc.mockResolvedValue({ data: stored, error: null });
});

it("uses the existing RPC and returns the exact matched receipt with selected workspace and verified actor", async () => {
  expect(await submit()).toEqual({
    status: "confirmed", receipt: { ...stored, organizationId, actorId, kind: "work_order", resourceId, operationId },
  });
  expect(getUser).toHaveBeenCalledExactlyOnceWith();
  expect(rpc).toHaveBeenCalledExactlyOnceWith("record_operational_follow_up", {
    p_organization_id: organizationId, p_kind: "work_order", p_resource_id: resourceId,
    p_expected_revision: 4, p_operation_id: operationId,
    p_assignee_membership_id: membershipId, p_due_on: dueOn, p_waiting_reason: "vendor",
  });
  expect(revalidate.mock.calls).toEqual([[`/app/maintenance/${requestId}`], ["/app/follow-ups"]]);
});

it("preserves nulls when clearing an assignment and follow-up fields", async () => {
  const cleared = { revision: 5, assigneeMembershipId: null, dueOn: null, waitingReason: null };
  rpc.mockResolvedValueOnce({ data: cleared, error: null });
  expect(await submit({ assignee: "", dueOn: "", waiting: "" })).toMatchObject({ status: "confirmed", receipt: cleared });
  expect(rpc.mock.calls[0][1]).toMatchObject({ p_assignee_membership_id: null, p_due_on: null, p_waiting_reason: null });
});

it("refuses fresh requests for a changed session or selected workspace before the RPC", async () => {
  expect(await submit({ expectedActorId: resourceId })).toMatchObject({ status: "rejected", message: expect.stringContaining("original operator") });
  expect(await submit({ organizationId: resourceId })).toMatchObject({ status: "rejected", message: expect.stringContaining("workspace changed") });
  expect(rpc).not.toHaveBeenCalled();
});

it("classifies a specific stale assignee refusal without misreporting an unknown result", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { message: "FOLLOW_UP_ASSIGNEE_UNAVAILABLE" } })
    .mockResolvedValueOnce({ data: null, error: { message: "COMMAND_IN_PROGRESS" } });
  expect(await submit()).toEqual({ status: "rejected", message: "That teammate is no longer eligible for this property." });
  expect(await submit()).toEqual({ status: "unconfirmed" });
  expect(revalidate).not.toHaveBeenCalled();
});

it("keeps uncertain auth and unproven receipt failures outside the confirmed path", async () => {
  getUser.mockResolvedValueOnce({ data: { user: null }, error: { name: "AuthRetryableFetchError" } });
  expect(await submit()).toEqual({ status: "unconfirmed" });
  expect(rpc).not.toHaveBeenCalled();

  rpc.mockResolvedValueOnce({ data: { ...stored, waitingReason: null }, error: null });
  expect(await submit()).toEqual({ status: "unconfirmed" });
  expect(revalidate).not.toHaveBeenCalled();
});
