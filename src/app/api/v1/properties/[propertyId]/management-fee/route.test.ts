import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ active: vi.fn(), rpc: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: mocks.active }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/data/management-fees", () => ({ getPropertyManagementFee: mocks.read }));

import { GET, POST } from "./route";

const organizationId = "94000000-0000-4000-8000-000000000094";
const propertyId = "94000000-0000-4000-8000-000000000001";
const params = { params: Promise.resolve({ propertyId }) };
const post = (body: unknown, key = "fee-key-00000001") => POST(new Request(`http://127.0.0.1:3128/api/v1/properties/${propertyId}/management-fee`, {
  method: "POST", body: JSON.stringify(body), headers: { origin: "http://127.0.0.1:3128", host: "127.0.0.1:3128", "idempotency-key": key },
}), params);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.active.mockResolvedValue(organizationId);
  mocks.rpc.mockResolvedValue({ data: { ok: true }, error: null });
});

it("sends each action to its command with the key", async () => {
  await post({ action: "policy", organizationId, feeKind: "percent_of_income", rateBps: 800, flatMinor: null, expectedVersion: 0 });
  await post({ action: "post", organizationId, periodStart: "2026-11-01", periodEnd: "2026-11-30", expectedAmountMinor: 14800 });
  await post({ action: "reverse", organizationId, postingId: propertyId, reason: "Wrong rate" });
  expect(mocks.rpc.mock.calls.map(([name, args]) => [name, args.p_idempotency_key])).toEqual([
    ["set_management_fee_policy", "fee-key-00000001"], ["post_management_fee", "fee-key-00000001"], ["reverse_management_fee", "fee-key-00000001"]]);
  expect(mocks.rpc.mock.calls[1][1]).toMatchObject({ p_property_id: propertyId, p_expected_amount_minor: 14800 });
});

it("refuses a mismatched policy, a missing key and another workspace before the database", async () => {
  expect((await post({ action: "policy", organizationId, feeKind: "percent_of_income", rateBps: null, flatMinor: 100, expectedVersion: 0 })).status).toBe(400);
  expect((await post({ action: "reverse", organizationId, postingId: propertyId, reason: "x" }, "")).status).toBe(400);
  mocks.active.mockResolvedValueOnce("99000000-0000-4000-8000-000000000099");
  expect((await post({ action: "reverse", organizationId, postingId: propertyId, reason: "x" })).status).toBe(409);
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it("maps refusals and reads the quote", async () => {
  for (const [message, status] of [["PROPERTY_SCOPE_DENIED", 403], ["MANAGEMENT_FEE_CHANGED", 409], ["NO_MANAGEMENT_FEE_DUE", 422], ["boom", 503]] as const) {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message } });
    expect((await post({ action: "post", organizationId, periodStart: "2026-11-01", periodEnd: "2026-11-30", expectedAmountMinor: 1 })).status).toBe(status);
  }
  mocks.read.mockResolvedValueOnce({ mode: "ready", fee: { propertyId } });
  const response = await GET(new Request(`http://x/api?organizationId=${organizationId}&periodStart=2026-11-01&periodEnd=2026-11-30`), params);
  expect(response.status).toBe(200);
  expect(mocks.read).toHaveBeenCalledWith(organizationId, propertyId, "2026-11-01", "2026-11-30");
});
