/**
 * The HTTP status a scheduled run should report.
 *
 * A cron endpoint that always answers 200 is indistinguishable from one that is quietly failing every
 * single item, and an operator watching only the invocation log would see a healthy schedule while no
 * rent was charged and no mail was sent. So the status carries the outcome:
 *
 *   * nothing to do, or everything succeeded  → 200
 *   * some items failed                       → 207 (the run did real work; investigate the rest)
 *   * every item failed                       → 502 (the run accomplished nothing)
 *
 * Partial failure must NOT read as total failure: one misconfigured organization cannot be allowed to
 * make a schedule look dead while every other tenant is being served correctly.
 */
export function scheduledRunStatus(attempted: number, failed: number, degraded = 0): 200 | 207 | 502 {
  if (attempted > 0 && failed >= attempted) return 502;
  // Failures are only meaningful against something attempted; more failures than attempts is incoherent
  // input and is not reported as a failure.
  if (attempted > 0 && failed > 0) return 207;
  // `degraded` stands on its own, because it counts work the run did not even ATTEMPT: a property whose
  // time zone is unrecognized, a schedule the command would refuse. Skipping it is the right call — it
  // must not take down the rest of the run — but it is not a healthy outcome, and a 200 here is exactly
  // how "rent silently never generated for 40 units" hides in an invocation log that looks perfect.
  if (degraded > 0) return 207;
  return 200;
}

const minuteMs = 60_000;
export const RUNTIME_JOB_FRESHNESS_MINUTES = {
  "recurring-charges": 130,
  notifications: 25,
  "document-scans": 25,
  "operational-sweep": 26 * 60,
} as const;

export type RuntimeJob = keyof typeof RUNTIME_JOB_FRESHNESS_MINUTES;
export type RuntimeHeartbeat = { startedAt?: string; finishedAt: string; status: number; deploymentRevision?: string; deploymentId?: string };
export type RuntimeReadyQueue = { readyCount: number; oldestReadyAt: string | null };
export type ScheduledEmailQueue = RuntimeReadyQueue & { failedCount: number };
export type RuntimeHealthSnapshot = {
  heartbeats: Partial<Record<RuntimeJob, RuntimeHeartbeat>>;
  oldestDueNotificationAt: string | null;
  oldestDueScanAt: string | null;
  scheduledEmail?: ScheduledEmailQueue;
  restrictedEvidenceScans?: RuntimeReadyQueue;
};

export function runtimeJobStatus(job: RuntimeJob, heartbeat: RuntimeHeartbeat | undefined, nowMs: number) {
  if (!heartbeat) return "No recent record";
  const finishedMs = Date.parse(heartbeat.finishedAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(finishedMs) || finishedMs > nowMs + minuteMs) return "Status unavailable";
  if (nowMs - finishedMs > RUNTIME_JOB_FRESHNESS_MINUTES[job] * minuteMs) return "Overdue";
  if (heartbeat.status === 207) return "Needs attention";
  if (heartbeat.status < 200 || heartbeat.status >= 300) return "Failed";
  return "On schedule";
}

export const RUNTIME_QUEUE_DELAY_MINUTES = 25;

export function runtimeQueueIsDelayed(oldestDueAt: string | null, nowMs: number): boolean {
  return oldestDueAt !== null && nowMs - Date.parse(oldestDueAt) > RUNTIME_QUEUE_DELAY_MINUTES * minuteMs;
}
