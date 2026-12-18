import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ context: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));

import { POST } from "./route";

const organizationId = "91000000-0000-4000-8000-000000000091";
const workOrderId = "92000000-0000-4000-8000-000000000092";
const params = Promise.resolve({ workOrderId });

function request(body: unknown, { origin = "http://127.0.0.1:3128", key = "resident-note-key-0001" } = {}) {
  return new Request(`http://localhost:3128/api/v1/work-orders/${workOrderId}/resident-note`, {
    method: "POST",
    headers: { origin, host: "127.0.0.1:3128", "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId } });
  mocks.rpc.mockResolvedValue({ data: { workOrderId, residentNote: "Replaced the valve.", changed: true }, error: null });
});

it("saves the trimmed note under the caller's key", async () => {
  const response = await POST(request({ organizationId, note: "  Replaced the valve.  " }), { params });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(mocks.rpc).toHaveBeenCalledWith("set_work_order_resident_note", {
    p_organization_id: organizationId, p_work_order_id: workOrderId, p_note: "Replaced the valve.", p_idempotency_key: "resident-note-key-0001",
  });
});

it("refuses a cross-site post, a missing key, a long note and another workspace before calling the database", async () => {
  expect((await POST(request({ organizationId, note: "x" }, { origin: "https://evil.example" }), { params })).status).toBe(403);
  expect((await POST(request({ organizationId, note: "x" }, { key: "" }), { params })).status).toBe(400);
  expect((await POST(request({ organizationId, note: "x".repeat(1001) }), { params })).status).toBe(400);
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId: "99000000-0000-4000-8000-000000000099" } });
  expect((await POST(request({ organizationId, note: "x" }), { params })).status).toBe(409);
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it("maps database refusals to plain answers", async () => {
  const cases: Array<[string, number]> = [
    ["PROPERTY_SCOPE_DENIED", 403], ["WORK_ORDER_NOT_FOUND", 404], ["IDEMPOTENCY_CONFLICT", 409],
    ["WORK_ORDER_NOT_ELIGIBLE", 422], ["something else", 503],
  ];
  for (const [message, status] of cases) {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message } });
    expect((await POST(request({ organizationId, note: "Replaced the valve." }), { params })).status).toBe(status);
  }
});
