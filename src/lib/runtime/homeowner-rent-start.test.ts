import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { GET, maxDuration } from "@/app/api/internal/cron/recurring-charges/route";
import {
  LATE_FEE_RPC_TIMEOUT_MS, RECURRING_CHARGE_MAX_DURATION_SECONDS, RECURRING_CHARGE_WORK_BUDGET_MS, SCHEDULED_HEARTBEAT_RPC_TIMEOUT_MS,
} from "./budget";
import { runRecurringChargeGeneration } from "./jobs";

type Args = Record<string, unknown>;
const date = "2026-09-26";
const start = "start_due_homeowner_tenancies";
const list = "list_due_workspace_charge_batches";
const generate = "generate_workspace_recurring_charges";
const lateFees = "assess_due_late_fees";
const ok = (data: unknown) => ({ data, error: null, status: 200 });
const failure = (code: string, status = 400) => ({ data: null, error: { code, message: "private server diagnostics" }, status });
const batch = (organizationId = randomUUID(), timeZone = "America/New_York", scheduleCount = 1) => ({
  organizationId, timeZone, localDate: date, workerRunId: `scoped-${randomUUID()}`, scheduleCount,
  schedules: Array.from({ length: scheduleCount }, () => ({ scheduleId: randomUUID(), nextRunOn: "2026-08-26" })),
});
type Batch = ReturnType<typeof batch>;

const respond = vi.fn<(name: string, args: Args, signal: AbortSignal) => unknown>();
const client = { rpc: (name: string, args: Args) => ({ abortSignal: (signal: AbortSignal) => respond(name, args, signal) }) } as unknown as SupabaseClient;
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => client }));
vi.mock("@/lib/runtime/worker-auth", () => ({ hasValidCronCredential: (request: Request) => request.headers.has("authorization") }));
vi.mock("@/lib/runtime/heartbeat", () => ({
  recordScheduledRun: (_client: SupabaseClient, _job: string, run: (target: SupabaseClient) => Promise<Response>) => run(client),
}));

const request = () => new Request("https://operator.example.invalid/api/internal/cron/recurring-charges", {
  headers: { authorization: "test scheduler authorization" },
});

function receipt({ workerRunId, localDate }: Batch, generatedCount = 1, replayed = false, deferredClosureSchedules = 0) {
  return ok({ workerRunId, runDate: localDate, generatedCount, replayed, deferredClosureSchedules,
    chargeIds: Array.from({ length: generatedCount }, () => randomUUID()) });
}

function mockPlan(batches: Batch[], dispatch: (args: Args) => unknown, scheduleLimitReached = false) {
  respond.mockImplementation((name, args) => {
    if (name === start) return ok({ started: 1, limitReached: false });
    if (name === list) return ok({ evaluatedAt: args.p_at, batches, scheduleLimitReached, invalidTimeZones: [], blockedSchedules: [] });
    if (name === generate) return dispatch(args);
    if (name === lateFees) return ok({ postedCount: 0, skippedCount: 0, feeChargeIds: [] });
    throw new Error(`Unexpected RPC ${name}`);
  });
}

afterEach(() => {
  respond.mockReset();
  vi.restoreAllMocks();
});

