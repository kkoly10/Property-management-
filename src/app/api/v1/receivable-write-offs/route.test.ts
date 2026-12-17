import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const { context, getUser, rpc } = vi.hoisted(() => ({ context: vi.fn(), getUser: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, rpc }) }));

const id = (index: number) => `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const actorId = id(1);
const key = id(2);
const input = { organizationId: id(3), tenancyId: id(4), chargeIds: [id(6), id(5)], reason: "Uncollectible balance reviewed" };
const receipt = { tenancyId: input.tenancyId, receivableAccountId: id(7), journalTransactionId: id(8),
  writtenOffMinor: 15000, chargeCount: 2, chargeIds: [id(5), id(6)], currencyCode: "USD" };
const active = (organizationId = input.organizationId) => ({ state: "active", active: { organizationId } });
const write = (reviewedActor = actorId as string | null, operationKey = key as string | null) => POST(new Request("https://app.example.invalid/api/v1/receivable-write-offs", {
  method: "POST", body: JSON.stringify(input), headers: {
    ...(reviewedActor === null ? {} : { "x-crecy-expected-actor-id": reviewedActor }),
    ...(operationKey === null ? {} : { "idempotency-key": operationKey }),
  },
}));

beforeEach(() => {
  context.mockReset().mockResolvedValue(active());
  getUser.mockReset().mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  rpc.mockReset().mockResolvedValue({ data: receipt, error: null });
});

it("preserves the headerless explicit organization, response, and original key contract", async () => {
  const legacyReceipt = { oldExtension: "unchanged" };
  rpc.mockResolvedValueOnce({ data: legacyReceipt, error: null });
  const result = await write(null, null);
  expect(result.status).toBe(201);
  expect(await result.json()).toEqual(legacyReceipt);
  expect(context).not.toHaveBeenCalled();
  expect(rpc).toHaveBeenCalledExactlyOnceWith("write_off_receivable", { p_organization_id: input.organizationId,
    p_tenancy_id: input.tenancyId, p_charge_ids: input.chargeIds, p_reason: input.reason, p_idempotency_key: expect.stringMatching(/^[0-9a-f-]{36}$/) });
});

it("rejects changed actors, malformed keys and missing reviewed keys before posting", async () => {
  expect((await write(id(9))).status).toBe(409);
  expect((await write("invalid")).status).toBe(400);
  expect((await write(actorId, "invalid")).status).toBe(400);
  expect((await write(actorId, null)).status).toBe(400);
  expect(context).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();
});

it("refuses a stale selection with both memberships and replays the unchanged original on return", async () => {
  const alternate = id(9);
  context.mockResolvedValueOnce({ ...active(alternate), organizations: [{ organizationId: alternate }, { organizationId: input.organizationId }] })
    .mockResolvedValueOnce({ state: "revoked", active: null, organizations: [{ organizationId: input.organizationId }] });
  const stale = await write();
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ code: "REVIEW_SCOPE_CHANGED" });
  expect((await write()).status).toBe(409);
  expect(rpc).not.toHaveBeenCalled();
  const replay = await write();
  expect(replay.status).toBe(201);
  expect(await replay.json()).toEqual(receipt);
  expect(rpc).toHaveBeenCalledExactlyOnceWith("write_off_receivable", { p_organization_id: input.organizationId,
    p_tenancy_id: input.tenancyId, p_charge_ids: input.chargeIds, p_reason: input.reason, p_idempotency_key: key });
});

it("leaves recognized domain rejections definitive", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { message: "WRITE_OFF_CHARGE_NOT_AVAILABLE" } })
    .mockResolvedValueOnce({ data: null, error: { message: "INVALID_IDEMPOTENCY_KEY" } });
  const conflict = await write();
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toEqual({ error: "One or more charges are already settled or written off. Refresh and try again." });
  expect((await write(null)).status).toBe(422);
});

it.each([null, { code: "08006", message: "Connection lost" }, { code: "40001", message: "COMMAND_IN_PROGRESS" }])(
  "keeps a missing or uncertain write acknowledgement unconfirmed (%j)", async (error) => {
    rpc.mockResolvedValue({ data: null, error });
    const result = await write();
    expect(result.status).toBe(502);
    expect(await result.json()).toEqual({ error: "The write-off outcome could not be confirmed. Retry the original submission." });
  },
);

it("does not post if workspace verification fails, and does not confirm a mismatched receipt", async () => {
  context.mockResolvedValueOnce({ state: "error", active: null });
  expect((await write()).status).toBe(502);
  expect(rpc).not.toHaveBeenCalled();
  rpc.mockResolvedValueOnce({ data: { ...receipt, chargeIds: [id(9), id(10)] }, error: null });
  expect((await write()).status).toBe(502);
  expect(rpc).toHaveBeenCalledTimes(1);
});
