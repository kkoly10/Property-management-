/**
 * Execution budgets for the scheduled workers.
 *
 * The scan cron shipped with an implicit duration: it claimed 10 jobs, processed them sequentially,
 * and allowed each relay request up to 60 seconds. Ten stalled requests is ten minutes of wall clock,
 * which no serverless function budget tolerates — and a function killed mid-run leaves every claimed
 * job sitting in `scanning` until the stall sweep runs, so one timeout strands the whole batch for the
 * length of the stall window.
 *
 * The budget is therefore declared here, asserted by a test, and exported to the route as an explicit
 * `maxDuration`. Nothing about it is inferred from a platform default.
 *
 * A note on where the numbers come from: the Vercel project (`property-management`, Pro team, Node
 * 24.x) carries no function configuration of its own, and the documentation tool available in this
 * environment does not expose a per-plan limits table. Rather than assume a default that might not
 * hold, the route pins `maxDuration` explicitly at a value comfortably inside the smallest limit any
 * current Vercel plan offers, and the batch is sized to finish well inside THAT. If the plan later
 * permits more, raising these two numbers together is the only change needed.
 */

/** The function duration we pin, in seconds. Exported to the route as `maxDuration`. */
export const SCAN_WORKER_MAX_DURATION_SECONDS = 60;

/**
 * How long a single relay request may take. Was 60s — the entire function budget for ONE job.
 *
 * Twelve seconds is generous for a scanner that has already received the bytes; a relay slower than
 * that is having an incident, and the right response to an incident is to fail the attempt and let the
 * backoff carry it, not to hold the whole batch hostage.
 */
export const SCAN_RELAY_TIMEOUT_MS = 12_000;
export const SCAN_STORAGE_DOWNLOAD_TIMEOUT_MS = 8_000;

/** Jobs claimed per run. Sized so the worst case fits the budget with room to spare. */
export const SCAN_WORKER_BATCH_SIZE = 3;

/**
 * How many scans may be in flight at once.
 *
 * Bounded rather than unbounded: the relay is someone else's service and a cron that fans out
 * arbitrarily wide is a cron that causes the outage it was meant to survive.
 */
export const SCAN_WORKER_CONCURRENCY = 3;

/** Each general scan queue RPC has a deadline, including settlement after a definite verdict refusal. */
export const DOCUMENT_SCAN_RPC_TIMEOUT_MS = 2_500;

/** Telemetry shares the time reserved after a scheduled job finishes. */
export const SCHEDULED_HEARTBEAT_RPC_TIMEOUT_MS = 4_000;

/** The stall sweep, claim, verdict, possible failure settlement, and the scheduled heartbeat. */
export const SCAN_WORKER_OVERHEAD_SECONDS = (4 * DOCUMENT_SCAN_RPC_TIMEOUT_MS + SCHEDULED_HEARTBEAT_RPC_TIMEOUT_MS) / 1000;

export const SCAN_SANDBOX_WORKER_BATCH_SIZE = 1;
export const SCAN_SANDBOX_ATTEMPT_TIMEOUT_MS = 40_000;
export const SCAN_SANDBOX_CLEANUP_TIMEOUT_MS = 3_000;
export const SCAN_SANDBOX_SESSION_TIMEOUT_MS = 45_000;
export const RENTAL_EVIDENCE_SCAN_CONCURRENCY = 3;
export const RENTAL_EVIDENCE_SCAN_BUDGET_MS = 52_000;
export const RENTAL_EVIDENCE_SCAN_RPC_TIMEOUT_MS = 4_000;

/**
 * The worst case: every job in the batch stalls until its timeout, in `concurrency`-sized waves.
 *
 * This is the number that must stay under the pinned duration. It is computed rather than asserted so
 * that changing the batch size, the concurrency or the timeout cannot silently break the guarantee —
 * the test recomputes it.
 */
export function worstCaseScanRunSeconds(
  batchSize: number = SCAN_WORKER_BATCH_SIZE,
  concurrency: number = SCAN_WORKER_CONCURRENCY,
  attemptTimeoutMs: number = SCAN_STORAGE_DOWNLOAD_TIMEOUT_MS + SCAN_RELAY_TIMEOUT_MS,
  overheadSeconds: number = SCAN_WORKER_OVERHEAD_SECONDS,
): number {
  const waves = Math.ceil(batchSize / Math.max(concurrency, 1));
  return waves * (attemptTimeoutMs / 1000) + overheadSeconds;
}

/** The margin between the worst case and the pinned budget, as a fraction of the budget. */
export function scanBudgetMargin(): number {
  return (SCAN_WORKER_MAX_DURATION_SECONDS - worstCaseScanRunSeconds()) / SCAN_WORKER_MAX_DURATION_SECONDS;
}

export const NOTIFICATION_WORKER_MAX_DURATION_SECONDS = 60;
export const NOTIFICATION_RELAY_TIMEOUT_MS = 15_000;
export const NOTIFICATION_WORKER_CONCURRENCY = 3;
export const NOTIFICATION_WORKER_BATCH_SIZE = 6;
export const NOTIFICATION_WORKER_OVERHEAD_SECONDS = 14;

export const RECURRING_CHARGE_MAX_DURATION_SECONDS = 60;
export const RECURRING_CHARGE_WORK_BUDGET_MS = 44_000;
export const RECURRING_CHARGE_RPC_TIMEOUT_MS = 8_000;
export const RECURRING_CHARGE_WORKER_CONCURRENCY = 4;
/** Late fee assessment runs after rent generation, inside the same function budget. */
export const LATE_FEE_RPC_TIMEOUT_MS = 6_000;

// Web Push runs after the email drain inside the same 60-second scheduled call, whose worst case already
// takes 44 seconds. So push gets one wave: 10 jobs at once, each push-service request capped at 4 seconds,
// plus the queue calls around it.
export const PUSH_WORKER_BATCH_SIZE = 10;
export const PUSH_WORKER_CONCURRENCY = 10;
export const PUSH_SEND_TIMEOUT_MS = 4_000;
export const PUSH_WORKER_OVERHEAD_SECONDS = 6;

// Text messages run in parallel with push, after the email drain, so the two share the same ~10 seconds:
// one wave of 10, each relay request capped at 4 seconds.
export const SMS_WORKER_BATCH_SIZE = 10;
export const SMS_WORKER_CONCURRENCY = 10;
export const SMS_SEND_TIMEOUT_MS = 4_000;
export const SMS_VERIFICATION_TIMEOUT_MS = 8_000;
