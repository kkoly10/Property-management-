import { beforeEach, expect, it, vi } from "vitest";
import { depositExpectedActorHeader, depositOperationReceiptHeader, depositRejectionHeader } from "@/lib/validation/tenancy-deposit";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ context: vi.fn(), getUser: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser }, rpc: mocks.rpc }) }));

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const organizationId = id(1);
const tenancyId = id(2);
const actorId = id(3);
const operationKey = id(4);
const entry = { kind: "correction", targetId: id(5), detail: "Correct the recorded deduction." };
const command = { organizationId, operationKey, expectedVersion: 4, entry };
const receipt = { tenancyId, entryId: id(6), version: 5 };

function submit(expectedActor: string | null = actorId) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (expectedActor !== null) headers.set(depositExpectedActorHeader, expectedActor);
  return POST(new Request(`http://127.0.0.1/api/v1/tenancies/${tenancyId}/deposit`, {
    method: "POST", headers, body: JSON.stringify(command),
  }), { params: Promise.resolve({ tenancyId }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId } });
  mocks.getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  mocks.rpc.mockResolvedValue({ data: receipt, error: null });
});

it("confirms only the exact next version and associates the accepted response with the unchanged operation", async () => {
  for (let index = 0; index < 2; index++) {
    const response = await submit();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get(depositOperationReceiptHeader)).toBe(operationKey);
    expect(response.headers.get(depositRejectionHeader)).toBeNull();
    expect(await response.json()).toEqual(receipt);
  }
  expect(mocks.getUser).toHaveBeenCalledTimes(2);
  expect(mocks.rpc.mock.calls).toEqual(Array.from({ length: 2 }, () => ["record_tenancy_deposit_entry", {
    p_organization_id: organizationId, p_tenancy_id: tenancyId, p_expected_version: 4,
    p_operation_key: operationKey, p_entry: entry,
  }]));
});

it("preserves the canonical JSON request and receipt for callers without an expected-actor header", async () => {
  const response = await submit(null);
  expect(response.status).toBe(200);
  expect(response.headers.get(depositOperationReceiptHeader)).toBeNull();
  expect(await response.json()).toEqual(receipt);
  expect(mocks.getUser).not.toHaveBeenCalled();
  expect(mocks.rpc).toHaveBeenCalledOnce();
});

it("blocks a changed workspace or account and malformed actor expectation before any guarded write", async () => {
  mocks.context.mockResolvedValueOnce({ state: "active", active: { organizationId: id(7) } });
  const workspace = await submit();
  expect(workspace.status).toBe(409);
  expect(workspace.headers.get(depositRejectionHeader)).toBe("true");
  expect(mocks.getUser).not.toHaveBeenCalled();
  mocks.getUser.mockResolvedValueOnce({ data: { user: { id: id(8) } }, error: null });
  const account = await submit();
  expect(account.status).toBe(401);
  expect(account.headers.get(depositRejectionHeader)).toBe("true");
  expect(await account.json()).toMatchObject({ error: expect.stringContaining("original operator") });
  expect((await submit("invalid")).status).toBe(422);
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it.each([null, { ...receipt, tenancyId: id(7) }, { ...receipt, version: 4 }, { ...receipt, version: 6 },
  { ...receipt, entryId: null }])("withholds confirmation for a missing or mismatched database receipt %j", async (data) => {
  mocks.rpc.mockResolvedValueOnce({ data, error: null });
  const response = await submit();
  expect(response.status).toBe(502);
  expect(response.headers.get(depositOperationReceiptHeader)).toBeNull();
  expect(response.headers.get(depositRejectionHeader)).toBeNull();
});

it("distinguishes a definitive command refusal from an unconfirmed transport", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "23514", message: "DEPOSIT_TARGET_INVALID" } })
    .mockRejectedValueOnce(new TypeError("Disconnected"));
  const rejected = await submit();
  expect(rejected.status).toBe(422);
  expect(rejected.headers.get(depositRejectionHeader)).toBe("true");
  const unavailable = await submit();
  expect(unavailable.status).toBe(502);
  expect(unavailable.headers.get(depositRejectionHeader)).toBeNull();
});
