import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), getUser: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc, auth: { getUser: mocks.getUser } }) }));

import { GET, PATCH } from "./route";

const personId = "10000000-0000-4000-8000-000000000001";
const organizationId = "20000000-0000-4000-8000-000000000002";
const context = { params: Promise.resolve({ personId }) };
const patch = (body: object, key: string | null = "contact-key-0001") => PATCH(new Request(`https://app.crecyos.com/api/v1/residents/${personId}`, {
  method: "PATCH", headers: { "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) }, body: JSON.stringify(body),
}), context);
const body = { organizationId, firstName: "Ana", lastName: "Diaz", email: "ana@example.com", phone: "2025550142", expectedVersion: 2 };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: "actor" } }, error: null });
});

describe("PATCH /api/v1/residents/[personId]", () => {
  it("sends the normalized contact, version and key to the command", async () => {
    mocks.rpc.mockResolvedValue({ data: { personId, version: 3 }, error: null });
    const response = await patch(body);
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("update_resident_contact", {
      p_organization_id: organizationId, p_person_id: personId, p_first_name: "Ana", p_last_name: "Diaz", p_email: "ana@example.com",
      p_phone_e164: "+12025550142", p_expected_version: 2, p_idempotency_key: "contact-key-0001",
    });
  });

  it("refuses a missing key or signed-out caller before the command", async () => {
    expect((await patch(body, null)).status).toBe(400);
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    expect((await patch(body)).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["PROPERTY_SCOPE_DENIED", 403, undefined],
    ["RESIDENT_NOT_FOUND", 404, undefined],
    ["RESIDENT_VERSION_CONFLICT", 409, "VERSION_CONFLICT"],
    ["RESIDENT_EMAIL_LOCKED", 409, "RESIDENT_EMAIL_LOCKED"],
    ["IDEMPOTENCY_CONFLICT", 409, "IN_PROGRESS"],
    ["INVALID_PHONE", 422, "INVALID_PHONE"],
  ])("maps %s to %i", async (message, status, code) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "P0001", message } });
    const response = await patch(body);
    expect(response.status).toBe(status);
    expect((await response.json() as { code?: string }).code).toBe(code);
  });

  it("reports an unmigrated database as unavailable", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "42883", message: "function public.update_resident_contact does not exist" } });
    expect((await patch(body)).status).toBe(503);
  });
});

describe("GET /api/v1/residents/[personId]", () => {
  it("requires the workspace and returns the command's read model", async () => {
    expect((await GET(new Request(`https://app.crecyos.com/api/v1/residents/${personId}`), context)).status).toBe(400);
    mocks.rpc.mockResolvedValue({ data: { personId, version: 2, portalAccess: "active" }, error: null });
    const response = await GET(new Request(`https://app.crecyos.com/api/v1/residents/${personId}?organizationId=${organizationId}`), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledWith("get_resident_contact", { p_organization_id: organizationId, p_person_id: personId });
  });
});
