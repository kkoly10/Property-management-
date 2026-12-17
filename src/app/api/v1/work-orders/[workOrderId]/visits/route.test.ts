import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ context: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));

import { POST } from "./route";

const organizationId = "91000000-0000-4000-8000-000000000091";
const workOrderId = "92000000-0000-4000-8000-000000000092";
const operationId = "93000000-0000-4000-8000-000000000093";
const params = Promise.resolve({ workOrderId });

function request(origin: string, host = "127.0.0.1:3128", forwardedHost = host) {
  return new Request(`http://localhost:3128/api/v1/work-orders/${workOrderId}/visits`, {
    method: "POST",
    headers: { origin, host, "x-forwarded-host": forwardedHost, "content-type": "application/json" },
    body: JSON.stringify({ organizationId, expectedVersion: 3, operationId, action: "no_show", reason: "Fixture vendor did not arrive",
      scheduledStart: null, scheduledEnd: null }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId } });
  mocks.rpc.mockResolvedValue({ data: { eventId: operationId, version: 4, status: "accepted", replayed: false }, error: null });
});
afterEach(() => vi.unstubAllEnvs());

it("accepts the same public loopback origin when the server URL uses localhost", async () => {
  const response = await POST(request("http://127.0.0.1:3128"), { params });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(mocks.rpc).toHaveBeenCalledWith("record_work_order_visit_change", {
    p_organization_id: organizationId, p_work_order_id: workOrderId, p_expected_version: 3,
    p_operation_id: operationId, p_action: "no_show", p_reason: "Fixture vendor did not arrive",
    p_scheduled_start: null, p_scheduled_end: null,
  });
});

it("accepts the recognized HTTPS operator origin through the server", async () => {
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.crecyos.com");
  expect((await POST(request("https://app.crecyos.com", "app.crecyos.com"), { params })).status).toBe(200);
});

it("rejects requests from another origin before loading workspace authority", async () => {
  const response = await POST(request("http://127.0.0.1:4555", "127.0.0.1:3128", "127.0.0.1:4555"), { params });
  expect(response.status).toBe(403);
  expect(mocks.context).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});
