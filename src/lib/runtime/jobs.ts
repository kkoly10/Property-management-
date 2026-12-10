import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getNotificationTransport, type TransportResult } from "@/lib/notifications/transport";
import { hasTemplate, renderNotification } from "@/lib/notifications/templates";
import { secureLinkUrl } from "@/lib/notifications/secure-link";
import { getDocumentScanner, type DocumentObjectSource } from "@/lib/documents/scanner";
import { VERCEL_SCAN_PROVIDER_CODE } from "@/lib/documents/scanner-vercel";
import { resolveVercelScannerSnapshot } from "@/lib/documents/scanner-snapshot";
import { claimedNotificationJobSchema, type ClaimedNotificationJob } from "@/lib/validation/notification-worker";
import { audienceForRelationshipType } from "@/lib/notifications/sender";
import { claimedDocumentScanJobSchema } from "@/lib/validation/document-scan-worker";
import { NOTIFICATION_WORKER_CONCURRENCY, SCAN_SANDBOX_WORKER_BATCH_SIZE, SCAN_WORKER_CONCURRENCY } from "@/lib/runtime/budget";

/**
 * The bodies of the scheduled workers, extracted so the manual POST routes and the cron GET routes run
 * exactly the same code. A second copy of this logic behind the scheduler would be a second place for
 * a queue to drift.
 */
export type JobOutcome =
  | { ok: true; summary: Record<string, unknown> }
  | { ok: false; status: number; error: string };

type Client = SupabaseClient;

// ── Transactional notifications ───────────────────────────────────────────────────────────────────
/**
 * Whether this job was queued under the architecture that promises a one-click sign-in.
 *
 * Keyed on a flag the command writes, NOT on the template code, so a job queued before this shipped
 * keeps the legacy behaviour and still delivers. New jobs opt in; old ones are untouched.
 */
function requiresAuthCredential(payload: Record<string, unknown>): boolean {
  return payload.authTokenRequired === true;
}

/**
 * The same shape `/auth/confirm` will accept and `attach_invitation_auth_token` enforces. Checking it
 * here too means a truncated or malformed value is treated as absent rather than mailed as a link that
 * cannot redeem.
 */
function hasUsableAuthCredential(payload: Record<string, unknown>): boolean {
  const hash = payload.authTokenHash;
  return typeof hash === "string" && hash.length >= 16 && hash.length <= 512 && /^[A-Za-z0-9_-]+$/.test(hash);
}

