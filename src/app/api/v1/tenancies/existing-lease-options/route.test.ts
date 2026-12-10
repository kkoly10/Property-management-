import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ context: vi.fn(), options: vi.fn(), getUser: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/data/leasing", () => ({ getExistingLeaseOptionsPage: mocks.options }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser } }) }));

const origin = "https://app.crecyos.com";
const organizationId = "10000000-0000-4000-8000-000000000001";
const propertyId = "20000000-0000-4000-8000-000000000002";
const unitId = "30000000-0000-4000-8000-000000000003";
const versionId = "40000000-0000-4000-8000-000000000004";
const actorId = "50000000-0000-4000-8000-000000000005";
const query = { kind: "documents", propertyId, unitId, selectedId: versionId };
const page = { mode: "ready", total: 0, items: [], nextId: null, selected: null, invalidCursor: false, scopeUnavailable: false };

function request(input: Record<string, unknown> = {}, requestOrigin = origin) {
  return new Request(`${origin}/api/v1/tenancies/existing-lease-options`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: requestOrigin },
    body: JSON.stringify({ organizationId, ...query, ...input }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId, customerPath: "property_manager" } });
  mocks.options.mockResolvedValue(page);
  mocks.getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
});

it("loads an exact version independently of the current document page and forbids caching", async () => {
  const response = await POST(request({ query: "  Signed lease  " }));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual(page);
  expect(mocks.options).toHaveBeenCalledExactlyOnceWith(organizationId, { ...query, query: "Signed lease" });
  expect(mocks.getUser).not.toHaveBeenCalled();
});

it("refuses a stale workspace without loading the other workspace's records", async () => {
  expect((await POST(request({ organizationId: unitId }))).status).toBe(409);
  expect(mocks.options).not.toHaveBeenCalled();
});

it("binds local draft recovery to the verified actor even when both actors share the workspace", async () => {
  expect((await POST(request({ expectedActorId: unitId }))).status).toBe(409);
  expect(mocks.options).not.toHaveBeenCalled();
  expect((await POST(request({ expectedActorId: actorId }))).status).toBe(200);
  expect(mocks.options).toHaveBeenCalledExactlyOnceWith(organizationId, query);
});

it("refuses invalid scope and cross-origin requests before resolving a workspace", async () => {
  expect((await POST(request({ unitId: undefined }))).status).toBe(400);
  expect((await POST(request({ kind: "properties" }))).status).toBe(400);
  expect((await POST(request({}, "https://example.test"))).status).toBe(403);
  expect(mocks.context).not.toHaveBeenCalled();
});

it("preserves denied scope and read failures without returning options", async () => {
  mocks.options.mockResolvedValueOnce({ mode: "forbidden" }).mockResolvedValueOnce({ mode: "error", requestId: "fixture-request" });
  const denied = await POST(request());
  expect(denied.status).toBe(403);
  expect(await denied.json()).toEqual({ error: "These lease options are unavailable." });
  const unavailable = await POST(request());
  expect(unavailable.status).toBe(503);
  expect(await unavailable.json()).toEqual({ error: "Lease options could not be loaded.", requestId: "fixture-request" });
});
