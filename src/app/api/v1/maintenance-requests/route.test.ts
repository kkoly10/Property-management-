import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const mock = vi.hoisted(() => ({ rpc: vi.fn(), getUser: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: mock.getUser }, rpc: mock.rpc }) }));

const key = "10000000-0000-4000-8000-000000000001";
const tenancyId = "10000000-0000-4000-8000-000000000002";
const evidenceDocumentIds = ["10000000-0000-4000-8000-000000000003"];

function request() {
  return new Request("http://127.0.0.1:3000/api/v1/maintenance-requests", {
    method: "POST", headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({ tenancyId, category: "plumbing", title: "Sink leak", description: "The sink is leaking near the drain.", evidenceDocumentIds }),
  });
}

beforeEach(() => {
  mock.getUser.mockReset().mockResolvedValue({ data: { user: { id: "resident-fixture" } }, error: null });
  mock.rpc.mockReset();
});

it("passes the exact tenure, finalized evidence, and caller's key to the existing command", async () => {
  const receipt = { maintenanceRequestId: "70000000-0000-4000-8000-000000000010", publicReference: "MR-700000000000", status: "new" };
  mock.rpc.mockResolvedValue({ data: receipt, error: null });
  const response = await POST(request());
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual(receipt);
  expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("submit_maintenance_request", {
    p_tenancy_id: tenancyId, p_category: "plumbing", p_title: "Sink leak", p_description: "The sink is leaking near the drain.",
    p_priority_requested: null, p_access_permission: null, p_preferred_times: [], p_evidence_document_ids: evidenceDocumentIds, p_idempotency_key: key,
  });
});

it.each([
  ["TENANCY_SCOPE_DENIED", "TENANCY_SCOPE_DENIED", 403],
  ["TENANCY_NOT_ACTIVE", "TENANCY_UNAVAILABLE", 422],
  ["EVIDENCE_NOT_AVAILABLE", "EVIDENCE_NOT_AVAILABLE", 422],
  ["IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_CONFLICT", 409],
  ["MAINTENANCE_RATE_LIMITED", "MAINTENANCE_RATE_LIMITED", 429],
])("identifies the known %s refusal without changing its HTTP status", async (message, code, status) => {
  mock.rpc.mockResolvedValue({ data: null, error: { message } });
  const response = await POST(request());
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ code, error: expect.any(String) });
});

it("leaves an unclassified command response unconfirmed", async () => {
  mock.rpc.mockResolvedValue({ data: null, error: { message: "COMMAND_IN_PROGRESS" } });
  const response = await POST(request());
  expect(response.status).toBe(422);
  expect(await response.json()).toEqual({ error: "The maintenance request could not be submitted." });
});
