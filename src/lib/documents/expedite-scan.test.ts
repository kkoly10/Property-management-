import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ after: vi.fn(), dispatch: vi.fn(), admin: vi.fn(() => ({ admin: true })) }));
vi.mock("next/server", async (original) => ({ ...await original<typeof import("next/server")>(), after: mocks.after }));
vi.mock("@/lib/runtime/jobs", () => ({ runDocumentScanDispatch: mocks.dispatch }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));

import { expediteDocumentScan, scanOnFinalizeEnabled } from "./expedite-scan";

beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("expediteDocumentScan", () => {
  it("schedules one queue claim after the response instead of running it inline", async () => {
    mocks.dispatch.mockResolvedValue({ ok: true, summary: { claimed: 1, failed: 0 } });
    expect(expediteDocumentScan()).toBe(true);
    expect(mocks.dispatch).not.toHaveBeenCalled();
    await mocks.after.mock.calls[0][0]();
    expect(mocks.dispatch).toHaveBeenCalledWith({ admin: true }, expect.objectContaining({ limit: 1, stallMinutes: 30 }));
    expect(mocks.dispatch.mock.calls[0][1].workerRunId).toMatch(/^finalize-[0-9a-f-]{36}$/);
  });

  it("never lets a scanner failure escape into the finished request", async () => {
    mocks.dispatch.mockRejectedValue(new Error("relay down"));
    expediteDocumentScan();
    await expect(mocks.after.mock.calls[0][0]()).resolves.toBeUndefined();
    mocks.dispatch.mockResolvedValue({ ok: false, status: 503, error: "No document scanner is configured." });
    expediteDocumentScan();
    await expect(mocks.after.mock.calls[1][0]()).resolves.toBeUndefined();
  });

  it("leaves the job to the cron drain outside a request scope or when switched off", () => {
    mocks.after.mockImplementationOnce(() => { throw new Error("after() outside a request scope"); });
    expect(expediteDocumentScan()).toBe(false);
    vi.stubEnv("CRECY_SCAN_ON_FINALIZE", "off");
    expect(scanOnFinalizeEnabled()).toBe(false);
    expect(expediteDocumentScan()).toBe(false);
    expect(mocks.after).toHaveBeenCalledTimes(1);
  });

  it("stays off in the deterministic test deployment unless explicitly switched on", () => {
    expect(scanOnFinalizeEnabled({ CRECY_DEPLOYMENT_ENV: "production" })).toBe(true);
    expect(scanOnFinalizeEnabled({})).toBe(true);
    expect(scanOnFinalizeEnabled({ CRECY_DEPLOYMENT_ENV: "test" })).toBe(false);
    expect(scanOnFinalizeEnabled({ CRECY_DEPLOYMENT_ENV: "test", CRECY_SCAN_ON_FINALIZE: "on" })).toBe(true);
  });
});
