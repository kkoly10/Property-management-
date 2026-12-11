import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";
import { getRentalInquiryWorkspace } from "./rental-inquiries";
import { rentalQueueInput } from "./queue-cursor";

const mocks = vi.hoisted(() => ({ client: vi.fn(), context: vi.fn(), fetch: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.client }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));

const organizationId = "a1000000-0000-4000-8000-000000000001";
const unitId = "a1000000-0000-4000-8000-000000000002";
const propertyId = "a1000000-0000-4000-8000-000000000003";
const listingId = "a1000000-0000-4000-8000-000000000004";
const tie = "2026-12-09T12:00:00.123456+00:00";
const oneMicrosecondEarlier = "2026-12-09T12:00:00.123455+00:00";

function inquiry(index: number, status: "open" | "closed" = "open", created_at = tie) {
  return {
    id: `a2000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
    public_reference: `INQ-${index.toString(16).toUpperCase().padStart(12, "0")}`,
    listing_id: listingId, unit_id: unitId, first_name: "Synthetic", last_name: "Prospect",
    email: "fixture@prospect.invalid", question: "Is the fixture rental available?", topic: null,
    status, verified_at: tie, created_at, version: 1,
  };
}

const firstRows = Array.from({ length: 21 }, (_, index) => inquiry(113 - index));
const after = firstRows[19];
const older = inquiry(1, "open", oneMicrosecondEarlier);
const closed = inquiry(114, "closed", oneMicrosecondEarlier);
const foreign = inquiry(150);
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });

function requests(method: string) {
  return mocks.fetch.mock.calls.flatMap(([input, options]) => {
    const url = new URL(String(input));
    return options.method === method && url.pathname === "/rest/v1/rental_inquiries" ? [url.searchParams] : [];
  });
}

function expectScope(params: URLSearchParams) {
  expect(params.get("organization_id")).toBe(`eq.${organizationId}`);
  expect(params.get("unit_id")).toBe(`eq.${unitId}`);
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId, customerPath: "property_manager" } });
  mocks.client.mockResolvedValue(createSupabaseClient("http://127.0.0.1:9", "synthetic-test-key", {
    global: { fetch: mocks.fetch },
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  }));
  mocks.fetch.mockImplementation(async (input: string | URL, options: RequestInit) => {
    const url = new URL(String(input));
    const params = url.searchParams;
    if (url.pathname.endsWith("/rpc/get_professional_rental_unit_access")) {
      expect(JSON.parse(String(options.body))).toEqual({ p_organization_id: organizationId, p_unit_id: unitId });
      return json({ propertyId, canManageListing: false, canPrepareApplication: true });
    }
    if (url.pathname === "/rest/v1/units") return json([{ unit_code: "101", property_id: propertyId }]);
    if (url.pathname === "/rest/v1/properties") return json([{ address_line1: "Fixture address" }]);
    if (url.pathname !== "/rest/v1/rental_inquiries") throw new Error("Unexpected fixture request");

    expectScope(params);
    if (options.method === "HEAD") {
      expect(new Headers(options.headers).get("prefer")).toBe("count=exact");
      return new Response(null, { headers: { "content-range": params.get("status") === "in.(closed)" ? "*/23" : "*/113" } });
    }
    if (params.get("select") === "id,created_at") {
      return json(params.get("id") === `eq.${after.id}` ? [{ id: after.id, created_at: tie }] : []);
    }
    if (params.get("public_reference")) return json([older, closed].filter(
      (item) => params.get("public_reference") === `eq.${item.public_reference}`,
    ));
    if (params.has("or")) return json([older]);
    return json(params.get("status") === "in.(closed)" ? [closed] : firstRows);
  });
});

it("keeps the exact scoped HEAD total separate from the 20-record inquiry page", async () => {
  const selected = await getRentalInquiryWorkspace(unitId, rentalQueueInput({}, "INQ"));
  expect(selected).toMatchObject({ mode: "ready", total: 113, nextId: after.id });
  expect(selected.items.map(({ id }) => id)).toEqual(firstRows.slice(0, 20).map(({ id }) => id));
  expect(requests("HEAD")).toHaveLength(1);
  expect(requests("HEAD")[0].get("status")).toBe("in.(open)");
  expect(requests("GET")[0].get("order")).toBe("created_at.desc,id.desc");
  expect(requests("GET")[0].get("limit")).toBe("21");
});

it("seeks after an exact scoped timestamp and UUID without discarding microseconds or offset", async () => {
  const selected = await getRentalInquiryWorkspace(unitId, rentalQueueInput({ view: "open", after: `open.${after.id}` }, "INQ"));
  expect(selected).toMatchObject({ mode: "ready", total: 113, nextId: null });
  expect(selected.items.map(({ id }) => id)).toEqual([older.id]);
  const [anchorRequest, pageRequest] = requests("GET");
  expect(anchorRequest.get("id")).toBe(`eq.${after.id}`);
  expect(anchorRequest.get("status")).toBe("in.(open,closed)");
  expect(pageRequest.get("status")).toBe("in.(open)");
  expect(pageRequest.get("or")).toBe(`(created_at.lt.${tie},and(created_at.eq.${tie},id.lt.${after.id}))`);
  expect(requests("HEAD")[0].has("or")).toBe(false);
});

it("keeps the History count filtered and opens an exact older reference outside the first page", async () => {
  const history = await getRentalInquiryWorkspace(unitId, rentalQueueInput({ view: "history" }, "INQ"));
  expect(history).toMatchObject({ total: 23, items: [{ id: closed.id, status: "closed" }] });
  expect(requests("HEAD")[0].get("status")).toBe("in.(closed)");

  const selected = await getRentalInquiryWorkspace(unitId, rentalQueueInput({ ref: older.public_reference }, "INQ"));
  expect(selected).toMatchObject({ mode: "ready", items: [{ id: older.id, publicReference: older.public_reference }] });
  const exact = requests("GET").at(-1)!;
  expect(exact.get("public_reference")).toBe(`eq.${older.public_reference}`);
  expect(exact.get("status")).toBe("in.(open,closed)");
  expect(exact.has("limit")).toBe(false);
  expect(requests("HEAD")).toHaveLength(1);
});

it("does not recover a cursor from an inquiry unavailable inside the selected unit", async () => {
  const selected = await getRentalInquiryWorkspace(unitId, rentalQueueInput({ after: `open.${foreign.id}` }, "INQ"));
  expect(selected).toMatchObject({ mode: "error", items: [] });
  expect(requests("HEAD")).toHaveLength(0);
  expect(requests("GET")).toHaveLength(1);
  expect(requests("GET")[0].get("id")).toBe(`eq.${foreign.id}`);
});