describe("workspace recurring rent scheduler", () => {
  it("starts eligible tenancies first and dispatches the exact recorded scope and periods at the same instant", async () => {
    const due = batch();
    mockPlan([due], () => receipt(due));
    const result = await runRecurringChargeGeneration(client, { limit: 500 });
    expect(respond.mock.calls.map(([name]) => name)).toEqual([start, list, generate]);
    const instant = respond.mock.calls[0][1].p_at;
    expect(respond.mock.calls[1][1]).toEqual({ p_at: instant, p_limit: 500 });
    expect(respond.mock.calls[2][1]).toEqual({ p_at: instant, p_organization_id: due.organizationId, p_time_zone: due.timeZone,
      p_local_date: due.localDate, p_schedules: due.schedules, p_worker_run_id: due.workerRunId });
    expect(respond.mock.calls.every(([, , signal]) => signal instanceof AbortSignal && !signal.aborted)).toBe(true);
    expect(result).toMatchObject({ ok: true, summary: { startedHomeownerTenancies: 1, zonesDue: 1, attemptedBatches: 1, generatedCharges: 1 } });
  });

  it("will neither select after unconfirmed starts nor fall back to the legacy global worker", async () => {
    respond.mockRejectedValueOnce(new Error("interrupted"));
    expect(await runRecurringChargeGeneration(client, { limit: 500 })).toMatchObject({ ok: false, status: 502 });
    expect(respond.mock.calls.map(([name]) => name)).toEqual([start]);
    respond.mockClear();
    respond.mockReturnValueOnce(ok({ started: 0 })).mockReturnValueOnce(failure("PGRST202", 404));
    expect(await runRecurringChargeGeneration(client, { limit: 500 })).toMatchObject({ ok: false, status: 502 });
    expect(respond.mock.calls.map(([name]) => name)).toEqual([start, list]);
    respond.mockClear();
    respond.mockReturnValueOnce(ok({ started: 0 })).mockReturnValueOnce({ data: null, error: { error: "Bad gateway" }, status: 502 });
    expect(await runRecurringChargeGeneration(client, { limit: 500 })).toMatchObject({ ok: false, status: 502 });
    expect(respond.mock.calls.map(([name]) => name)).toEqual([start, list]);
  });

  it("runs four distinct workspaces and lets a quiet workspace complete while a different workspace is held", async () => {
    const busy = batch();
    const laterBusy = batch(busy.organizationId, "America/Chicago");
    const quiet = batch();
    const other = [batch(), batch(), batch()];
    const initial = [busy, quiet, ...other];
    const channels = new Map(initial.map((item) => [item.workerRunId, Promise.withResolvers<ReturnType<typeof receipt>>() ]));
    const sent: string[] = [];
    mockPlan([busy, laterBusy, quiet, ...other], ({ p_worker_run_id }) => {
      const key = String(p_worker_run_id);
      sent.push(key);
      return channels.get(key)?.promise ?? receipt(laterBusy);
    });
    const run = runRecurringChargeGeneration(client, { limit: 500 });
    await vi.waitFor(() => expect(sent).toEqual(initial.slice(0, 4).map(({ workerRunId }) => workerRunId)));
    channels.get(quiet.workerRunId)!.resolve(receipt(quiet));
    await vi.waitFor(() => expect(sent).toContain(other[2].workerRunId));
    expect(sent).not.toContain(laterBusy.workerRunId);
    for (const item of [busy, ...other]) channels.get(item.workerRunId)!.resolve(receipt(item));
    expect(await run).toMatchObject({ ok: true, summary: { zonesDue: 2, attemptedBatches: 6, generatedCharges: 6 } });
    expect(sent.at(-1)).toBe(laterBusy.workerRunId);
  });

  it("reports narrow lock and stale deferrals, closure, and a replay without adding its old counts", async () => {
    const [locked, strictLock, stale, closed, replay] = [batch(), batch(), batch(), batch(), batch()];
    const results = new Map<string, unknown>([
      [locked.workerRunId, ok({ deferredReason: "locked", deferredSchedules: 1 })],
      [strictLock.workerRunId, failure("55P03", 500)],
      [stale.workerRunId, ok({ deferredReason: "stale", deferredSchedules: 1 })],
      [closed.workerRunId, receipt(closed, 0, false, 1)],
      [replay.workerRunId, receipt(replay, 1, true)],
    ]);
    mockPlan([locked, strictLock, stale, closed, replay], ({ p_worker_run_id }) => results.get(String(p_worker_run_id)), true);
    const response = await GET(request());
    expect(response.status).toBe(207);
    expect(await response.json()).toMatchObject({ attemptedBatches: 5, zonesDue: 1, generatedCharges: 0, replayedBatches: 1,
      deferredLockedSchedules: 2, deferredStaleSchedules: 1, deferredClosureSchedules: 1, scheduleLimitReached: true,
      failedBatches: [], unconfirmedBatches: [] });
  });

  it.each([["", 0], ["EPIPE", 502], ["ABORT", 502], ["08007", 500], ["40003", 500]] as const)(
    "withholds the workspace's next batch after an unconfirmed response (%s)", async (code, status) => {
    const lost = batch();
    const withheld = batch(lost.organizationId, "America/Chicago", 2);
    const wrong = batch();
    const healthy = batch();
    mockPlan([lost, withheld, wrong, healthy], ({ p_worker_run_id }) => {
      if (p_worker_run_id === lost.workerRunId) return failure(code, status);
      if (p_worker_run_id === wrong.workerRunId) return receipt(healthy);
      return receipt(healthy);
    });
    const response = await GET(request());
    expect(response.status).toBe(207);
    const result = await response.json();
    expect(result).toMatchObject({ attemptedBatches: 3, generatedCharges: 1, deferredUnconfirmedBatches: 1,
      deferredUnconfirmedSchedules: 2, failedBatches: [], deferredBudgetBatches: 0 });
    expect(result.unconfirmedBatches).toEqual([lost, wrong].map(({ organizationId, timeZone, workerRunId }) => ({
      organizationId, timeZone, workerRunId, code: "GENERATION_UNCONFIRMED",
    })));
    expect(respond.mock.calls.some(([, args]) => args.p_worker_run_id === withheld.workerRunId)).toBe(false);
    expect(result).not.toHaveProperty("error");
    expect(JSON.stringify(result)).not.toContain("private server diagnostics");
  });

  it("uses attempted workspace batches for partial versus complete failures in one time zone", async () => {
    const [a, b] = [batch(), batch()];
    mockPlan([a, b], ({ p_worker_run_id }) => p_worker_run_id === a.workerRunId ? failure("23514") : receipt(b));
    const partial = await GET(request());
    expect(partial.status).toBe(207);
    expect(await partial.json()).toMatchObject({ zonesDue: 1, attemptedBatches: 2, generatedCharges: 1,
      failedBatches: [{ workerRunId: a.workerRunId, code: "23514" }] });
    mockPlan([a, b], () => failure("23514"));
    expect((await GET(request())).status).toBe(502);
  });

  it("stops admitting RPCs at the work deadline and reports each unattempted batch and schedule", async () => {
    let elapsed = 0;
    vi.spyOn(performance, "now").mockImplementation(() => elapsed);
    const [first, later] = [batch(), batch(undefined, "America/New_York", 2)];
    mockPlan([first, later], () => {
      elapsed = RECURRING_CHARGE_WORK_BUDGET_MS;
      return receipt(first);
    });
    const response = await GET(request());
    expect(response.status).toBe(207);
    expect(await response.json()).toMatchObject({ attemptedBatches: 1, generatedCharges: 1,
      deferredBudgetBatches: 1, deferredBudgetSchedules: 2, unconfirmedBatches: [] });
    expect(respond.mock.calls.map(([name]) => name)).toEqual([start, list, generate, lateFees]);
    expect(maxDuration).toBe(RECURRING_CHARGE_MAX_DURATION_SECONDS);
    expect(RECURRING_CHARGE_WORK_BUDGET_MS + LATE_FEE_RPC_TIMEOUT_MS + SCHEDULED_HEARTBEAT_RPC_TIMEOUT_MS).toBeLessThan(maxDuration * 1000);
  });
});

