import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { renderClaimedJob } from "@/lib/notifications/render-job";
import { getSmsRelayConfig, sendSms, smsBodyFor } from "@/lib/notifications/sms";
import { SMS_SEND_TIMEOUT_MS, SMS_WORKER_CONCURRENCY } from "@/lib/runtime/budget";
import { claimedNotificationJobSchema, type ClaimedNotificationJob } from "@/lib/validation/notification-worker";

const targetSchema = z.object({ userId: z.uuid(), phone: z.string().regex(/^\+[1-9][0-9]{7,14}$/) });

/**
 * One text-message run. Without a relay this deployment does not text, and says so; it never fails
 * the email drain or the push run beside it. Consent, STOP and the number are re-read at send time.
 */
export async function runSmsDispatch(supabase: SupabaseClient, input: { limit: number }) {
  const relay = getSmsRelayConfig();
  if (!relay) return { configured: false as const, claimed: 0, sent: 0, failed: 0, error: null };
  const config = relay;

  const claimRunId = crypto.randomUUID();
  const { data: claim, error: claimError } = await supabase.rpc("claim_notification_jobs_v2", {
    p_channel: "sms", p_limit: input.limit, p_worker_run_id: claimRunId,
  });
  if (claimError || !claim) return { configured: true as const, claimed: 0, sent: 0, failed: 0, error: "Text jobs could not be claimed." };
  const jobs = claimedNotificationJobSchema.array().safeParse((claim as { jobs?: unknown }).jobs ?? []);
  if (!jobs.success) return { configured: true as const, claimed: 0, sent: 0, failed: 0, error: "The text queue returned an unreadable job." };
  if (!jobs.data.length) return { configured: true as const, claimed: 0, sent: 0, failed: 0, error: null };

  const userIds = [...new Set(jobs.data.map((job) => job.recipientUserId).filter((id): id is string => Boolean(id)))];
  const { data: rawTargets, error: targetError } = await supabase.rpc("list_sms_targets", { p_user_ids: userIds });
  const targets = targetSchema.array().safeParse(rawTargets ?? []);
  const phoneFor = new Map((targets.success ? targets.data : []).map((target) => [target.userId, target.phone]));

  let sent = 0;
  let failed = 0;
  const fail = async (job: ClaimedNotificationJob, code: string, retryable: boolean) => {
    failed += 1;
    await supabase.rpc("fail_notification_attempt", {
      p_notification_job_id: job.notificationJobId, p_worker_run_id: claimRunId, p_error_code: code, p_retryable: retryable,
    });
  };

  async function deliver(job: ClaimedNotificationJob) {
    if (targetError || !targets.success) { await fail(job, "SMS_TARGETS_UNAVAILABLE", true); return; }
    // No number, no consent, or STOP since this was queued: nothing is sent, and it is not retried.
    const phone = job.recipientUserId ? phoneFor.get(job.recipientUserId) : undefined;
    if (!phone) { await fail(job, "NO_SMS_CONSENT", false); return; }
    const rendered = await renderClaimedJob(supabase, job);
    if (!rendered) { await fail(job, "UNKNOWN_TEMPLATE_CODE", false); return; }
    const result = await sendSms(config, {
      kind: "notification", to: phone, body: smsBodyFor(rendered, job.locale), locale: job.locale, idempotencyKey: job.notificationJobId,
    }, SMS_SEND_TIMEOUT_MS);
    if (!result.ok) { await fail(job, result.errorCode, result.retryable); return; }
    const { error } = await supabase.rpc("complete_notification_attempt", {
      p_notification_job_id: job.notificationJobId, p_worker_run_id: claimRunId,
      p_provider_code: result.providerCode, p_provider_message_id: result.providerMessageId,
    });
    if (error) failed += 1; else sent += 1;
  }

  for (let offset = 0; offset < jobs.data.length; offset += SMS_WORKER_CONCURRENCY) {
    const settled = await Promise.allSettled(jobs.data.slice(offset, offset + SMS_WORKER_CONCURRENCY).map(deliver));
    failed += settled.filter((result) => result.status === "rejected").length;
  }
  return { configured: true as const, claimed: jobs.data.length, sent, failed, error: null };
}
