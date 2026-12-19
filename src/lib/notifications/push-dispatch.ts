import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { audienceForRelationshipType } from "@/lib/notifications/sender";
import { renderNotification, type RenderedNotification } from "@/lib/notifications/templates";
import { getVapidKeys, sendPush, type PushSendOutcome } from "@/lib/notifications/web-push";
import { PUSH_SEND_TIMEOUT_MS, PUSH_WORKER_CONCURRENCY } from "@/lib/runtime/budget";
import { claimedNotificationJobSchema, type ClaimedNotificationJob } from "@/lib/validation/notification-worker";

const targetSchema = z.object({
  subscriptionId: z.uuid(),
  userId: z.uuid(),
  endpoint: z.string().min(20),
  p256dh: z.string().min(80),
  auth: z.string().min(20),
  origin: z.string().min(8),
});
type PushTarget = z.infer<typeof targetSchema>;

export type PushMessage = { title: string; body: string; url: string | null; tag: string };

/**
 * What the lock screen shows: the email's subject as the title, and its preview line (or first
 * sentence) as the body, kept short. The link is the email's own button, so a tap lands where the
 * email would have taken them.
 */
export function pushMessageFor(rendered: RenderedNotification, job: Pick<ClaimedNotificationJob, "notificationJobId" | "templateCode">): PushMessage {
  const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value);
  const firstLine = rendered.preheader ?? rendered.paragraphs?.[0] ?? rendered.heading ?? "";
  return {
    title: clip(rendered.subject.trim(), 80),
    body: clip(firstLine.replace(/\s+/g, " ").trim(), 140),
    url: rendered.ctaUrl && /^https?:\/\//.test(rendered.ctaUrl) ? rendered.ctaUrl : null,
    tag: `${job.templateCode}:${job.notificationJobId}`,
  };
}

/** Devices on the link's own site first, so the tap opens inside the installed app; otherwise every device. */
export function chooseTargets(targets: PushTarget[], url: string | null) {
  if (!url) return targets;
  const origin = new URL(url).origin;
  const sameSite = targets.filter((target) => target.origin === origin);
  return sameSite.length ? sameSite : targets;
}

/**
 * One push run. Without VAPID keys this deployment does not push, and says so; it never fails the
 * email drain that runs beside it.
 */
export async function runPushDispatch(supabase: SupabaseClient, input: { limit: number }) {
  const keys = getVapidKeys();
  if (!keys) return { configured: false as const, claimed: 0, sent: 0, failed: 0, error: null };
  const vapid = keys;

  const claimRunId = crypto.randomUUID();
  const { data: claim, error: claimError } = await supabase.rpc("claim_notification_jobs_v2", {
    p_channel: "push", p_limit: input.limit, p_worker_run_id: claimRunId,
  });
  if (claimError || !claim) {
    return { configured: true as const, claimed: 0, sent: 0, failed: 0, error: "Push jobs could not be claimed." };
  }
  const jobs = claimedNotificationJobSchema.array().safeParse((claim as { jobs?: unknown }).jobs ?? []);
  if (!jobs.success) return { configured: true as const, claimed: 0, sent: 0, failed: 0, error: "The push queue returned an unreadable job." };
  if (!jobs.data.length) return { configured: true as const, claimed: 0, sent: 0, failed: 0, error: null };

  const userIds = [...new Set(jobs.data.map((job) => job.recipientUserId).filter((id): id is string => Boolean(id)))];
  const { data: rawTargets, error: targetError } = await supabase.rpc("list_push_targets", { p_user_ids: userIds });
  const targets = targetSchema.array().safeParse(rawTargets ?? []);
  const byUser = new Map<string, PushTarget[]>();
  if (!targetError && targets.success) {
    for (const target of targets.data) byUser.set(target.userId, [...(byUser.get(target.userId) ?? []), target]);
  }

  let sent = 0;
  let failed = 0;
  const fail = async (job: ClaimedNotificationJob, code: string, retryable: boolean) => {
    failed += 1;
    await supabase.rpc("fail_notification_attempt", {
      p_notification_job_id: job.notificationJobId, p_worker_run_id: claimRunId, p_error_code: code, p_retryable: retryable,
    });
  };

  async function deliver(job: ClaimedNotificationJob) {
    // The device list could not be read: try the whole batch again later rather than call it undeliverable.
    if (targetError || !targets.success) { await fail(job, "PUSH_TARGETS_UNAVAILABLE", true); return; }
    const devices = job.recipientUserId ? byUser.get(job.recipientUserId) ?? [] : [];
    if (!devices.length) { await fail(job, "NO_PUSH_DEVICE", false); return; }

    // Same rule as the email worker: a document delivery's portal comes from the delivery row, scoped by
    // organization because this client bypasses row security.
    let audience = null as ReturnType<typeof audienceForRelationshipType>;
    const deliveryId = job.payload.documentDeliveryId;
    if (job.templateCode === "document_delivered" && typeof deliveryId === "string" && job.organizationId) {
      const { data: delivery } = await supabase.from("document_deliveries").select("recipient_relationship_type")
        .eq("id", deliveryId).eq("organization_id", job.organizationId).maybeSingle();
      audience = audienceForRelationshipType(delivery?.recipient_relationship_type);
    }
    const rendered = renderNotification({ templateCode: job.templateCode, locale: job.locale, payload: job.payload, audience });
    if (!rendered) { await fail(job, "UNKNOWN_TEMPLATE_CODE", false); return; }

    const message = pushMessageFor(rendered, job);
    const chosen = chooseTargets(devices, message.url);
    const outcomes = await Promise.all(chosen.map(async (device): Promise<PushSendOutcome> => {
      const outcome = await sendPush(device, message, vapid, { timeoutMs: PUSH_SEND_TIMEOUT_MS });
      await supabase.rpc("record_push_result", { p_subscription_id: device.subscriptionId, p_outcome: outcome.outcome });
      return outcome;
    }));
    const delivered = outcomes.find((outcome): outcome is Extract<PushSendOutcome, { outcome: "delivered" }> => outcome.outcome === "delivered");
    if (delivered) {
      const { error } = await supabase.rpc("complete_notification_attempt", {
        p_notification_job_id: job.notificationJobId, p_worker_run_id: claimRunId,
        p_provider_code: "web_push", p_provider_message_id: delivered.receipt,
      });
      if (error) failed += 1; else sent += 1;
    } else if (outcomes.every((outcome) => outcome.outcome === "gone")) {
      await fail(job, "NO_PUSH_DEVICE", false);
    } else {
      await fail(job, "PUSH_SERVICE_ERROR", outcomes.some((outcome) => outcome.outcome === "failed" && outcome.retryable));
    }
  }

  // Waves bound the run: at most PUSH_WORKER_BATCH_SIZE jobs, PUSH_WORKER_CONCURRENCY at a time, each send
  // capped at PUSH_SEND_TIMEOUT_MS. An interrupted job is left processing for the stalled-claim sweep.
  for (let offset = 0; offset < jobs.data.length; offset += PUSH_WORKER_CONCURRENCY) {
    const settled = await Promise.allSettled(jobs.data.slice(offset, offset + PUSH_WORKER_CONCURRENCY).map(deliver));
    failed += settled.filter((result) => result.status === "rejected").length;
  }
  return { configured: true as const, claimed: jobs.data.length, sent, failed, error: null };
}
