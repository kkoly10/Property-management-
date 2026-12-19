import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasValidCronCredential } from "@/lib/runtime/worker-auth";
import { runRecurringChargeGeneration } from "@/lib/runtime/jobs";
import { scheduledRunStatus } from "@/lib/runtime/health";
import { recordScheduledRun } from "@/lib/runtime/heartbeat";
import { LATE_FEE_RPC_TIMEOUT_MS } from "@/lib/runtime/budget";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Scheduled rent generation. Runs hourly and charges only the schedules whose OWN property-local date
 * has arrived, so no property is ever charged on a date that has not happened where it stands.
 * Late fees follow: one per late rent charge whose grace period has ended where its property stands.
 */
export async function GET(request: Request) {
  if (!hasValidCronCredential(request)) {
    return NextResponse.json({ error: "A valid scheduler credential is required." }, { status: 401 });
  }
  return recordScheduledRun(createAdminClient(), "recurring-charges", async (supabase) => {
    const result = await runRecurringChargeGeneration(supabase, { limit: 500 });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    const { summary } = result;
    // PGRST202: the late fee migration has not reached this database yet; rent generation above still ran.
    const lateFees = await supabase.rpc("assess_due_late_fees", { p_at: null, p_limit: 200 })
      .abortSignal(AbortSignal.timeout(LATE_FEE_RPC_TIMEOUT_MS));
    const lateFeeFailed = Boolean(lateFees.error && lateFees.error.code !== "PGRST202");
    const lateFeeResult = (lateFees.error ? null : lateFees.data) as { postedCount?: number; failedChargeIds?: unknown[] } | null;
    const lateFeesPosted = Number(lateFeeResult?.postedCount ?? 0);
    const lateFeesFailed = Array.isArray(lateFeeResult?.failedChargeIds) ? lateFeeResult.failedChargeIds.length : 0;
    if (lateFeeFailed) {
      return NextResponse.json({ ...summary, lateFeesPosted, lateFeesFailed, error: "Late fees could not be assessed." }, { status: 502 });
    }
    const failed = summary.failedBatches.length + summary.unconfirmedBatches.length;
    const degraded = summary.invalidTimeZones.length + summary.blockedSchedules.length + summary.deferredClosureSchedules
      + summary.deferredLockedSchedules + summary.deferredStaleSchedules + summary.deferredBudgetBatches
      + Number(summary.scheduleLimitReached) + Number(summary.tenancyStartLimitReached) + lateFeesFailed;
    return NextResponse.json({ ...summary, lateFeesPosted, lateFeesFailed }, { status: scheduledRunStatus(summary.attemptedBatches, failed, degraded) });
  });
}
