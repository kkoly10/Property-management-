import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const loader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/data/rental-agreements", () => ({ getStandaloneAgreementIssueOptionsPage: loader }));

const origin = "https://app.crecyos.com";
const organizationId = "10000000-0000-4000-8000-000000000001";
const propertyId = "20000000-0000-4000-8000-000000000002";
const unitId = "30000000-0000-4000-8000-000000000003";
const input = { kind: "documents", propertyId, unitId };
const page = { mode: "ready", items: [], total: 0, nextId: null, selected: null, invalidCursor: false, scopeUnavailable: false };

function request(change: Record<string, unknown> = {}, requestOrigin = origin) {
  return new Request(`${origin}/api/v1/rental-agreements/issue-options`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: requestOrigin },
    body: JSON.stringify({ ...input, organizationId, ...change }),
  });
}

beforeEach(() => {
  loader.mockReset();
  loader.mockResolvedValue(page);
});

it("returns only scoped options and marks the response private", async () => {
  const response = await POST(request({ query: "  apartment  " }));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual(page);
  expect(loader).toHaveBeenCalledExactlyOnceWith(organizationId, { ...input, query: "apartment" });
});

it("refuses unsupported parents and cross-origin input before any data read", async () => {
  expect((await POST(request({ unitId: undefined }))).status).toBe(400);
  expect((await POST(request({ kind: "units" }))).status).toBe(400);
  expect((await POST(request({}, "https://example.test"))).status).toBe(403);
  expect(loader).not.toHaveBeenCalled();
});

it.each([["signedOut", 401], ["workspaceChanged", 409], ["mfaRequired", 403], ["forbidden", 403]])(
  "preserves the %s denial without returning options", async (mode, status) => {
    loader.mockResolvedValueOnce({ mode });
    const response = await POST(request());
    expect(response.status).toBe(status);
    const result = await response.json();
    expect(result.mode).toBe(mode);
    expect(result).not.toHaveProperty("items");
  },
);
