import { beforeEach, expect, it, vi } from "vitest";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({ url: "https://db.example.invalid" }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

import { getResidentMaintenanceDetail } from "./maintenance";

const requestId = "10000000-0000-4000-8000-000000000001";
const item = {
  maintenanceRequestId: requestId, publicReference: "FIXTURE-1", propertyName: "Maple Court", unitCode: "101",
  propertyTimeZone: "America/New_York", category: "plumbing", title: "Test repair", description: "Test case",
  priorityRequested: null, residentVisibleStatus: "scheduled", accessPermission: null, preferredTimes: [],
  createdAt: "2026-12-10T17:00:00Z", closedAt: null, evidenceCount: 0,
};
const scheduledVisit = { start: "2026-12-11T16:00:00Z", end: "2026-12-11T17:00:00Z" };
const latestVisitUpdate = {
  action: "reschedule", recordedAt: "2026-12-10T18:00:00Z", scheduledStart: scheduledVisit.start, scheduledEnd: scheduledVisit.end,
};
const request = { p_request_id: requestId };

beforeEach(() => { vi.resetAllMocks(); });

it("reads the authorized initial schedule without fetching a second snapshot", async () => {
  rpc.mockResolvedValue({ data: { items: [item], scheduledVisit, latestVisitUpdate: null }, error: null });

  expect(await getResidentMaintenanceDetail(requestId)).toEqual({ mode: "ready", item, scheduledVisit, latestVisitUpdate: undefined });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_resident_maintenance_detail", request);
});

it("carries the note staff wrote for the resident, and drops a malformed one", async () => {
  const completionNote = { note: "We replaced the leaking valve.", updatedAt: "2026-12-18T15:00:00+00:00" };
  rpc.mockResolvedValueOnce({ data: { items: [item], scheduledVisit: null, latestVisitUpdate: null, completionNote }, error: null })
    .mockResolvedValueOnce({ data: { items: [item], scheduledVisit: null, latestVisitUpdate: null, completionNote: { note: "" } }, error: null });

  expect((await getResidentMaintenanceDetail(requestId)).completionNote).toEqual(completionNote);
  expect((await getResidentMaintenanceDetail(requestId)).completionNote).toBeUndefined();
});

it("keeps the existing authorized event when the older projection omits visit data", async () => {
  rpc.mockResolvedValueOnce({ data: { items: [item] }, error: null })
    .mockResolvedValueOnce({ data: latestVisitUpdate, error: null });

  expect(await getResidentMaintenanceDetail(requestId)).toEqual({ mode: "ready", item, scheduledVisit: undefined, latestVisitUpdate });
  expect(rpc.mock.calls).toEqual([
    ["get_resident_maintenance_detail", request], ["get_resident_work_order_visit_update", request],
  ]);
});

it("requires an authorized maintenance item before returning either window", async () => {
  rpc.mockResolvedValue({ data: { items: [], scheduledVisit, latestVisitUpdate }, error: null });

  expect(await getResidentMaintenanceDetail(requestId)).toEqual({ mode: "ready" });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_resident_maintenance_detail", request);
});
