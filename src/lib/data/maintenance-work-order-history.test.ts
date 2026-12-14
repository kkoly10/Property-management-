import { createClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";
import { getMaintenanceWorkOrderHistory } from "./maintenance-work-order-history";

const mocks = vi.hoisted(() => ({ contextRead: vi.fn(), getClient: vi.fn(), fetch: vi.fn() }));
vi.mock("@/lib/data/maintenance", () => ({ getOperatorWorkOrderDetail: mocks.contextRead }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.getClient }));

const id = (number: number) => `40000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const org = id(1);
const request = id(2);
const property = id(3);
const tiedAt = "2026-12-11T09:30:44.123456+00:00";
const order = (number: number, status: "canceled" | "closed" | "draft" = "canceled") => ({
  id: id(number), public_reference: `WO-${String(number).padStart(12, "0")}`,
  status, created_at: tiedAt, scope: "Repair the original fixture",
  canceled_reason: status === "canceled" ? "The original vendor declined the repair." : null,
  scheduled_start: null, scheduled_end: null, completion_summary: null, completed_at: null,
});
const all = Array.from({ length: 32 }, (_, index) => order(132 - index, index === 2 ? "closed" : "canceled"));
const anchor = all[24];
const old = all[31];
const live = order(200, "draft");
const differentRequest = order(201);
const differentProperty = order(202);
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });

function workOrderRequests() {
  return mocks.fetch.mock.calls.flatMap(([input, options]) => {
    const url = new URL(String(input));
    return url.pathname === "/rest/v1/work_orders" ? [{ params: url.searchParams, method: options.method }] : [];
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.contextRead.mockResolvedValue({ mode: "ready", item: {
    organizationId: org, maintenanceRequestId: request, title: "Leaking boiler", propertyTimeZone: "America/Chicago",
  } });
  mocks.getClient.mockReturnValue(createClient("http://127.0.0.1:9", "synthetic-test-key", {
    global: { fetch: mocks.fetch },
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  }));
  mocks.fetch.mockImplementation(async (input: string | URL, init: RequestInit) => {
    const url = new URL(String(input));
    const params = url.searchParams;
    expect(params.get("organization_id")).toBe(`eq.${org}`);
    if (url.pathname === "/rest/v1/maintenance_requests") {
      expect(params.get("id")).toBe(`eq.${request}`);
      expect(params.get("select")).toBe("property_id");
      return json([{ property_id: property }]);
    }
    expect(url.pathname).toBe("/rest/v1/work_orders");
    expect(params.get("maintenance_request_id")).toBe(`eq.${request}`);
    expect(params.get("property_id")).toBe(`eq.${property}`);
    expect(params.get("status")).toBe("in.(canceled,closed)");
    if (init.method === "HEAD") {
      expect(new Headers(init.headers).get("prefer")).toContain("count=exact");
      return new Response(null, { headers: { "content-range": `*/${all.length}` } });
    }
    const filterId = params.get("id")?.slice(3);
    if (filterId) {
      const match = all.find((item) => item.id === filterId);
      return json(match ? [match] : []);
    }
    expect(params.get("order")).toBe("created_at.desc,id.desc");
    expect(params.get("limit")).toBe("26");
    return json(params.has("or") ? all.slice(25) : all.slice(0, 26));
  });
});

it("uses the exact request scope and preserves timestamp precision across two pages and the total", async () => {
  const first = await getMaintenanceWorkOrderHistory(org, request, { kind: "list" });
  const next = await getMaintenanceWorkOrderHistory(org, request, { kind: "list", after: `work-orders.${anchor.id}` });
  expect(first).toMatchObject({ mode: "list", title: "Leaking boiler", items: all.slice(0, 25).map(({ id }) => expect.objectContaining({ id })),
    total: 32, nextId: anchor.id, after: null });
  expect(next).toMatchObject({ mode: "list", items: all.slice(25).map(({ id }) => expect.objectContaining({ id })),
    total: 32, nextId: null, after: anchor.id });
  const requests = workOrderRequests();
  expect(requests.find(({ params }) => params.has("or"))?.params.get("or"))
    .toBe(`(created_at.lt.${tiedAt},and(created_at.eq.${tiedAt},id.lt.${anchor.id}))`);
  expect(requests.filter(({ method }) => method === "HEAD")).toHaveLength(2);
  expect(requests.filter(({ method }) => method === "HEAD").every(({ params }) => !params.has("or"))).toBe(true);
});

it("opens the exact canceled order independently of the first page and without fetching live orders", async () => {
  expect(await getMaintenanceWorkOrderHistory(org, request, { kind: "detail", workOrderId: old.id }))
    .toMatchObject({ mode: "detail", order: old });
  const [exact] = workOrderRequests();
  expect(exact.params.get("id")).toBe(`eq.${old.id}`);
  expect(exact.params.get("select")).toContain("canceled_reason");
  expect(exact.params.has("limit")).toBe(false);
  expect(workOrderRequests()).toHaveLength(1);
});

it.each([live, differentRequest, differentProperty])("rejects unavailable record $id as a cursor or exact detail", async (record) => {
  expect(await getMaintenanceWorkOrderHistory(org, request, { kind: "list", after: `work-orders.${record.id}` }))
    .toMatchObject({ mode: "invalidCursor" });
  expect(await getMaintenanceWorkOrderHistory(org, request, { kind: "detail", workOrderId: record.id }))
    .toEqual({ mode: "missing" });
  expect(workOrderRequests().every(({ params, method }) => params.has("id") && method === "GET")).toBe(true);
});

it("rejects a different cursor kind without querying order rows or totals", async () => {
  expect(await getMaintenanceWorkOrderHistory(org, request, { kind: "list", after: `approvals.${old.id}` }))
    .toMatchObject({ mode: "invalidCursor" });
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it("returns no history, totals, or exact lookups when the operator no longer has the request", async () => {
  mocks.contextRead.mockResolvedValueOnce({ mode: "ready", item: undefined });
  expect(await getMaintenanceWorkOrderHistory(org, request, { kind: "detail", workOrderId: old.id })).toEqual({ mode: "missing" });
  expect(mocks.getClient).not.toHaveBeenCalled();
});