export async function runNotificationDispatch(
  supabase: Client,
  input: { channel: string; limit: number; workerRunId: string; stallMinutes: number; exactJobId?: string },
): Promise<JobOutcome> {
  const transport = getNotificationTransport();
  if (!transport) {
    return {
      ok: false,
      status: 503,
      error: "No notification relay is configured. Set CRECY_NOTIFICATION_RELAY_URL and CRECY_NOTIFICATION_RELAY_SECRET.",
    };
  }

  if (!input.exactJobId) {
    const { error: sweepError } = await supabase.rpc("requeue_stalled_notification_jobs", { p_stall_minutes: input.stallMinutes });
    if (sweepError) return { ok: false, status: 422, error: "Stalled notification jobs could not be swept." };
  }

  const claimRunId = crypto.randomUUID();
  const batchArgs = { p_channel: input.channel, p_limit: input.limit, p_worker_run_id: claimRunId };
  let claimed = input.exactJobId
    ? await supabase.rpc("claim_rental_fast_notification_job", {
        p_job_id: input.exactJobId, p_worker_run_id: claimRunId,
      })
    : await supabase.rpc("claim_notification_jobs_v2", batchArgs);
  // During a schema rollout only an explicitly missing RPC is safe to retry through the legacy
  // batch. Any other error could follow a successful claim whose response was lost.
  if (!input.exactJobId && claimed.error?.code === "PGRST202") {
    claimed = await supabase.rpc("claim_notification_jobs", batchArgs);
  }
  const { data: claim, error: claimError } = claimed;
  if (claimError || !claim) {
    const code = claimError?.message ?? "";
    if (code.includes("INVALID_NOTIFICATION_CHANNEL")) return { ok: false, status: 422, error: "That notification channel is not supported." };
    if (code.includes("INVALID_NOTIFICATION_BATCH_SIZE")) return { ok: false, status: 422, error: "That batch size is outside the supported range." };
    if (code.includes("INVALID_WORKER_RUN_ID")) return { ok: false, status: 422, error: "A worker run ID of 8-200 characters is required." };
    return { ok: false, status: 422, error: "Notification jobs could not be claimed." };
  }

  const jobs = claimedNotificationJobSchema.array().safeParse((claim as { jobs?: unknown }).jobs ?? []);
  if (!jobs.success) return { ok: false, status: 422, error: "The notification queue returned an unreadable job." };

  let sent = 0;
  let failed = 0;
  let unsettled = 0;
  async function dispatch(job: ClaimedNotificationJob, sender: NonNullable<typeof transport>) {
    let outcome: TransportResult;

    if (!job.recipientAddress) {
      outcome = { ok: false, errorCode: "MISSING_RECIPIENT_ADDRESS", retryable: false };
    } else if (!hasTemplate(job.templateCode)) {
      outcome = { ok: false, errorCode: "UNKNOWN_TEMPLATE_CODE", retryable: false };
    } else if (job.templateCode === "rental_application_recovery"
      && !(typeof job.payload.expiresAt === "string" && Date.parse(job.payload.expiresAt) > Date.now())) {
      outcome = { ok: false, errorCode: "APPLICATION_RECOVERY_LINK_EXPIRED", retryable: false };
    } else if (["rental_agreement_signing_requested", "rental_inquiry_reply", "rental_tour_reply", "rental_conversation_access"].includes(job.templateCode)
      && !(typeof job.payload.expiresAt === "string" && Date.parse(job.payload.expiresAt) > Date.now())) {
      outcome = { ok: false, errorCode: "RENTAL_ACCESS_LINK_EXPIRED", retryable: false };
    } else if (requiresAuthCredential(job.payload) && !hasUsableAuthCredential(job.payload)) {
      // FAIL CLOSED. An invitation queued under this architecture says, in its own copy, that opening
      // the link signs the recipient in. Without the credential that sentence is false: the bare
      // acceptance link dead-ends for anyone not already signed in, and the worker would still mark the
      // message `sent`, so the delivery state would report a usable invitation that is not one.
      //
      // Retryable, because the honest case is a race — the job became claimable in the window between
      // the command committing and the route's service-role attach landing, and the next attempt will
      // find the credential there. When it never arrives the backoff exhausts and the job
      // dead-letters, which surfaces to the operator as "Email delivery failed". That is the truth,
      // and it is the outcome the two-minute hold exists to make rare rather than to paper over: time
      // expiry is not permission to send the broken link.
      outcome = { ok: false, errorCode: "INVITATION_CREDENTIAL_MISSING", retryable: true };
    } else {
      // A secure-link delivery ships the token to the worker so the URL can be built here; the queue
      // row is scrubbed of it as soon as this job reaches a terminal state.
      const token = typeof job.payload.secureLinkToken === "string" ? job.payload.secureLinkToken : null;
      const link = token ? secureLinkUrl(token) : null;
      const payload = link ? { ...job.payload, secureLinkUrl: link } : job.payload;

      // `document_delivered` is the one template that reaches more than one audience, so its template
      // code cannot say which brand should appear in the From line — NOR which portal the recipient
      // can actually open. The delivery row already records the recipient's relationship, so resolve
      // it from there rather than guessing, and rather than widening the queue payload, which would
      // mean replacing a security-definer function and applying a migration out of band.
      //
      // This runs BEFORE rendering, which it did not use to. The audience decided only the From line,
      // so resolving it afterwards was harmless; it now also decides the link in the body, and a
      // template cannot be handed a fact after it has already used it. That ordering bug shipped as
      // `link("/documents", "operator")` — the resident path on the operator origin, a page that
      // exists for nobody who receives this message.
      //
      // Failing to resolve is not an error: the sender falls back to the neutral operator identity and
      // the template renders no portal button. A brand is worth a query; it is not worth
      // dead-lettering a document delivery.
      let audience = null as ReturnType<typeof audienceForRelationshipType>;
      // Where the recipient manages preferences, which is NOT the same as whose brand sends the
      // message. A vendor contact's document mail carries the neutral Crecy identity by design
      // (FD-037: Crecy Vendor is reserved and unbuilt), and using that one value for both meant the
      // footer offered a vendor "Manage email preferences" on the operator console they have no
      // account on — the portal-link defect, one layer down.
      let preferenceAudience = null as "operator" | "resident" | "owner" | "none" | null;
      const deliveryId = job.payload.documentDeliveryId;
      if (job.templateCode === "document_delivered" && typeof deliveryId === "string" && job.organizationId) {
        // Scoped by organization as well as id. This client is service_role and bypasses RLS, so the
        // tenant predicate is the only thing standing between a malformed payload and another
        // organization's row — "the id came from our own command" is an argument, not a boundary.
        const { data: delivery } = await supabase
          .from("document_deliveries")
          .select("recipient_relationship_type")
          .eq("id", deliveryId)
          .eq("organization_id", job.organizationId)
          .maybeSingle();
        audience = audienceForRelationshipType(delivery?.recipient_relationship_type);
        const relationshipType = delivery?.recipient_relationship_type;
        if (relationshipType === "resident_person") preferenceAudience = "resident";
        else if (relationshipType === "owner_entity") preferenceAudience = "owner";
        // A vendor contact has no preference surface. Resolved-but-none, not unresolved: null would
        // fall back to the brand mapping and reintroduce the link.
        else if (relationshipType === "vendor_contact") preferenceAudience = "none";
      }

      const rendered = renderNotification({ templateCode: job.templateCode, locale: job.locale, payload, audience });

      outcome = rendered
        ? await sender.send({
            notificationJobId: job.notificationJobId,
            channel: job.channel,
            to: job.recipientAddress,
            locale: job.locale,
            templateCode: job.templateCode,
            audience,
            preferenceAudience,
            rendered,
          })
        : { ok: false, errorCode: "UNKNOWN_TEMPLATE_CODE", retryable: false };
    }

    if (outcome.ok) {
      const { error } = await supabase.rpc("complete_notification_attempt", {
        p_notification_job_id: job.notificationJobId,
        p_worker_run_id: claimRunId,
        p_provider_code: outcome.providerCode,
        p_provider_message_id: outcome.providerMessageId,
      });
      if (error) {
        failed += 1;
        unsettled += 1;
      } else sent += 1;
    } else {
      const { error } = await supabase.rpc("fail_notification_attempt", {
        p_notification_job_id: job.notificationJobId,
        p_worker_run_id: claimRunId,
        p_error_code: outcome.errorCode,
        p_retryable: outcome.retryable,
      });
      if (error) unsettled += 1;
      failed += 1;
    }
  }

  for (let offset = 0; offset < jobs.data.length; offset += NOTIFICATION_WORKER_CONCURRENCY) {
    const wave = jobs.data.slice(offset, offset + NOTIFICATION_WORKER_CONCURRENCY);
    const settled = await Promise.allSettled(wave.map((job) => dispatch(job, transport)));
    const interrupted = settled.filter((result) => result.status === "rejected").length;
    // Leave an ambiguous attempt for the normal stalled-claim recovery.
    failed += interrupted;
    unsettled += interrupted;
  }

  return {
    ok: true,
    summary: {
      workerRunId: input.workerRunId,
      claimRunId,
      channel: input.channel,
      claimed: jobs.data.length,
      suppressed: (claim as { suppressed?: number }).suppressed ?? 0,
      sent,
      failed,
      unsettled,
    },
  };
}

