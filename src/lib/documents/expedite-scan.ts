import "server-only";
import { after } from "next/server";
import { runDocumentScanDispatch } from "@/lib/runtime/jobs";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Start the malware scan as soon as an upload is finalized instead of waiting for the next cron tick.
 *
 * The response is not held: the dispatch runs in `after()` inside the finalize route's own duration
 * budget. It is the same claim → scan → settle path the cron drain runs, so every guarantee of the
 * queue still holds — jobs are claimed FOR UPDATE SKIP LOCKED under a fresh claim run id and only that
 * claim can settle them, so this kick and a concurrent cron tick never scan the same job twice.
 *
 * It claims ONE job, oldest first, like the cron drain. On an idle queue that is the file just
 * uploaded; on a busy queue it still drains one job per upload, and the cron drain remains the
 * fallback for whatever this kick does not reach (no scanner configured, a crash, a timeout).
 *
 * `CRECY_SCAN_ON_FINALIZE=off` leaves scanning to the cron drain alone. It is also off by default when
 * `CRECY_DEPLOYMENT_ENV=test`: the local end-to-end suites settle scans deterministically by claiming the
 * exact queued job themselves, and an immediate claim would race them. `CRECY_SCAN_ON_FINALIZE=on`
 * re-enables it there.
 */
export function scanOnFinalizeEnabled(env: Record<string, string | undefined> = process.env) {
  const setting = (env.CRECY_SCAN_ON_FINALIZE ?? "").trim().toLowerCase();
  if (setting === "off") return false;
  if (setting === "on") return true;
  return (env.CRECY_DEPLOYMENT_ENV ?? "").trim().toLowerCase() !== "test";
}

export function expediteDocumentScan() {
  if (!scanOnFinalizeEnabled()) return false;
  try {
    after(async () => {
      try {
        const outcome = await runDocumentScanDispatch(createAdminClient(), {
          limit: 1, workerRunId: `finalize-${crypto.randomUUID()}`, stallMinutes: 30,
        });
        // 503 means no scanner is configured here; the queued job waits for one, as before.
        if (!outcome.ok && outcome.status !== 503) console.warn("The immediate document scan deferred to the scheduled worker");
      } catch {
        console.warn("The immediate document scan deferred to the scheduled worker");
      }
    });
    return true;
  } catch {
    // Outside a request scope there is nothing to attach to; the scheduled drain picks the job up.
    return false;
  }
}
