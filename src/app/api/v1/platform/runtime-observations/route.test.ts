import { beforeEach, describe, expect, it, vi } from "vitest";

const { getBusinessOverview } = vi.hoisted(() => ({ getBusinessOverview: vi.fn() }));
vi.mock("@/lib/data/platform-business", () => ({ getBusinessOverview }));

import { GET } from "./route";

describe("runtime observations export", () => {
  beforeEach(() => { getBusinessOverview.mockReset(); });

  it.each([
    ["forbidden", 403], ["mfa_required", 403], ["setup", 503], ["error", 502],
  ])("does not export an observation in %s mode", async (mode, status) => {
    getBusinessOverview.mockResolvedValue({ mode });
    const response = await GET();
    expect(response.status).toBe(status);
    expect(response.headers.get("content-disposition")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("exports only the capture time and authenticated scheduler observations", async () => {
    const generatedAt = "2026-12-04T03:30:00Z";
    const heartbeats = { notifications: {
      startedAt: "2026-12-04T03:25:01Z", finishedAt: "2026-12-04T03:25:02Z", status: 200,
      deploymentRevision: "a".repeat(40), deploymentId: "dpl_CrecyFixtureHeartbeat01",
    } };
    getBusinessOverview.mockResolvedValue({ mode: "ready", overview: {
      generatedAt,
      customers: { total: 42 },
      operations: { runtime: {
        heartbeats, oldestDueScanAt: "2026-12-01T11:00:00Z",
        scheduledEmail: { readyCount: 1, oldestReadyAt: "2026-12-04T02:50:00Z", failedCount: 0 },
      }, openSupportSessions: 1 },
    } });
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toContain("crecy-runtime-observations.json");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ generatedAt, operations: { runtime: { heartbeats } } });
  });

  it("includes the restricted queue aggregate without exporting an evidence descriptor", async () => {
    const generatedAt = "2026-12-04T03:30:00Z";
    const restrictedEvidenceScans = { readyCount: 2, oldestReadyAt: "2026-12-04T02:50:00Z" };
    getBusinessOverview.mockResolvedValue({ mode: "ready", overview: {
      generatedAt,
      operations: { runtime: { heartbeats: {}, restrictedEvidenceScans: {
        ...restrictedEvidenceScans, objectKey: "private-fixture-object", recipient: "synthetic@example.invalid",
      } } },
    } });

    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ generatedAt, operations: { runtime: {
      heartbeats: {}, restrictedEvidenceScans,
    } } });
  });
});