// ── Document malware scanning ─────────────────────────────────────────────────────────────────────
export async function runDocumentScanDispatch(
  supabase: Client,
  input: { limit: number; workerRunId: string; stallMinutes: number },
): Promise<JobOutcome> {
  const scanner = getDocumentScanner(await resolveVercelScannerSnapshot(supabase, AbortSignal.timeout(4_000)));
  if (!scanner) {
    return {
      ok: false,
      status: 503,
      error: "No document scanner is configured. Set the relay credentials, Cloudmersive key, or CRECY_VERCEL_SCAN_SNAPSHOT_ID.",
    };
  }

  const { error: sweepError } = await supabase.rpc("requeue_stalled_document_scans", { p_stall_minutes: input.stallMinutes });
  if (sweepError) return { ok: false, status: 422, error: "Stalled document scans could not be swept." };

  const limit = scanner.providerCode === VERCEL_SCAN_PROVIDER_CODE
    ? Math.min(input.limit, SCAN_SANDBOX_WORKER_BATCH_SIZE)
    : input.limit;
  const claimRunId = crypto.randomUUID();
  const { data: claim, error: claimError } = await supabase.rpc("claim_document_scan_jobs", {
    p_limit: limit,
    p_worker_run_id: claimRunId,
  });
  if (claimError || !claim) {
    const code = claimError?.message ?? "";
    if (code.includes("INVALID_SCAN_BATCH_SIZE")) return { ok: false, status: 422, error: "That batch size is outside the supported range." };
    if (code.includes("INVALID_WORKER_RUN_ID")) return { ok: false, status: 422, error: "A worker run ID of 8-200 characters is required." };
    return { ok: false, status: 422, error: "Document scan jobs could not be claimed." };
  }

  const jobs = claimedDocumentScanJobSchema.array().safeParse((claim as { jobs?: unknown }).jobs ?? []);
  if (!jobs.success) return { ok: false, status: 422, error: "The scan queue returned an unreadable job." };

  const source: DocumentObjectSource = {
    async download(bucket, path, signal) {
      const { data, error } = await supabase.storage.from(bucket).download(path, undefined, { signal });
      if (error || !data) return { bytes: null, error: error?.message ?? "OBJECT_MISSING" };
      return { bytes: Buffer.from(await data.arrayBuffer()), error: null };
    },
  };

  let cleaned = 0;
  let rejected = 0;
  let failed = 0;
  let unsettled = 0;

  // Scanned with BOUNDED parallelism, then recorded sequentially. Sequential scanning made the run's
  // worst case (batch size x relay timeout) exceed any serverless duration budget, and a function
  // killed mid-run leaves every claimed job in 'scanning' until the stall sweep — so one timeout
  // stranded the whole batch. Bounded rather than unbounded because the relay is someone else's
  // service, and a cron that fans out arbitrarily wide causes the outage it was meant to survive.
  const scanned: { job: (typeof jobs.data)[number]; result: Awaited<ReturnType<typeof scanner.scan>> }[] = [];
  for (let offset = 0; offset < jobs.data.length; offset += SCAN_WORKER_CONCURRENCY) {
    const wave = jobs.data.slice(offset, offset + SCAN_WORKER_CONCURRENCY);
    const results = await Promise.allSettled(wave.map((job) => scanner.scan(
      { documentScanJobId: job.documentScanJobId, storageBucket: job.storageBucket, storagePath: job.storagePath },
      source,
    )));
    results.forEach((result, index) => scanned.push({
      job: wave[index],
      result: result.status === "fulfilled" ? result.value
        : { ok: false, errorCode: "SCAN_ATTEMPT_INTERRUPTED", retryable: true },
    }));
  }

  async function settleScan({ job, result }: (typeof scanned)[number]) {
    if (result.ok) {
      // The digest travels with the verdict. complete_document_scan re-proves it against the job AND
      // the live version, so a scanner that read a different object cannot clean this one.
      const { error, status } = await supabase.rpc("complete_document_scan_attempt", {
        p_document_scan_job_id: job.documentScanJobId,
        p_worker_run_id: claimRunId,
        p_verdict: result.verdict,
        p_observed_sha256_hex: result.observedSha256Hex,
        p_provider_code: result.providerCode,
        p_provider_reference: result.providerReference,
      });
      if (error) {
        // The SDK's status 0 can hide a committed verdict. Leave the claim for normal recovery.
        if (status === 0 || error.message.includes("QUEUE_ATTEMPT_STALE")) {
          unsettled += 1;
          failed += 1;
          return;
        }
        // The database refused the verdict (mismatched digest, unscannable version). That is a failed
        // ATTEMPT, not a verdict: report it so the job leaves 'scanning' and the document stays
        // quarantined. A mismatch will not fix itself, so it is not retryable.
        const mismatch = error.message.includes("SCAN_TARGET_MISMATCH") || error.message.includes("DOCUMENT_VERSION_NOT_SCANNABLE");
        const { error: settlementError } = await supabase.rpc("fail_document_scan_attempt", {
          p_document_scan_job_id: job.documentScanJobId,
          p_worker_run_id: claimRunId,
          p_error_code: mismatch ? "SCAN_TARGET_MISMATCH" : "VERDICT_NOT_APPLIED",
          p_retryable: !mismatch,
        });
        if (settlementError) unsettled += 1;
        failed += 1;
      } else if (result.verdict === "clean") {
        cleaned += 1;
      } else {
        rejected += 1;
      }
    } else {
      const { error } = await supabase.rpc("fail_document_scan_attempt", {
        p_document_scan_job_id: job.documentScanJobId,
        p_worker_run_id: claimRunId,
        p_error_code: result.errorCode,
        p_retryable: result.retryable,
      });
      if (error) unsettled += 1;
      failed += 1;
    }
  }

  for (const attempt of scanned) {
    try {
      await settleScan(attempt);
    } catch {
      // The settlement may have committed before its response was lost. Keep that claim fenced.
      unsettled += 1;
      failed += 1;
    }
  }

  return {
    ok: true,
    summary: { workerRunId: input.workerRunId, claimRunId, claimed: jobs.data.length, cleaned, rejected, failed, unsettled },
  };
}

