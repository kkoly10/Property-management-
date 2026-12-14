import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasValidCronCredential } from "@/lib/runtime/worker-auth";
import { runRecurringChargeGeneration } from "@/lib/runtime/jobs";
import { scheduledRunStatus } from "@/lib/runtime/health";
import { recordScheduledRun } from "@/lib/runtime/heartbeat";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Scheduled rent generation. Runs hourly and charges only the schedules whose OWN property-local date
 * has arrived, so no property is ever charged on a date that has not happened where it stands.
 */
export async function GET(request: Request) {
  if (!hasValidCronCredential(request)) {
    return NextResponse.json({ error: "A valid scheduler credential is required." }, { status: 401 });
  }
  return recordScheduledRun(createAdminClient(), "recurring-charges", async (supabase) => {
    const result = await runRecurringChargeGeneration(supabase, { limit: 500 });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    const { summary } = result;
    const failed = summary.failedBatches.length + summary.unconfirmedBatches.length;
    const degraded = summary.invalidTimeZones.length + summary.blockedSchedules.length + summary.deferredClosureSchedules
      + summary.deferredLockedSchedules + summary.deferredStaleSchedules + summary.deferredBudgetBatches
      + Number(summary.scheduleLimitReached) + Number(summary.tenancyStartLimitReached);
    return NextResponse.json(summary, { status: scheduledRunStatus(summary.attemptedBatches, failed, degraded) });
  });
}
