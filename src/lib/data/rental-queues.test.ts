import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";
import { getRentalInquiryWorkspace } from "./rental-inquiries";
import { rentalQueueInput } from "./queue-cursor";
import { getRentalQueue } from "./rental-queues";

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
const converted = { id: inquiry(151).id, status: "converted", created_at: tie };
const canceledTour = { id: inquiry(152).id, public_reference: "TOUR-000000000098", status: "confirmed", created_at: tie, cancelled_at: tie };
const currentTour = { id: inquiry(153).id, status: "requested", created_at: tie, cancelled_at: null };
const queueRows = {
  rental_inquiries: [after, closed], rental_applications: [converted], rental_tour_requests: [canceledTour, currentTour],
};
type QueueTable = keyof typeof queueRows;
const columns = "id,status,created_at,public_reference";
const tourColumns = columns + ",cancelled_at";
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });

function requests(method: string, table: QueueTable = "rental_inquiries") {
  return mocks.fetch.mock.calls.flatMap(([input, options]) => {
    const url = new URL(String(input));
    return options.method === method && url.pathname === `/rest/v1/${table}` ? [url.searchParams] : [];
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
    const table = url.pathname.split("/").at(-1) as QueueTable;
    if (!Object.hasOwn(queueRows, table)) throw new Error("Unexpected fixture request");

    expectScope(params);
    const statuses = params.get("status")?.slice(4, -1).split(",") ?? [];
    const cancellation = params.get("cancelled_at");
    const matching = queueRows[table].filter((row) => statuses.includes(row.status)
      && (cancellation !== "is.null" || ("cancelled_at" in row && row.cancelled_at === null))
      && (cancellation !== "not.is.null" || ("cancelled_at" in row && row.cancelled_at !== null)));
    if (options.method === "HEAD") {
      expect(new Headers(options.headers).get("prefer")).toBe("count=exact");
      const total = table === "rental_inquiries" ? statuses.includes("closed") ? 23 : 113 : matching.length;
      return new Response(null, { headers: { "content-range": `*/${total}` } });
    }
    if (params.get("select") === "id,created_at") {
      return json(matching.filter(({ id }) => params.get("id") === `eq.${id}`)
        .map(({ id, created_at }) => ({ id, created_at })));
    }
    if (table !== "rental_inquiries") {
      if (params.get("public_reference")) return json(matching.filter((row) =>
        "public_reference" in row && params.get("public_reference") === `eq.${row.public_reference}`));
      return json(params.has("or") ? [] : matching);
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
  expect(anchorRequest.get("status")).toBe("in.(open)");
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

it.each([
  { table: "rental_inquiries", view: "open", row: closed, status: "in.(open)", cancellation: null },
  { table: "rental_applications", view: "open", row: converted, status: "in.(submitted,lease_preparation)", cancellation: null },
  { table: "rental_tour_requests", view: "open", row: canceledTour, status: "in.(requested,confirmed)", cancellation: "is.null" },
  { table: "rental_tour_requests", view: "history", row: currentTour, status: "in.(requested,confirmed)", cancellation: "not.is.null" },
] as const)("rejects a $table cursor outside the $view view", async ({ table, view, row, status, cancellation }) => {
  const selected = await getRentalQueue(unitId, table, columns, { view, afterId: row.id, reference: null });
  expect(selected).toMatchObject({ mode: "error", rows: [], nextId: null });
  const [anchor] = requests("GET", table);
  expect(requests("GET", table)).toHaveLength(1);
  expect(requests("HEAD", table)).toHaveLength(0);
  expect(anchor.get("id")).toBe(`eq.${row.id}`);
  expect(anchor.get("status")).toBe(status);
  expect(anchor.get("cancelled_at")).toBe(cancellation);
});

it("uses the same cancellation filter for a valid tour history cursor, page and count", async () => {
  const selected = await getRentalQueue(unitId, "rental_tour_requests", tourColumns, { view: "history", afterId: canceledTour.id, reference: null });
  expect(selected).toMatchObject({ mode: "ready", rows: [], total: 1 });
  const [anchor, page] = requests("GET", "rental_tour_requests");
  const [count] = requests("HEAD", "rental_tour_requests");
  for (const query of [anchor, page, count]) {
    expect(query.get("status")).toBe("in.(requested,confirmed)");
    expect(query.get("cancelled_at")).toBe("not.is.null");
  }
  expect(page.get("or")).toBe(`(created_at.lt.${tie},and(created_at.eq.${tie},id.lt.${canceledTour.id}))`);
  expect(count.has("or")).toBe(false);
});

it("preserves a verified tour's exact reference after cancellation", async () => {
  const selected = await getRentalQueue(unitId, "rental_tour_requests", tourColumns, { view: "open", afterId: null, reference: canceledTour.public_reference });
  expect(selected).toMatchObject({ mode: "ready", rows: [canceledTour], total: 1 });
  const [request] = requests("GET", "rental_tour_requests");
  expect(request.get("status")).toBe("in.(requested,confirmed)");
  expect(request.has("cancelled_at")).toBe(false);
});
