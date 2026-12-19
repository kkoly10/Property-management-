import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NOTIFICATION_RELAY_TIMEOUT_MS, NOTIFICATION_WORKER_BATCH_SIZE } from "@/lib/runtime/budget";
import type { ClaimedNotificationJob } from "@/lib/validation/notification-worker";
import { GET } from "./route";

const rpc = vi.hoisted(() => vi.fn<(name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: null }>>());
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: (...args: Parameters<typeof rpc>) => {
  const result = rpc(...args);
  return args[0] === "record_runtime_deployment_heartbeat" ? { abortSignal: () => result } : result;
} }) }));

const relayUrl = "https://mail-relay.example.invalid/send";
const relaySecret = "synthetic-notification-relay-secret";
const cronSecret = "synthetic-notification-cron-secret";
const revision = "a".repeat(40);
const deployment = "dpl_TestNotificationRecovery";

const runCron = () => GET(new Request("https://operator.example.invalid/api/internal/cron/notifications", {
  headers: { authorization: `Bearer ${cronSecret}` },
}));

type FixtureJob = {
  payload: ClaimedNotificationJob;
  readyAt: number;
  claimId: string | null;
  acceptedId: string | null;
  attemptsAtRelay: number;
};

function notification(index: number): FixtureJob {
  return {
    payload: {
      notificationJobId: `1111111${index}-1111-4111-8111-111111111111`,
      organizationId: `2222222${index}-2222-4222-8222-222222222222`,
      templateCode: "announcement_published", category: null, locale: "en-US", channel: "email",
      recipientUserId: null, recipientAddress: `resident-${index}@example.invalid`,
      payload: { title: `Synthetic announcement ${index}` }, attempt: 0, maxAttempts: 5,
    },
    readyAt: Date.now(), claimId: null, acceptedId: null, attemptsAtRelay: 0,
  };
}

