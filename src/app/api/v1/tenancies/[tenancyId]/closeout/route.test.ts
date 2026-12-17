import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ context: vi.fn(), getUser: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser }, rpc: mocks.rpc }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const tenancyId = "20000000-0000-4000-8000-000000000002";
const actorId = "30000000-0000-4000-8000-000000000003";
const idempotencyKey = "40000000-0000-4000-8000-000000000004";
const handback = { organizationId, expectedActorId: actorId, idempotencyKey, expectedVersion: 2,
  action: "record_return", effectiveOn: "2026-12-09", returnConfirmed: true };
const receipt = { tenancyId, version: 3, state: "returned", plannedReturnOn: "2026-12-08", returnedOn: handback.effectiveOn };

const submit = (body = handback) => POST(new Request(`http://127.0.0.1/api/v1/tenancies/${tenancyId}/closeout`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
}), { params: Promise.resolve({ tenancyId }) });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId } });
  mocks.getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  mocks.rpc.mockResolvedValue({ data: receipt, error: null });
});

it("returns the exact date and action receipt and repeats the same authorized SQL arguments", async () => {
  for (let index = 0; index < 2; index++) {
    const response = await submit();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual(receipt);
  }
  expect(mocks.getUser).toHaveBeenCalledTimes(2);
  expect(mocks.rpc).toHaveBeenCalledTimes(2);
  expect(mocks.rpc).toHaveBeenCalledWith("transition_tenancy_closeout", {
    p_organization_id: organizationId, p_tenancy_id: tenancyId, p_action: "record_return", p_expected_version: 2,
    p_effective_on: "2026-12-09", p_return_confirmed: true, p_idempotency_key: idempotencyKey,
  });
  expect(mocks.rpc.mock.calls[1]).toEqual(mocks.rpc.mock.calls[0]);
});

it("denies changed workspace and verified account before attempting handback", async () => {
  mocks.context.mockResolvedValueOnce({ state: "active", active: { organizationId: tenancyId } });
  const workspaceChanged = await submit();
  expect(workspaceChanged.status).toBe(409);
  expect(await workspaceChanged.json()).toMatchObject({ rejected: true });
  expect(mocks.getUser).not.toHaveBeenCalled();
  mocks.getUser.mockResolvedValueOnce({ data: { user: { id: tenancyId } }, error: null });
  const actorChanged = await submit();
  expect(actorChanged.status).toBe(401);
  expect(await actorChanged.json()).toMatchObject({ rejected: true, error: expect.stringContaining("original operator") });
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it.each([{ tenancyId: organizationId }, { version: 4 }, { state: "planned" }, { returnedOn: "2026-12-10" }])(
  "withholds success for a mismatched receipt %j", async (changes) => {
    mocks.rpc.mockResolvedValueOnce({ data: { ...receipt, ...changes }, error: null });
    const response = await submit();
    expect(response.status).toBe(502);
    expect(await response.json()).not.toHaveProperty("rejected");
  },
);

it("distinguishes an explicit command rejection from unavailable transport", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "23505", message: "CLOSEOUT_VERSION_CONFLICT" } });
  const rejected = await submit();
  expect(rejected.status).toBe(409);
  expect(await rejected.json()).toMatchObject({ rejected: true });
  mocks.rpc.mockRejectedValueOnce(new TypeError("Disconnected"));
  const unavailable = await submit();
  expect(unavailable.status).toBe(502);
  expect(await unavailable.json()).not.toHaveProperty("rejected");
});
