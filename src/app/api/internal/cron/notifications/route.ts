import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasValidCronCredential } from "@/lib/runtime/worker-auth";
import { runNotificationDispatch } from "@/lib/runtime/jobs";
import { scheduledRunStatus } from "@/lib/runtime/health";
import { recordScheduledRun } from "@/lib/runtime/heartbeat";
import { NOTIFICATION_WORKER_BATCH_SIZE, PUSH_WORKER_BATCH_SIZE, SMS_WORKER_BATCH_SIZE } from "@/lib/runtime/budget";
import { runSmsDispatch } from "@/lib/notifications/sms-dispatch";
import { runPushDispatch } from "@/lib/notifications/push-dispatch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Scheduled transactional-notification drain. Vercel Cron issues GET with a Bearer CRON_SECRET. */
export async function GET(request: Request) {
  if (!hasValidCronCredential(request)) {
    return NextResponse.json({ error: "A valid scheduler credential is required." }, { status: 401 });
  }
  return recordScheduledRun(createAdminClient(), "notifications", async (supabase) => {
    const { error: expirationError } = await supabase.rpc("queue_expired_rental_agreement_notifications", { p_limit: 30 });
    // Rent still open 3 to 10 days after its due date gets one reminder per resident. PGRST202 means the
    // migration that adds the sweep has not reached this database yet; the drain below still runs.
    const { error: overdueError } = await supabase.rpc("queue_overdue_rent_reminders", { p_limit: 200 });
    // A deposit statement due within a week, or up to three days late, reminds whoever recorded the move-out.
    const { error: depositError } = await supabase.rpc("queue_deposit_deadline_reminders", { p_limit: 200 });
    // An emergency page nobody answered within 20 minutes, on a request still untriaged, goes to the
    // property's coordinators, managers and admins. Queued first so this run already sends it.
    const { error: escalationError } = await supabase.rpc("escalate_maintenance_pages", { p_after_minutes: 20, p_limit: 50 });
    const result = await runNotificationDispatch(supabase, {
      channel: "email",
      limit: NOTIFICATION_WORKER_BATCH_SIZE,
      workerRunId: `cron-notifications-${Date.now()}`,
      stallMinutes: 30,
    });
    // Push runs whatever happened to email: it has its own keys and its own provider, and a missing mail
    // relay is no reason to hold back a push. Without VAPID keys it reports configured: false.
    // Text messages likewise, side by side with push so the two share one bounded slice of the minute.
    const [push, sms] = await Promise.all([
      runPushDispatch(supabase, { limit: PUSH_WORKER_BATCH_SIZE })
        .catch(() => ({ configured: true, claimed: 0, sent: 0, failed: 0, error: "Push notifications could not be sent." })),
      runSmsDispatch(supabase, { limit: SMS_WORKER_BATCH_SIZE })
        .catch(() => ({ configured: true, claimed: 0, sent: 0, failed: 0, error: "Text messages could not be sent." })),
    ]);
    if (!result.ok) return NextResponse.json({ error: result.error, push, sms }, { status: result.status });
    const summary = { ...(result.summary as { claimed: number; failed: number }), push, sms };
    const sideError = push.error ?? sms.error;
    if (sideError) return NextResponse.json({ ...summary, error: sideError }, { status: 207 });
    if (overdueError && overdueError.code !== "PGRST202") {
      return NextResponse.json({ ...summary, error: "Overdue rent reminders could not be queued." }, { status: 502 });
    }
    if (depositError && depositError.code !== "PGRST202") {
      return NextResponse.json({ ...summary, error: "Deposit deadline reminders could not be queued." }, { status: 502 });
    }
    if (escalationError && escalationError.code !== "PGRST202") {
      return NextResponse.json({ ...summary, error: "Unanswered emergency pages could not be escalated." }, { status: 502 });
    }
    if (expirationError && expirationError.code !== "PGRST202") {
      return NextResponse.json({ ...summary, error: "Agreement expiration notices could not be queued." }, { status: 502 });
    }
    return NextResponse.json(summary, { status: scheduledRunStatus(summary.claimed, summary.failed) });
  });
}