// ── Recurring rent generation, per property time zone ─────────────────────────────────────────────
/**
 * The scheduler never invents a run date. list_due_charge_schedule_batches partitions due schedules by
 * their property's own time zone, derives the operational date in each, and returns a worker-run id
 * derived from (zone, local date, exact schedule set) — so a repeated or overlapping invocation replays
 * rather than double-charging. Each batch is then handed to the existing, proven command unchanged.
 */
export async function runRecurringChargeGeneration(
  supabase: Client,
  input: { limit: number },
): Promise<JobOutcome> {
  const evaluatedAt = new Date().toISOString();
  const { data: started, error: startError } = await supabase.rpc("start_due_homeowner_tenancies", {
    p_at: evaluatedAt, p_limit: input.limit,
  });
  if (startError || !started) {
    return { ok: false, status: 502, error: "Scheduled homeowner rentals could not be started. No charge batch was attempted." };
  }
  const { data: due, error: dueError } = await supabase.rpc("list_due_charge_schedule_batches", {
    p_at: evaluatedAt,
    p_limit: input.limit,
  });
  if (dueError || !due) {
    if ((dueError?.message ?? "").includes("INVALID_SCHEDULE_BATCH_SIZE")) {
      return { ok: false, status: 422, error: "That batch size is outside the supported range." };
    }
    return { ok: false, status: 422, error: "Due charge schedules could not be evaluated." };
  }

  const evaluated = due as {
    evaluatedAt: string;
    batches?: { timeZone: string; localDate: string; workerRunId: string; scheduleIds: string[] }[];
    invalidTimeZones?: string[];
    blockedSchedules?: { scheduleId: string; timeZone: string; reason: string }[];
  };
  const batches = evaluated.batches ?? [];

  let generated = 0;
  let replayed = 0;
  let deferredClosureSchedules = 0;
  const failures: { timeZone: string; error: string }[] = [];
  for (const batch of batches) {
    const { data, error } = await supabase.rpc("generate_recurring_charges", {
      p_run_date: batch.localDate,
      p_schedule_ids: batch.scheduleIds,
      p_worker_run_id: batch.workerRunId,
    });
    if (error || !data) {
      // One zone failing must not stop the others: a misconfigured book in Denver cannot be allowed to
      // hold up rent in every other market. The failure is reported, not swallowed.
      failures.push({ timeZone: batch.timeZone, error: error?.message ?? "GENERATION_FAILED" });
      continue;
    }
    const result = data as { generatedCount?: number; replayed?: boolean; deferredClosureSchedules?: number };
    if (result.replayed) replayed += 1;
    else {
      generated += result.generatedCount ?? 0;
      deferredClosureSchedules += result.deferredClosureSchedules ?? 0;
    }
  }

  return {
    ok: true,
    summary: {
      evaluatedAt: evaluated.evaluatedAt,
      zonesDue: batches.length,
      generatedCharges: generated,
      deferredClosureSchedules,
      startedHomeownerTenancies: (started as { started?: number }).started ?? 0,
      tenancyStartLimitReached: (started as { limitReached?: boolean }).limitReached === true,
      replayedBatches: replayed,
      failedBatches: failures,
      invalidTimeZones: evaluated.invalidTimeZones ?? [],
      // Schedules the command would refuse (closed book, inactive receivable, currency mismatch).
      // They are excluded from their batch on purpose: carrying one in would roll back every healthy
      // schedule beside it, because generate_recurring_charges raises from inside its loop.
      blockedSchedules: evaluated.blockedSchedules ?? [],
    },
  };
}

// ── Stale operational state ───────────────────────────────────────────────────────────────────────
export async function runOperationalSweep(supabase: Client, input: { limit: number }): Promise<JobOutcome> {
  const { data, error } = await supabase.rpc("sweep_expired_operational_records", { p_limit: input.limit });
  if (error || !data) {
    if ((error?.message ?? "").includes("INVALID_SWEEP_LIMIT")) {
      return { ok: false, status: 422, error: "That sweep limit is outside the supported range." };
    }
    return { ok: false, status: 422, error: "Expired operational records could not be swept." };
  }
  return { ok: true, summary: data as Record<string, unknown> };
}
