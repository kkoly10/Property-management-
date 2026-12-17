import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runDocumentScanDispatch } from "./jobs";
import { DOCUMENT_SCAN_RPC_TIMEOUT_MS, SCAN_RELAY_TIMEOUT_MS, SCAN_STORAGE_DOWNLOAD_TIMEOUT_MS, SCAN_WORKER_CONCURRENCY, worstCaseScanRunSeconds } from "./budget";

/**
 * Partial transport stalls: one job in a batch hangs while the others answer.
 *
 * The behaviour that matters is that a stall is CONTAINED. It must not serialize behind the healthy
 * jobs, must not consume the whole function budget, and must leave the stalled job recoverable rather
 * than stranded in `scanning` — a claimed job whose function was killed sits there until the stall
 * sweep, which is the failure the bounded budget exists to prevent.
 */
type Rpc = { name: string; args: Record<string, unknown> };

function supabaseDouble(jobs: unknown[], calls: Rpc[], options: {
  download?: (path: string, signal?: AbortSignal) => Promise<void>;
  readBlob?: (path: string) => Promise<ArrayBuffer>;
  missingSettlementResponseFor?: string;
  awaitCompletion?: (jobId: unknown, signal: AbortSignal) => Promise<void>;
} = {}) {
  return {
    rpc: (name: string, args: Record<string, unknown> = {}) => ({ async abortSignal(signal: AbortSignal) {
      calls.push({ name, args });
      if (name === "claim_document_scan_jobs") return { data: { jobs }, error: null };
      if (name === "complete_document_scan_attempt") {
        if (args.p_document_scan_job_id === options.missingSettlementResponseFor) throw new Error("Settlement response ended unexpectedly");
        try {
          await options.awaitCompletion?.(args.p_document_scan_job_id, signal);
        } catch (error) {
          if (!signal.aborted) throw error;
          return { data: null, error: { message: "Timed out awaiting completion" }, status: 0 };
        }
      }
      return { data: {}, error: null };
    } }),
    storage: {
      from: () => ({
        async download(path: string, _transformation: undefined, { signal }: { signal?: AbortSignal }) {
          await options.download?.(path, signal);
          return { data: { arrayBuffer: () => options.readBlob?.(path) ?? Promise.resolve(new ArrayBuffer(4)) }, error: null };
        },
      }),
    },
  } as never;
}

function jobFixture(index: number) {
  return {
    documentScanJobId: `1111111${index}-1111-4111-8111-111111111111`,
    organizationId: "22222222-2222-4222-8222-222222222222",
    documentVersionId: `3333333${index}-3333-4333-8333-333333333333`,
    storageBucket: "private-documents",
    storagePath: `organizations/o/property/p/file-${index}.pdf`,
    expectedSha256Hex: "a".repeat(64),
    attempt: 1,
    maxAttempts: 5,
  };
}

it("caps an opt-in Sandbox dispatch at one claim and starts no scan when the queue is empty", async () => {
  vi.stubEnv("CRECY_DOCUMENT_SCAN_RELAY_URL", "");
  vi.stubEnv("CRECY_DOCUMENT_SCAN_RELAY_SECRET", "");
  vi.stubEnv("CLOUDMERSIVE_API_KEY", "");
  vi.stubEnv("CRECY_VERCEL_SCAN_SNAPSHOT_ID", "snap_crecy_scanner");
  try {
    const calls: Rpc[] = [];
    const result = await runDocumentScanDispatch(supabaseDouble([], calls), {
      limit: 100, workerRunId: "sandbox-queue-empty", stallMinutes: 30,
    });
    expect(result).toMatchObject({ ok: true, summary: { claimed: 0, cleaned: 0, failed: 0 } });
    expect(calls.find(({ name }) => name === "claim_document_scan_jobs")?.args).toMatchObject({ p_limit: 1 });
  } finally {
    vi.unstubAllEnvs();
  }
});

