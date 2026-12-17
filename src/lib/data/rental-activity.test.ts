import { beforeEach, expect, it, vi } from "vitest";
import { getRentalUnitActivity } from "./rental-activity";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const unitId = "20000000-0000-4000-8000-000000000001";
const eventKey = "a".repeat(64);
const foreignKey = "b".repeat(64);
const scope = { p_organization_id: organizationId, p_unit_id: unitId };
const event = { eventKey, occurredAt: "2026-12-14T10:00:00.123456Z", kind: "tour", label: "Tour rescheduled",
  reference: "TOUR-38D398F569A0", targetId: null };
const empty = { unitId, events: [], nextAction: null, total: null, nextKey: null, invalidCursor: false, event: null };

beforeEach(() => rpc.mockReset());

it("passes only an opaque cursor and retains the independent total and exact timestamp", async () => {
  rpc.mockResolvedValue({ data: { ...empty, events: [event], total: 16 }, error: null });
  expect(await getRentalUnitActivity(organizationId, unitId, { activityAfter: foreignKey }))
    .toMatchObject({ mode: "ready", events: [event], total: 16, nextKey: null });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_rental_unit_activity_page", { ...scope, p_after: foreignKey, p_event: null });
});

it("only accepts the requested exact event and discards internal response fields", async () => {
  rpc.mockResolvedValueOnce({ data: { ...empty, event: { ...event, id: unitId, source: "outbox" } }, error: null })
    .mockResolvedValueOnce({ data: { ...empty, event: { ...event, eventKey: foreignKey } }, error: null })
    .mockResolvedValueOnce({ data: empty, error: null });
  expect(await getRentalUnitActivity(organizationId, unitId, { activityEvent: eventKey })).toEqual({ mode: "event", event });
  expect(rpc).toHaveBeenNthCalledWith(1, "get_rental_unit_activity_page", { ...scope, p_after: null, p_event: eventKey });
  expect(await getRentalUnitActivity(organizationId, unitId, { activityEvent: eventKey })).toEqual({ mode: "error" });
  expect(await getRentalUnitActivity(organizationId, unitId, { activityEvent: eventKey })).toEqual({ mode: "missingEvent" });
});

it("rejects repeated input without bypassing workspace authorization or showing another page", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { code: "P0002" } })
    .mockResolvedValueOnce({ data: { ...empty, invalidCursor: true }, error: null });
  const query = { activityAfter: [eventKey, eventKey] };
  expect(await getRentalUnitActivity(organizationId, unitId, query)).toEqual({ mode: "unavailable" });
  expect(rpc).toHaveBeenNthCalledWith(1, "get_rental_unit_activity_page", { ...scope, p_after: "", p_event: null });
  expect(await getRentalUnitActivity(organizationId, unitId, query)).toEqual({ mode: "invalidCursor" });
  expect(rpc).toHaveBeenCalledTimes(2);
});

it("uses the old RPC only for newest activity and strips legacy event IDs", async () => {
  const { eventKey: key, ...preview } = event;
  rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202" } })
    .mockResolvedValueOnce({ data: { unitId, nextAction: null, events: [{ ...preview, id: unitId }] }, error: null })
    .mockResolvedValueOnce({ data: null, error: { code: "PGRST202" } });
  expect(await getRentalUnitActivity(organizationId, unitId)).toEqual({ mode: "ready", unitId, nextAction: null,
    events: [{ ...preview, eventKey: null }], total: null, nextKey: null });
  expect(rpc).toHaveBeenNthCalledWith(2, "get_rental_unit_activity", scope);
  expect(await getRentalUnitActivity(organizationId, unitId, { activityEvent: key })).toEqual({ mode: "historyUnavailable" });
  expect(rpc).toHaveBeenCalledTimes(3);
});
