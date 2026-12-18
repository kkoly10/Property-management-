import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ context: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));

import { POST } from "./route";

const organizationId = "91000000-0000-4000-8000-000000000091";
const request = (body: unknown, { origin = "http://127.0.0.1:3128", key = "approval-limit-key-1" } = {}) =>
  new Request("http://localhost:3128/api/v1/settings/owner-approval-limit", {
    method: "POST", body: JSON.stringify(body),
    headers: { origin, host: "127.0.0.1:3128", "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) },
  });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId } });
  mocks.rpc.mockResolvedValue({ data: { thresholdMinor: 50000, version: 5, changed: true }, error: null });
});

it("passes the limit, version and key straight to the command", async () => {
  const response = await POST(request({ organizationId, thresholdMinor: 50000, expectedVersion: 4 }));
  expect(response.status).toBe(200);
  expect(mocks.rpc).toHaveBeenCalledWith("set_owner_approval_limit", {
    p_organization_id: organizationId, p_threshold_minor: 50000, p_expected_version: 4, p_idempotency_key: "approval-limit-key-1",
  });
});

it("refuses bad input, another site, a missing key and another workspace without calling the database", async () => {
  expect((await POST(request({ organizationId, thresholdMinor: -1, expectedVersion: 4 }))).status).toBe(400);
  expect((await POST(request({ organizationId, thresholdMinor: 1, expectedVersion: 4 }, { key: "" }))).status).toBe(400);
  expect((await POST(request({ organizationId, thresholdMinor: 1, expectedVersion: 4 }, { origin: "https://evil.example" }))).status).toBe(403);
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId: "99000000-0000-4000-8000-000000000099" } });
  expect((await POST(request({ organizationId, thresholdMinor: 1, expectedVersion: 4 }))).status).toBe(409);
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it("maps the command's refusals", async () => {
  for (const [message, status] of [["ORGANIZATION_SCOPE_DENIED", 403], ["VERSION_CONFLICT", 409], ["INVALID_OWNER_APPROVAL_LIMIT", 422], ["boom", 503]] as const) {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message } });
    expect((await POST(request({ organizationId, thresholdMinor: 1, expectedVersion: 4 }))).status).toBe(status);
  }
});