describe("runDocumentScanDispatch under a partial transport stall", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    process.env.CRECY_DOCUMENT_SCAN_RELAY_URL = "https://scanner.example.com/scan";
    process.env.CRECY_DOCUMENT_SCAN_RELAY_SECRET = "0123456789abcdef0123456789abcdef";
  });
  afterEach(() => {
    process.env = { ...saved };
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("resolves the healthy jobs and reports the stalled one as a retryable failure", async () => {
    const calls: Rpc[] = [];
    const jobs = [jobFixture(0), jobFixture(1), jobFixture(2)];

    // The middle job's relay never answers; the scanner's own AbortController turns that into a
    // retryable SCANNER_TIMEOUT rather than an unbounded wait.
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const path = String(init.headers && (init.headers as Record<string, string>)["idempotency-key"]);
      if (path === jobs[1].documentScanJobId) {
        return await new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          });
        });
      }
      return { ok: true, status: 200, json: async () => ({ verdict: "clean", reference: "ok" }) } as unknown as Response;
    }));

    vi.useFakeTimers();
    const run = runDocumentScanDispatch(supabaseDouble(jobs, calls), { limit: 3, workerRunId: "stall-run-0001", stallMinutes: 30 });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.filter(({ name }) => name === "complete_document_scan_attempt").map(({ args }) => args.p_document_scan_job_id))
      .toEqual(jobs.filter((_, index) => index !== 1).map(({ documentScanJobId }) => documentScanJobId));
    expect(calls.some(({ name }) => name === "fail_document_scan_attempt")).toBe(false);
    await vi.runAllTimersAsync();
    const result = await run;
    vi.useRealTimers();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.summary.claimed).toBe(3);
    expect(result.summary.cleaned).toBe(2);
    expect(result.summary.failed).toBe(1);

    // The decisive part: the stalled job is RESOLVED, not left claimed. A job the worker abandons sits
    // in `scanning` until the stall sweep, and every document behind it stays unusable meanwhile.
    const failed = calls.filter((call) => call.name === "fail_document_scan_attempt");
    expect(failed).toHaveLength(1);
    expect(failed[0].args.p_document_scan_job_id).toBe(jobs[1].documentScanJobId);
    expect(failed[0].args.p_error_code).toBe("SCANNER_TIMEOUT");
    // Retryable, so the backoff carries it — a relay incident must not dead-letter a good document.
    expect(failed[0].args.p_retryable).toBe(true);

    // Every claimed job reached a terminal state for this attempt.
    const resolved = calls.filter((call) => call.name === "complete_document_scan_attempt" || call.name === "fail_document_scan_attempt");
    expect(resolved).toHaveLength(jobs.length);
    expect(resolved.map(call => call.args.p_worker_run_id)).toEqual(
      jobs.map(() => calls.find(call => call.name === "claim_document_scan_jobs")?.args.p_worker_run_id),
    );
  });

  it("does not serialize a stall behind the healthy jobs", async () => {
    // With sequential scanning the stall's cost is paid before the later jobs even start, which is how
    // a batch of ten 60-second timeouts became ten minutes of wall clock.
    const oneWave = worstCaseScanRunSeconds(SCAN_WORKER_CONCURRENCY, SCAN_WORKER_CONCURRENCY, 12_000, 0);
    const serialized = worstCaseScanRunSeconds(SCAN_WORKER_CONCURRENCY, 1, 12_000, 0);
    expect(oneWave).toBeLessThan(serialized);
  });

  it("retries a stalled verdict with a fresh claim for the same job and object digest", async () => {
    process.env.CRECY_VERCEL_SCAN_AUTO_REFRESH = "";
    const calls: Rpc[] = [];
    const fixtures = [0, 1].map((index) => {
      const bytes = Buffer.from(`synthetic scan object ${index}`);
      const job = { ...jobFixture(index), expectedSha256Hex: createHash("sha256").update(bytes).digest("hex") };
      return { job, bytes };
    });
    const [stalled, healthy] = fixtures.map(({ job }) => job);
    const due = [stalled, healthy];
    const client = supabaseDouble(due, calls, {
      async readBlob(path) {
        const object = fixtures.find(({ job }) => job.storagePath === path);
        if (!object) throw new Error("Unexpected synthetic scan object.");
        return Uint8Array.from(object.bytes).buffer;
      },
    });
    let sawStalledResponse = false;
    const relay = vi.fn(async (url: string, request: RequestInit) => {
      expect(url).toBe("https://scanner.example.com/scan");
      expect(request.method).toBe("POST");
      const headers = new Headers(request.headers);
      const jobId = headers.get("idempotency-key");
      const object = fixtures.find(({ job }) => job.documentScanJobId === jobId);
      if (!object) throw new Error("Unexpected synthetic scan job.");
      expect(headers.get("x-crecy-sha256")).toBe(object.job.expectedSha256Hex);
      expect(request.body).toEqual(Uint8Array.from(object.bytes));
      if (jobId === stalled.documentScanJobId && !sawStalledResponse) {
        sawStalledResponse = true;
        const signal = request.signal;
        if (!signal) throw new Error("Missing scanner deadline signal.");
        const body = new ReadableStream({ start(stream) {
          signal.addEventListener("abort", () => stream.error(signal.reason), { once: true });
        } });
        return new Response(body, { status: 200 });
      }
      return Response.json({ verdict: "clean", reference: `synthetic:${jobId}` });
    });
    vi.stubGlobal("fetch", relay);
    vi.useFakeTimers();

    const dispatch = () => runDocumentScanDispatch(client, { limit: 2, workerRunId: "verdict-body-stall", stallMinutes: 30 });
    const first = dispatch();
    await vi.advanceTimersByTimeAsync(0);
    expect(relay).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(SCAN_RELAY_TIMEOUT_MS);
    expect(await first).toMatchObject({ ok: true, summary: { claimed: 2, cleaned: 1, rejected: 0, failed: 1, unsettled: 0 } });
    const claimRuns = () => calls.filter(({ name }) => name === "claim_document_scan_jobs").map(({ args }) => args.p_worker_run_id);
    const complete = () => calls.filter(({ name }) => name === "complete_document_scan_attempt").map(({ args }) => args);
    const [firstClaim] = claimRuns();
    expect(typeof firstClaim).toBe("string");
    expect(calls.filter(({ name }) => name === "fail_document_scan_attempt")).toEqual([{
      name: "fail_document_scan_attempt",
      args: { p_document_scan_job_id: stalled.documentScanJobId, p_worker_run_id: firstClaim,
        p_error_code: "SCANNER_TIMEOUT", p_retryable: true },
    }]);
    expect(complete()).toEqual([{
      p_document_scan_job_id: healthy.documentScanJobId, p_worker_run_id: firstClaim, p_verdict: "clean",
      p_observed_sha256_hex: healthy.expectedSha256Hex, p_provider_code: "relay", p_provider_reference: `synthetic:${healthy.documentScanJobId}`,
    }]);

    // Model the next claim after backoff. The actual retry/backoff and quarantine writes have native SQL coverage.
    due.splice(0, due.length, { ...stalled, attempt: 2 });
    expect(await dispatch()).toMatchObject({ ok: true, summary: { claimed: 1, cleaned: 1, rejected: 0, failed: 0, unsettled: 0 } });
    const [, recoveredClaim] = claimRuns();
    expect(typeof recoveredClaim).toBe("string");
    expect(recoveredClaim).not.toBe(firstClaim);
    const relayKeys = relay.mock.calls.map(([, request]) => new Headers(request.headers).get("idempotency-key"));
    expect(relayKeys.slice(0, 2)).toEqual(expect.arrayContaining([stalled.documentScanJobId, healthy.documentScanJobId]));
    expect(relayKeys.slice(2)).toEqual([stalled.documentScanJobId]);
    expect(complete()).toHaveLength(2);
    expect(complete()[1]).toEqual({
      p_document_scan_job_id: stalled.documentScanJobId, p_worker_run_id: recoveredClaim, p_verdict: "clean",
      p_observed_sha256_hex: stalled.expectedSha256Hex, p_provider_code: "relay", p_provider_reference: `synthetic:${stalled.documentScanJobId}`,
    });
  });

  it("retries a broken storage response while settling the other jobs and the next wave", async () => {
    const calls: Rpc[] = [];
    const jobs = Array.from({ length: SCAN_WORKER_CONCURRENCY + 1 }, (_, index) => jobFixture(index));
    const relay = vi.fn(async () => Response.json({ verdict: "clean", reference: "ok" }));
    vi.stubGlobal("fetch", relay);

    const result = await runDocumentScanDispatch(supabaseDouble(jobs, calls, {
      async readBlob(path) {
        if (path === jobs[1].storagePath) throw new Error("Storage response ended unexpectedly");
        return new ArrayBuffer(4);
      },
    }), { limit: jobs.length, workerRunId: "storage-read-test", stallMinutes: 30 });

    expect(result).toMatchObject({ ok: true, summary: { claimed: jobs.length, cleaned: jobs.length - 1, failed: 1, unsettled: 0 } });
    expect(relay).toHaveBeenCalledTimes(jobs.length - 1);
    const claimRunId = calls.find(({ name }) => name === "claim_document_scan_jobs")?.args.p_worker_run_id;
    expect(calls.filter(({ name }) => name === "fail_document_scan_attempt")).toEqual([{
      name: "fail_document_scan_attempt",
      args: { p_document_scan_job_id: jobs[1].documentScanJobId, p_worker_run_id: claimRunId,
        p_error_code: "SCAN_ATTEMPT_INTERRUPTED", p_retryable: true },
    }]);
    expect(calls.filter(({ name }) => name === "complete_document_scan_attempt").map(({ args }) => args.p_document_scan_job_id))
      .toEqual(jobs.filter((_, index) => index !== 1).map(({ documentScanJobId }) => documentScanJobId));
  });

  it("aborts a stalled storage download before sending the document to the scanner", async () => {
    const calls: Rpc[] = [];
    const jobs = [jobFixture(0), jobFixture(1)];
    const relay = vi.fn(async () => Response.json({ verdict: "clean", reference: "ok" }));
    vi.stubGlobal("fetch", relay);
    vi.useFakeTimers();

    const run = runDocumentScanDispatch(supabaseDouble(jobs, calls, {
      async download(path, signal) {
        if (path !== jobs[0].storagePath) return;
        if (!signal) throw new Error("Missing timeout signal");
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      },
    }), { limit: jobs.length, workerRunId: "storage-download-test", stallMinutes: 30 });

    expect(SCAN_STORAGE_DOWNLOAD_TIMEOUT_MS).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(SCAN_STORAGE_DOWNLOAD_TIMEOUT_MS);
    expect(await run).toMatchObject({ ok: true, summary: { claimed: 2, cleaned: 1, failed: 1, unsettled: 0 } });
    expect(relay).toHaveBeenCalledOnce();
    expect(calls.find(({ name }) => name === "fail_document_scan_attempt")?.args).toMatchObject({
      p_document_scan_job_id: jobs[0].documentScanJobId,
      p_error_code: "STORAGE_DOWNLOAD_TIMEOUT",
      p_retryable: true,
    });
  });

  it("keeps a lost settlement response fenced and records the remaining results", async () => {
    const calls: Rpc[] = [];
    const jobs = [jobFixture(0), jobFixture(1), jobFixture(2)];
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ verdict: "clean", reference: "ok" })));

    const result = await runDocumentScanDispatch(supabaseDouble(jobs, calls, {
      missingSettlementResponseFor: jobs[1].documentScanJobId,
    }), { limit: jobs.length, workerRunId: "lost-settlement-test", stallMinutes: 30 });

    expect(result).toMatchObject({ ok: true, summary: { claimed: 3, cleaned: 2, failed: 1, unsettled: 1 } });
    expect(calls.filter(({ name }) => name === "complete_document_scan_attempt").map(({ args }) => args.p_document_scan_job_id))
      .toEqual(jobs.map(({ documentScanJobId }) => documentScanJobId));
    expect(calls.some(({ name }) => name === "fail_document_scan_attempt")).toBe(false);
  });

  it("bounds an unacknowledged settlement while confirming an independent verdict", async () => {
    vi.useFakeTimers();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), milliseconds);
      return controller.signal;
    });
    try {
      const calls: Rpc[] = [];
      const [stalled, healthy] = [jobFixture(0), jobFixture(1)];
      const confirmed: unknown[] = [];
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({ verdict: "clean", reference: "ok" })));
      const client = supabaseDouble([stalled, healthy], calls, {
        async awaitCompletion(id, signal) {
          if (id === stalled.documentScanJobId) {
            await new Promise<void>((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
          }
          confirmed.push(id);
        },
      });
      const run = runDocumentScanDispatch(client, { limit: 2, workerRunId: "unacknowledged-verdict", stallMinutes: 30 });
      await vi.advanceTimersByTimeAsync(0);
      expect(confirmed).toEqual([healthy.documentScanJobId]);
      expect(timeout.mock.calls.filter(([deadline]) => deadline === DOCUMENT_SCAN_RPC_TIMEOUT_MS)).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(DOCUMENT_SCAN_RPC_TIMEOUT_MS);
      expect(await run).toMatchObject({ ok: true, summary: { claimed: 2, cleaned: 1, failed: 1, unsettled: 1 } });
      expect(calls.filter(({ name }) => name === "complete_document_scan_attempt")).toHaveLength(2);
      expect(calls.some(({ name }) => name === "fail_document_scan_attempt")).toBe(false);
    } finally {
      timeout.mockRestore();
    }
  });

  it("leaves the claim unsettled when the SDK returns a lost response and records definite verdict refusals", async () => {
    process.env.CRECY_VERCEL_SCAN_AUTO_REFRESH = "";
    const backendOrigin = "https://scan-db.example.invalid";
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const [lost, mismatch, healthy] = [0, 1, 2].map((index) => ({ ...jobFixture(index),
      expectedSha256Hex: index === 1 ? "b".repeat(64) : digest }));
    const jobs = [lost, mismatch, healthy];
    const calls: Rpc[] = [];
    const backendFetch: typeof fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      expect(url.origin).toBe(backendOrigin);
      if (jobs.some(({ storageBucket, storagePath }) => url.pathname === `/storage/v1/object/${storageBucket}/${storagePath}`)) {
        expect(init?.method).toBe("GET");
        return new Response(bytes);
      }
      const route = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(url.pathname);
      if (!route) throw new Error("Unexpected synthetic backend request.");
      expect(init?.method).toBe("POST");
      const name = route[1];
      const args = JSON.parse(String(init?.body)) as Record<string, unknown>;
      calls.push({ name, args });
      switch (name) {
        case "requeue_stalled_document_scans": return Response.json({ requeued: 0 });
        case "claim_document_scan_jobs": return Response.json({ jobs });
        case "complete_document_scan_attempt": {
          expect(args.p_observed_sha256_hex).toBe(digest);
          if (args.p_document_scan_job_id === lost.documentScanJobId) throw new TypeError("Synthetic settlement connection lost.");
          if (args.p_document_scan_job_id === mismatch.documentScanJobId) {
            return Response.json({ code: "23514", message: "SCAN_TARGET_MISMATCH", details: null, hint: null }, { status: 400 });
          }
          expect(args.p_document_scan_job_id).toBe(healthy.documentScanJobId);
          return Response.json({ status: "succeeded", uploadStatus: "clean" });
        }
        case "fail_document_scan_attempt": return Response.json({ status: "dead_letter" });
        default: throw new Error(`Unexpected synthetic RPC ${name}.`);
      }
    };
    const relayFetch = vi.fn(async (input: string, init: RequestInit) => {
      expect(input).toBe("https://scanner.example.com/scan");
      expect(new Headers(init.headers).get("x-crecy-sha256")).toBe(digest);
      return Response.json({ verdict: "clean", reference: "synthetic-verdict" });
    });
    vi.stubGlobal("fetch", relayFetch);
    const client = createClient(backendOrigin, "synthetic-scan-test-key", {
      global: { fetch: backendFetch }, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });

    const result = await runDocumentScanDispatch(client, { limit: jobs.length, workerRunId: "sdk-settlement-test", stallMinutes: 30 });

    expect(relayFetch).toHaveBeenCalledTimes(3);
    const claim = calls.find(({ name }) => name === "claim_document_scan_jobs")?.args.p_worker_run_id;
    expect(typeof claim).toBe("string");
    expect(calls.filter(({ name }) => name === "complete_document_scan_attempt").map(({ args }) =>
      [args.p_document_scan_job_id, args.p_worker_run_id])).toEqual(jobs.map(({ documentScanJobId }) => [documentScanJobId, claim]));
    expect(calls.filter(({ name }) => name === "fail_document_scan_attempt").map(({ args }) => args)).toEqual([{
      p_document_scan_job_id: mismatch.documentScanJobId, p_worker_run_id: claim,
      p_error_code: "SCAN_TARGET_MISMATCH", p_retryable: false,
    }]);
    expect(result).toMatchObject({ ok: true, summary: { claimed: 3, cleaned: 1, failed: 2, unsettled: 1 } });
  });

  it("reports 'not configured' rather than pretending to scan when no relay is set", async () => {
    delete process.env.CRECY_DOCUMENT_SCAN_RELAY_URL;
    delete process.env.CRECY_DOCUMENT_SCAN_RELAY_SECRET;
    const calls: Rpc[] = [];
    const result = await runDocumentScanDispatch(supabaseDouble([], calls), { limit: 3, workerRunId: "unconfigured-01", stallMinutes: 30 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(503);
    // Nothing was claimed, so nothing can be stranded.
    expect(calls).toHaveLength(0);
  });
});
