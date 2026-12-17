import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const { getUser, getActiveOrganizationId, rpc } = vi.hoisted(() => ({
  getUser: vi.fn(), getActiveOrganizationId: vi.fn(), rpc: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, rpc }) }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId }));

const workOrderId = "10000000-0000-4000-8000-000000000001";
const actorId = "10000000-0000-4000-8000-000000000002";
const organizationId = "10000000-0000-4000-8000-000000000003";
const otherId = "10000000-0000-4000-8000-000000000004";
const result = { workOrderId, journalTransactionId: "10000000-0000-4000-8000-000000000005", amountMinor: 25000, currencyCode: "USD" };

function post(expectedActorId?: string) {
  const request = new Request(`https://app.crecyos.com/api/v1/work-orders/${workOrderId}/cost`, {
    method: "POST", headers: { "content-type": "application/json", "idempotency-key": "exact-work-order-cost" },
    body: JSON.stringify({ organizationId, expectedActorId, amountMinor: 25000, currencyCode: "USD" }),
  });
  return POST(request, { params: Promise.resolve({ workOrderId }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  getUser.mockResolvedValue({ data: { user: { id: actorId } } });
  getActiveOrganizationId.mockResolvedValue(organizationId);
  rpc.mockResolvedValue({ data: result });
});

it("refuses an account or active workspace change before the posting RPC", async () => {
  expect((await post(otherId)).status).toBe(409);
  getActiveOrganizationId.mockResolvedValueOnce(otherId);
  expect((await post(actorId)).status).toBe(409);
  expect(rpc).not.toHaveBeenCalled();
});

it("allows the original scope and the existing API shape", async () => {
  const response = await post(actorId);
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual(result);
  expect(rpc).toHaveBeenCalledWith("record_work_order_cost", {
    p_organization_id: organizationId, p_work_order_id: workOrderId, p_amount_minor: 25000,
    p_currency_code: "USD", p_memo: null, p_idempotency_key: "exact-work-order-cost",
  });

  getActiveOrganizationId.mockResolvedValueOnce(null);
  expect((await post()).status).toBe(201);
  expect(getActiveOrganizationId).toHaveBeenCalledOnce();
});