beforeEach(() => {
  rpc.mockReset();
  vi.stubEnv("CRON_SECRET", cronSecret);
  vi.stubEnv("CRECY_INTERNAL_WORKER_SECRET", "");
  vi.stubEnv("CRECY_NOTIFICATION_RELAY_URL", relayUrl);
  vi.stubEnv("CRECY_NOTIFICATION_RELAY_SECRET", relaySecret);
  vi.stubEnv("VERCEL_GIT_COMMIT_SHA", revision);
  vi.stubEnv("VERCEL_DEPLOYMENT_ID", deployment);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it("reports a stalled receipt body as a timeout and keeps the job key through recovery", async () => {
  vi.useFakeTimers();
  const [healthy, stalled, malformed] = [1, 2, 3].map(notification);
  const jobs = [healthy, stalled, malformed];
  const jobById = new Map(jobs.map((job) => [job.payload.notificationJobId, job]));
  rpc.mockImplementation(async (name, args) => {
    if (["queue_expired_rental_agreement_notifications", "queue_overdue_rent_reminders", "queue_deposit_deadline_reminders", "escalate_maintenance_pages", "requeue_stalled_notification_jobs", "record_runtime_deployment_heartbeat"].includes(name)) {
      return { data: null, error: null };
    }
    if (name === "claim_notification_jobs_v2") {
      expect(args).toMatchObject({ p_channel: "email", p_limit: NOTIFICATION_WORKER_BATCH_SIZE });
      const due = jobs.filter((job) => !job.claimId && !job.acceptedId && job.readyAt <= Date.now());
      for (const job of due) {
        job.claimId = String(args.p_worker_run_id);
        job.payload.attempt += 1;
      }
      return { data: { jobs: due.map((job) => job.payload) }, error: null };
    }
    const job = jobById.get(String(args.p_notification_job_id));
    if (!job?.claimId || args.p_worker_run_id !== job.claimId) throw new Error("Unexpected notification settlement.");
    if (name === "fail_notification_attempt") {
      expect(args.p_retryable).toBe(true);
      job.readyAt = Date.now() + 60_000;
    } else if (name === "complete_notification_attempt") {
      expect(args.p_provider_code).toBe("relay");
      job.acceptedId = String(args.p_provider_message_id);
    } else {
      throw new Error(`Unexpected notification RPC: ${name}`);
    }
    job.claimId = null;
    return { data: null, error: null };
  });

  const relay = vi.fn(async (url: string, request: RequestInit) => {
    expect(url).toBe(relayUrl);
    expect(request.method).toBe("POST");
    const headers = new Headers(request.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${relaySecret}`);
    const key = headers.get("idempotency-key");
    const job = key ? jobById.get(key) : undefined;
    if (!job) throw new Error("Unexpected synthetic relay destination.");
    expect(JSON.parse(String(request.body))).toMatchObject({ notificationJobId: key, to: job.payload.recipientAddress });
    job.attemptsAtRelay += 1;
    if (job === stalled && job.attemptsAtRelay === 1) {
      const signal = request.signal;
      if (!signal) throw new Error("Missing timeout signal.");
      const body = new ReadableStream({ start(stream) {
        signal.addEventListener("abort", () => stream.error(signal.reason), { once: true });
      } });
      return new Response(body, { status: 200 });
    }
    if (job === malformed && job.attemptsAtRelay === 1) return new Response("invalid JSON", { status: 200 });
    return Response.json({ messageId: `synthetic:${key}` });
  });
  vi.stubGlobal("fetch", relay);

  const firstRun = runCron();
  await vi.advanceTimersByTimeAsync(0);
  expect(relay).toHaveBeenCalledTimes(3);
  expect(healthy.acceptedId).toBe(`synthetic:${healthy.payload.notificationJobId}`);
  expect(stalled.acceptedId).toBeNull();
  await vi.advanceTimersByTimeAsync(NOTIFICATION_RELAY_TIMEOUT_MS);
  const first = await firstRun;
  expect(first.status).toBe(207);
  const firstSummary = await first.json();
  expect(firstSummary).toMatchObject({ claimed: 3, sent: 1, failed: 2, unsettled: 0 });
  for (const [job, errorCode] of [[stalled, "RELAY_TIMEOUT"], [malformed, "RELAY_RECEIPT_MISSING"]] as const) {
    expect(job.acceptedId).toBeNull();
    expect(rpc).toHaveBeenCalledWith("fail_notification_attempt", {
      p_notification_job_id: job.payload.notificationJobId, p_worker_run_id: firstSummary.claimRunId,
      p_error_code: errorCode, p_retryable: true,
    });
  }

  vi.setSystemTime(stalled.readyAt);
  const next = await runCron();
  expect(next.status).toBe(200);
  const nextSummary = await next.json();
  expect(nextSummary).toMatchObject({ claimed: 2, sent: 2, failed: 0, unsettled: 0 });
  expect(nextSummary.claimRunId).not.toBe(firstSummary.claimRunId);
  for (const job of [stalled, malformed]) {
    expect(job.attemptsAtRelay).toBe(2);
    const id = job.payload.notificationJobId;
    const key = `synthetic:${id}`;
    expect(job.acceptedId).toBe(key);
    const completed = rpc.mock.calls.filter(([name, args]) => name === "complete_notification_attempt" && args.p_notification_job_id === id);
    expect(completed).toEqual([["complete_notification_attempt", {
      p_notification_job_id: id, p_worker_run_id: nextSummary.claimRunId,
      p_provider_code: "relay", p_provider_message_id: key,
    }]]);
  }
  expect(healthy.attemptsAtRelay).toBe(1);
  const heartbeats = rpc.mock.calls.filter(([name]) => name === "record_runtime_deployment_heartbeat").map(([, args]) => args);
  expect(heartbeats).toEqual([207, 200].map((status) => ({ p_job: "notifications", p_started_at: expect.any(String),
    p_status: status, p_deployment_revision: revision, p_deployment_id: deployment })));
  expect(Date.parse(String(heartbeats[0].p_started_at))).toBeLessThan(Date.parse(String(heartbeats[1].p_started_at)));
});

it("keeps an unconfigured relay at 503 without claiming notification work", async () => {
  vi.stubEnv("CRECY_NOTIFICATION_RELAY_URL", "");
  const relay = vi.fn();
  vi.stubGlobal("fetch", relay);
  rpc.mockResolvedValue({ data: null, error: null });
  const response = await runCron();
  expect(response.status).toBe(503);
  expect(relay).not.toHaveBeenCalled();
  expect(rpc.mock.calls.map(([name]) => name)).toEqual(["queue_expired_rental_agreement_notifications", "queue_overdue_rent_reminders", "queue_deposit_deadline_reminders", "escalate_maintenance_pages", "record_runtime_deployment_heartbeat"]);
  expect(rpc).toHaveBeenCalledWith("record_runtime_deployment_heartbeat", expect.objectContaining({ p_job: "notifications", p_status: 503 }));
});
