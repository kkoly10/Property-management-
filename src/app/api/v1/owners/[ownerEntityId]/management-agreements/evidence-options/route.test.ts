import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ context: vi.fn(), options: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/data/management-agreement-options", () => ({ getManagementAgreementOptionsPage: mocks.options }));

const origin = "https://app.crecyos.com";
const organizationId = "10000000-0000-4000-8000-000000000001";
const propertyId = "10000000-0000-4000-8000-000000000002";
const ownerId = "10000000-0000-4000-8000-000000000003";
const bookId = "10000000-0000-4000-8000-000000000004";
const versionId = "10000000-0000-4000-8000-000000000005";
const page = { mode: "ready", items: [], total: 0, nextId: null, selected: null, invalidCursor: false, scopeUnavailable: false };

function post(input: Record<string, unknown> = {}, overrides: { origin?: string; ownerId?: string } = {}) {
  const exactOwner = overrides.ownerId ?? ownerId;
  return POST(new Request(`${origin}/api/v1/owners/${exactOwner}/management-agreements/evidence-options`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: overrides.origin ?? origin },
    body: JSON.stringify({ organizationId, propertyId, bookId, ...input }),
  }), { params: Promise.resolve({ ownerEntityId: exactOwner }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId } });
  mocks.options.mockResolvedValue(page);
});

it("reads the requested file only under the exact workspace, property, owner, and book", async () => {
  const response = await post({ selectedId: versionId, query: "  verified.pdf  " });
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await response.json()).toEqual(page);
  expect(mocks.options).toHaveBeenCalledExactlyOnceWith({ organizationId, propertyId, ownerId, bookId }, { selectedId: versionId, query: "verified.pdf" });
});

it("rejects invalid, cross-origin and changed-workspace requests before reading candidates", async () => {
  expect((await post({}, { origin: "https://example.test" })).status).toBe(403);
  expect((await post({}, { ownerId: "invalid" })).status).toBe(400);
  expect((await post({ bookId: "invalid" })).status).toBe(400);
  expect((await post({ ownerId })).status).toBe(400);
  expect(mocks.context).not.toHaveBeenCalled();
  expect((await post({ organizationId: propertyId })).status).toBe(409);
  expect(mocks.options).not.toHaveBeenCalled();
});

it("returns no candidates when the current reviewer loses the required scope", async () => {
  mocks.options.mockResolvedValueOnce({ mode: "forbidden" }).mockResolvedValueOnce({ mode: "missing" });
  for (const status of [403, 404]) {
    const response = await post();
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: "Management agreement options are unavailable." });
  }
});
