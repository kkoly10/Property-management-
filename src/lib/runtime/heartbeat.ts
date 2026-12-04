import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { RuntimeJob } from "./health";

export async function recordScheduledRun(
  supabase: SupabaseClient,
  job: RuntimeJob,
  run: (client: SupabaseClient) => Promise<Response>,
): Promise<Response> {
  const startedAt = new Date().toISOString();
  let status = 500;
  try {
    const response = await run(supabase);
    status = response.status;
    return response;
  } finally {
    const revision = process.env.VERCEL_GIT_COMMIT_SHA?.toLowerCase() ?? "";
    const deployment = process.env.VERCEL_DEPLOYMENT_ID ?? "";
    const deploymentRevision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision) ? revision : null;
    const deploymentId = /^dpl_[A-Za-z0-9]{8,80}$/.test(deployment) ? deployment : null;
    const heartbeat = {
      p_job: job,
      p_started_at: startedAt,
      p_status: status,
    };
    const write = deploymentRevision || deploymentId
      ? supabase.rpc("record_runtime_deployment_heartbeat", {
        ...heartbeat, p_deployment_revision: deploymentRevision, p_deployment_id: deploymentId,
      })
      : supabase.rpc("record_runtime_heartbeat", heartbeat);
    const { error } = await write.then(result => result, () => ({ error: { code: "HEARTBEAT_REQUEST_FAILED" } }));
    if (error) console.warn("Scheduled run heartbeat could not be recorded", { job, code: error.code });
  }
}
