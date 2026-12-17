import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCHEDULED_HEARTBEAT_RPC_TIMEOUT_MS } from "./budget";
import { recordScheduledRun } from "./heartbeat";

function heartbeatClient() {
  const abortSignal = vi.fn().mockResolvedValue({ error: null });
  const rpc = vi.fn(() => ({ abortSignal }));
  return { client: { rpc } as unknown as SupabaseClient, rpc, abortSignal };
}

describe("scheduler heartbeat", () => {
  beforeEach(() => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");
    vi.stubEnv("VERCEL_DEPLOYMENT_ID", "");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("records an authenticated scheduler run even when there is nothing due", async () => {
    const { client, rpc, abortSignal } = heartbeatClient();
    const response = await recordScheduledRun(client, "recurring-charges",
      async () => Response.json({ zonesDue: 0 }));
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("record_runtime_heartbeat", {
      p_job: "recurring-charges", p_started_at: expect.any(String), p_status: 200,
    });
    expect(abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
  });

  it("preserves a worker exception and records the failed run", async () => {
    const { client, rpc } = heartbeatClient();
    await expect(recordScheduledRun(client, "document-scans", async () => {
      throw new Error("Worker unavailable");
    })).rejects.toThrow("Worker unavailable");
    expect(rpc).toHaveBeenCalledWith("record_runtime_heartbeat", {
      p_job: "document-scans", p_started_at: expect.any(String), p_status: 500,
    });
  });

  it("records validated server deployment metadata with the invocation result", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "A".repeat(40));
    vi.stubEnv("VERCEL_DEPLOYMENT_ID", "dpl_CrecyFixtureHeartbeat01");
    const { client, rpc } = heartbeatClient();
    await recordScheduledRun(client, "notifications", async () => Response.json({ claimed: 0 }));
    expect(rpc).toHaveBeenCalledWith("record_runtime_deployment_heartbeat", {
      p_job: "notifications", p_started_at: expect.any(String), p_status: 200,
      p_deployment_revision: "a".repeat(40), p_deployment_id: "dpl_CrecyFixtureHeartbeat01",
    });
  });

  it("uses the legacy heartbeat when system deployment metadata has an unknown shape", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "feature-name");
    vi.stubEnv("VERCEL_DEPLOYMENT_ID", "https://invalid.example");
    const { client, rpc } = heartbeatClient();
    await recordScheduledRun(client, "notifications", async () => Response.json({ claimed: 0 }));
    expect(rpc).toHaveBeenCalledWith("record_runtime_heartbeat", {
      p_job: "notifications", p_started_at: expect.any(String), p_status: 200,
    });
  });

  it("bounds a stalled heartbeat body through the installed RPC client and preserves the worker result", async () => {
    vi.useFakeTimers();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("Synthetic heartbeat deadline", "TimeoutError")), milliseconds);
      return controller.signal;
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const started = Promise.withResolvers<void>();
    const settle = vi.fn();
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (input, request) => {
      const url = input instanceof Request ? input.url : String(input);
      expect(new URL(url).pathname).toBe("/rest/v1/rpc/record_runtime_deployment_heartbeat");
      expect(request?.method).toBe("POST");
      expect(JSON.parse(String(request?.body))).toEqual({ p_job: "notifications", p_started_at: expect.any(String),
        p_status: 207, p_deployment_revision: "a".repeat(40), p_deployment_id: "dpl_CrecyFixtureHeartbeat01" });
      const signal = request?.signal;
      if (!signal) throw new Error("Heartbeat request did not include a deadline.");
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("nu"));
          signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
          started.resolve();
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    });
    const client = createClient("https://supabase.example.invalid", "synthetic-heartbeat-key", {
      global: { fetch }, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "a".repeat(40));
    vi.stubEnv("VERCEL_DEPLOYMENT_ID", "dpl_CrecyFixtureHeartbeat01");
    const outcome = Response.json({ sent: 1, failed: 1 }, { status: 207 });
    const pending = recordScheduledRun(client, "notifications", async () => outcome).then((response) => {
      settle();
      return response;
    });
    await started.promise;
    expect(timeout).toHaveBeenCalledWith(SCHEDULED_HEARTBEAT_RPC_TIMEOUT_MS);
    await vi.advanceTimersByTimeAsync(SCHEDULED_HEARTBEAT_RPC_TIMEOUT_MS - 1);
    expect(settle).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toBe(outcome);
    expect(fetch).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledExactlyOnceWith("Scheduled run heartbeat could not be confirmed", {
      job: "notifications", code: "HEARTBEAT_TIMEOUT",
    });
  });

  it("never replaces an original worker exception with a synchronous telemetry error", async () => {
    const cause = new Error("Synthetic worker exception");
    const rpc = vi.fn(() => { throw new Error("Synthetic telemetry adapter exception"); });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(recordScheduledRun({ rpc } as unknown as SupabaseClient, "operational-sweep", async () => {
      throw cause;
    })).rejects.toBe(cause);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("record_runtime_heartbeat", {
      p_job: "operational-sweep", p_started_at: expect.any(String), p_status: 500,
    });
    expect(warn).toHaveBeenCalledExactlyOnceWith("Scheduled run heartbeat could not be confirmed", {
      job: "operational-sweep", code: "HEARTBEAT_REQUEST_FAILED",
    });
  });
});