describe("late fees after rent generation", () => {
  const due = batch();
  const plan = (lateFeeResult: unknown) => respond.mockImplementation((name, args) => {
    if (name === start) return ok({ started: 0, limitReached: false });
    if (name === list) return ok({ evaluatedAt: args.p_at, batches: [due], scheduleLimitReached: false, invalidTimeZones: [], blockedSchedules: [] });
    if (name === generate) return receipt(due);
    if (name === lateFees) return lateFeeResult;
    throw new Error(`Unexpected RPC ${name}`);
  });

  it("assesses late fees once per run and reports how many it posted", async () => {
    plan(ok({ postedCount: 2, skippedCount: 0, feeChargeIds: [randomUUID(), randomUUID()], failedChargeIds: [] }));
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ generatedCharges: 1, lateFeesPosted: 2, lateFeesFailed: 0 });
    expect(respond.mock.calls.filter(([name]) => name === lateFees).map(([, args]) => args)).toEqual([{ p_at: null, p_limit: 200 }]);
  });

  it("keeps rent generation when the late fee migration is missing", async () => {
    plan(failure("PGRST202", 404));
    const missing = await GET(request());
    expect(missing.status).toBe(200);
    expect(await missing.json()).toMatchObject({ generatedCharges: 1, lateFeesPosted: 0 });
  });

  it("reports a charge it could not book as a partial run", async () => {
    plan(ok({ postedCount: 1, skippedCount: 0, feeChargeIds: [randomUUID()], failedChargeIds: [randomUUID()] }));
    const partial = await GET(request());
    expect(partial.status).toBe(207);
    expect(await partial.json()).toMatchObject({ lateFeesPosted: 1, lateFeesFailed: 1 });
  });

  it("reports a late fee job that fails outright", async () => {
    plan(failure("XX000", 500));
    const failed = await GET(request());
    expect(failed.status).toBe(502);
    const body = await failed.json();
    expect(body).toMatchObject({ generatedCharges: 1, error: "Late fees could not be assessed." });
    expect(JSON.stringify(body)).not.toContain("private server diagnostics");
  });
});
