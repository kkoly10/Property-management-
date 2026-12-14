import { beforeEach, expect, it, vi } from "vitest";
import { getBusinessOverview } from "./platform-business";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));

const oldestDueNotificationAt = "2026-12-11T00:00:00Z";
const oldestReadyAt = "2026-12-11T06:00:00Z";

async function load(scheduledEmail?: object) {
  mocks.rpc.mockResolvedValueOnce({ error: null, data: { operations: {
    notificationJobsByStatus: { dead_letter: 4, queued: 5 },
    runtime: { heartbeats: {}, oldestDueNotificationAt, scheduledEmail },
  } } });
  const result = await getBusinessOverview();
  if (result.mode !== "ready") throw new Error("The platform overview did not load.");
  return result.overview.operations;
}

beforeEach(() => vi.resetAllMocks());

it.each([
  ["42501", "permission denied for function platform_business_overview_with_runtime", "forbidden"],
  ["42501", "MFA_STEP_UP_REQUIRED", "mfa_required"],
  ["XX000", "Internal database error", "error"],
])("maps overview RPC error %s (%s) to %s", async (code, message, mode) => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code, message } });

  await expect(getBusinessOverview()).resolves.toMatchObject({ mode });
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("platform_business_overview_with_runtime");
});

it("keeps the exact scheduled email measurement distinct from existing all-channel aggregates", async () => {
  const email = { readyCount: 2, oldestReadyAt, failedCount: 1 };
  const operations = await load(email);
  expect(operations.runtime?.scheduledEmail).toEqual(email);
  expect(operations.runtime?.oldestDueNotificationAt).toBe(oldestDueNotificationAt);
  expect(operations.notificationJobsByStatus).toEqual({ dead_letter: 4, queued: 5 });
});

it.each([
  undefined,
  { readyCount: 0, oldestReadyAt, failedCount: 0 },
  { readyCount: 1, oldestReadyAt, failedCount: -1 },
  { readyCount: 1, oldestReadyAt: "malformed timestamp", failedCount: 2 },
])("keeps missing or invalid scheduled email observations unavailable", async (malformed) => {
  expect((await load(malformed)).runtime?.scheduledEmail).toBeUndefined();
});
