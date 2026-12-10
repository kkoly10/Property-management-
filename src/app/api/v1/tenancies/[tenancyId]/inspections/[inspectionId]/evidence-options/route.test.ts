import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ context: vi.fn(), options: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/data/inspection-evidence-options", () => ({ getInspectionEvidenceOptionsPage: mocks.options }));

const origin = "https://app.crecyos.com";
const organizationId = "10000000-0000-4000-8000-000000000001";
const tenancyId = "10000000-0000-4000-8000-000000000002";
const inspectionId = "10000000-0000-4000-8000-000000000003";
const selectedId = "10000000-0000-4000-8000-000000000004";
const page = { mode: "ready", canAttach: true, items: [], total: 0, nextId: null, selected: null,
  invalidCursor: false, scopeUnavailable: false };

function post(input: Record<string, unknown> = {}, overrides: { origin?: string; inspectionId?: string } = {}) {
  const exactInspection = overrides.inspectionId ?? inspectionId;
  return POST(new Request(`${origin}/api/v1/tenancies/${tenancyId}/inspections/${exactInspection}/evidence-options`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: overrides.origin ?? origin },
    body: JSON.stringify({ organizationId, ...input }),
  }), { params: Promise.resolve({ tenancyId, inspectionId: exactInspection }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId } });
  mocks.options.mockResolvedValue(page);
});

it("binds reads to the exact tenancy and inspection in the selected workspace", async () => {
  const response = await post({ query: "  older-scan.pdf  ", selectedId });
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await response.json()).toEqual(page);
  expect(mocks.options).toHaveBeenCalledExactlyOnceWith(organizationId, tenancyId, inspectionId, { query: "older-scan.pdf", selectedId });
});

it("refuses cross-origin, invalid scope, and stale workspace requests before reading versions", async () => {
  expect((await post({}, { origin: "https://example.test" })).status).toBe(403);
  expect((await post({}, { inspectionId: "invalid" })).status).toBe(400);
  expect((await post({ propertyId: tenancyId })).status).toBe(400);
  expect(mocks.context).not.toHaveBeenCalled();
  expect((await post({ organizationId: tenancyId })).status).toBe(409);
  expect(mocks.options).not.toHaveBeenCalled();
});

it("keeps inaccessible scope and retryable failures private", async () => {
  mocks.options.mockResolvedValueOnce({ mode: "missing" }).mockResolvedValueOnce({ mode: "error", requestId: "fixture-request" });
  const missing = await post();
  expect(missing.status).toBe(404);
  expect(missing.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await missing.json()).toEqual({ error: "Inspection unavailable." });
  const unavailable = await post();
  expect(unavailable.status).toBe(503);
  expect(await unavailable.json()).toEqual({ error: "Scanned versions could not be loaded.", requestId: "fixture-request" });
});
