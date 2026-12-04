import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RUNTIME_JOB_FRESHNESS_MINUTES, runtimeJobStatus } from "../src/lib/runtime/health.ts";
import { scheduledJobs } from "../src/lib/runtime/schedule.ts";

const deploymentIdPattern = /^dpl_[A-Za-z0-9]{8,80}$/;
const revisionPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const timestampPattern = /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.(\d{1,6}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const cadence = new Map(scheduledJobs.map(({ path, schedule }) => [path.split("/").at(-1), schedule]));
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function timestamp(value) {
  const match = typeof value === "string" ? timestampPattern.exec(value) : null;
  if (!match) return null;
  const [, date, clock, fraction = ""] = match;
  const calendar = new Date(`${date}T${clock}Z`);
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(calendar.valueOf()) || !calendar.toISOString().startsWith(`${date}T${clock}.`)
    || !Number.isFinite(milliseconds)) return null;
  // PostgreSQL timestamps carry six fractional digits. Keep their ordering even when two values
  // fall within the same JavaScript millisecond. The app's freshness classification uses ms.
  const micros = BigInt(milliseconds) * 1_000n + BigInt(fraction.padEnd(6, "0").slice(3));
  return { milliseconds, micros };
}

function identifierIssue(value, expected, pattern, label) {
  if (value == null) return `${label} is missing`;
  if (typeof value !== "string" || !pattern.test(value)) return `${label} is invalid`;
  if (value !== expected) return `${label} differs from the expected release`;
  return null;
}

function compareJob(job, heartbeat, expected, cutover, capture) {
  const schedule = cadence.get(job);
  if (!schedule) throw new Error(`The runtime freshness contract has no scheduled route for ${job}.`);
  const result = { job, schedule, freshnessMinutes: RUNTIME_JOB_FRESHNESS_MINUTES[job] };
  if (heartbeat == null) return { ...result, health: "No recent record", issues: ["Heartbeat is missing"] };
  if (!isRecord(heartbeat)) return { ...result, health: "Status unavailable", issues: ["Heartbeat is malformed"] };

  const { deploymentId, deploymentRevision, startedAt, finishedAt, status } = heartbeat;
  const issues = [
    identifierIssue(deploymentId, expected.deploymentId, deploymentIdPattern, "Deployment ID"),
    identifierIssue(deploymentRevision, expected.deploymentRevision, revisionPattern, "Deployment revision"),
  ].filter(Boolean);
  const started = timestamp(startedAt);
  const finished = timestamp(finishedAt);
  const validStatus = Number.isInteger(status) && status >= 200 && status <= 599;
  if (!started || !finished) {
    issues.push("Start and finish require valid timestamps with a time zone");
  } else {
    if (started.micros <= cutover.micros) issues.push("Invocation did not start after cutover");
    if (finished.micros < started.micros) issues.push("Invocation finished before it started");
    if (finished.micros > capture.micros) issues.push("Invocation finished after the snapshot was generated");
  }
  if (!validStatus) issues.push("HTTP status is invalid");
  const health = finished && validStatus ? runtimeJobStatus(job, { finishedAt, status }, capture.milliseconds) : "Status unavailable";
  if (finished && validStatus && health !== "On schedule") issues.push(health);

  return {
    ...result, health, issues,
    startedAt: started ? startedAt : null, finishedAt: finished ? finishedAt : null, status: validStatus ? status : null,
    deploymentId: typeof deploymentId === "string" && deploymentIdPattern.test(deploymentId) ? deploymentId : null,
    deploymentRevision: typeof deploymentRevision === "string" && revisionPattern.test(deploymentRevision) ? deploymentRevision : null,
  };
}

export function reconcileRuntimeHeartbeats(expected, observation) {
  if (!isRecord(expected)
    || typeof expected.deploymentId !== "string" || !deploymentIdPattern.test(expected.deploymentId)
    || typeof expected.deploymentRevision !== "string" || !revisionPattern.test(expected.deploymentRevision)) {
    throw new Error("Expected release needs a full deployment ID and lowercase Git revision.");
  }
  const cutover = timestamp(expected.cutoverAt);
  const capture = timestamp(observation?.generatedAt);
  if (!cutover) throw new Error("Expected release needs a valid cutoverAt timestamp with a time zone.");
  if (!capture || capture.micros <= cutover.micros) {
    throw new Error("Runtime observation needs a generatedAt timestamp after the cutover.");
  }
  const heartbeats = observation?.operations?.runtime?.heartbeats;
  if (!isRecord(heartbeats)) throw new Error("Runtime observation needs an operations.runtime.heartbeats object.");

  const jobNames = Object.keys(RUNTIME_JOB_FRESHNESS_MINUTES);
  if (cadence.size !== jobNames.length || cadence.size !== scheduledJobs.length) {
    throw new Error("The runtime freshness contract and scheduled routes differ.");
  }
  const jobs = jobNames.map((job) => compareJob(job, heartbeats[job], expected, cutover, capture));
  return {
    matchesExpectedRelease: jobs.every((job) => job.issues.length === 0),
    expectedRelease: { deploymentId: expected.deploymentId, deploymentRevision: expected.deploymentRevision, cutoverAt: expected.cutoverAt },
    generatedAt: observation.generatedAt,
    jobs,
  };
}

function readJson(file, label) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error(`Could not read the ${label} JSON file.`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 2) throw new Error("Use node scripts/reconcile-runtime-heartbeats.mjs <expected-release.json> <runtime-observation.json>.");
    const report = reconcileRuntimeHeartbeats(readJson(args[0], "expected release"), readJson(args[1], "runtime observation"));
    console.log(JSON.stringify(report, null, 2));
    if (!report.matchesExpectedRelease) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
