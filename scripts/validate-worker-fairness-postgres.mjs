import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const { values } = parseArgs({ options: {
  ticks: { type: "string", default: "48" },
  "backlog-ticks": { type: "string", default: "48" },
  "busy-arrival-delta": { type: "string", default: "1" },
  scanner: { type: "string", default: "relay" },
} });
const ticks = Number(values.ticks);
const backlogTicks = Number(values["backlog-ticks"]);
const busyArrivalDelta = Number(values["busy-arrival-delta"]);
assert.ok(Number.isInteger(ticks) && ticks >= 4 && ticks <= 200, "Enter 4–200 sustained ticks.");
assert.ok(Number.isInteger(backlogTicks) && backlogTicks >= 0 && backlogTicks <= 200, "Enter 0–200 backlog ticks.");
assert.ok(Number.isInteger(busyArrivalDelta) && busyArrivalDelta >= -1 && busyArrivalDelta <= 8, "Enter a busy arrival delta from -1 to 8.");
assert.ok(values.scanner === "relay" || values.scanner === "sandbox", "Choose relay or sandbox for the scan batch profile.");

const database = "crecy_worker_fairness";
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const runBudget = readFileSync(new URL("../src/lib/runtime/budget.ts", import.meta.url), "utf8");
const crons = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")).crons;
const checksum = createHash("sha256").update("Synthetic worker fairness document metadata").digest("hex");

function scheduledMinutes(route) {
  const schedule = crons.find(({ path }) => path === `/api/internal/cron/${route}`)?.schedule;
  const minutes = Number(schedule?.match(/^\*\/(\d+) \* \* \* \*$/)?.[1]);
  assert.ok(minutes > 0 && minutes <= 30 && 60 % minutes === 0, `Expected a regular minute cadence for ${route}.`);
  return minutes;
}

function workerBudget(name) {
  const slots = Number(runBudget.match(new RegExp(`^export const ${name} = (\\d+);$`, "m"))?.[1]);
  assert.ok(Number.isInteger(slots) && slots > 0, `Expected a positive checked-in worker budget for ${name}.`);
  return slots;
}

function summarize(numbers) {
  if (!numbers.length) return null;
  const values = [...numbers].sort((a, b) => a - b);
  const percentile = (fraction) => Number(values[Math.ceil(values.length * fraction) - 1].toFixed(2));
  return { p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) };
}

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const sql = (statement) => psql(database, statement, { script: true });
  const worker = (statement) => sql(`set statement_timeout='4s'; set role service_role; ${statement}`);
  const organizations = Object.fromEntries(["busy", "quiet"].map((label) => {
    const actor = randomUUID();
    sql(`insert into auth.users(id,email,email_confirmed_at) values(${quote(actor)},${quote(`${label}@fairness.example.invalid`)},now());`);
    const { organizationId } = JSON.parse(worker(`select public.create_organization_as_actor(${quote(actor)},${quote(`${label} fairness fixture`)},
      ${quote(`${label}-worker-fairness`)},'property_manager','US','en-US','America/New_York',
      'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${quote(randomUUID())});`));
    return [label, organizationId];
  }));

  const queues = [
    { name: "notifications", table: "notification_jobs", idKey: "notificationJobId", status: "sent",
      limit: workerBudget("NOTIFICATION_WORKER_BATCH_SIZE"),
      claim: (limit, key) => `claim_notification_jobs_v2('email',${limit},${quote(key)})`,
      settle: (job, key) => `complete_notification_attempt(${quote(job.notificationJobId)},${quote(key)},'synthetic_fixture',${quote(`receipt-${job.notificationJobId}`)})`,
      validReceipt: (receipt) => receipt.status === "sent" && !receipt.duplicate },
    { name: "document-scans", table: "document_scan_jobs", idKey: "documentScanJobId", status: "succeeded",
      limit: workerBudget(values.scanner === "sandbox" ? "SCAN_SANDBOX_WORKER_BATCH_SIZE" : "SCAN_WORKER_BATCH_SIZE"),
      claim: (limit, key) => `claim_document_scan_jobs(${limit},${quote(key)})`,
      settle: (job, key) => `complete_document_scan_attempt(${quote(job.documentScanJobId)},${quote(key)},'clean',
        ${quote(job.expectedSha256Hex)},'synthetic_fixture',${quote(`verdict-${job.documentScanJobId}`)})`,
      validReceipt: (receipt) => receipt.uploadStatus === "clean" && !receipt.duplicate },
  ];

  function qualify(queue) {
    const minutes = scheduledMinutes(queue.name);
    const tickMs = minutes * 60 * 1000;
    const epoch = Date.now() - (ticks + backlogTicks + 2) * tickMs;
    const pending = new Map();
    const served = { busy: [], quiet: [] };
    const enqueued = { busy: 0, quiet: 0 };
    const maxRunWithoutClaim = { busy: 0, quiet: 0 };
    const runWithoutClaim = { busy: 0, quiet: 0 };
    const initialBacklog = queue.limit * backlogTicks;
    const busyArrivalRate = queue.limit + busyArrivalDelta;
    const claimTimes = [];
    let tick = 0;

    function jobs(label, dueTick, quantity) {
      return Array.from({ length: quantity }, () => ({ id: randomUUID(), label, dueTick, org: organizations[label] }));
    }

    function seed(input) {
      if (!input.length) return;
      const values = input.map((job) => {
        // A quiet arrival follows the busy arrival in the same tick. Keep that ordering deterministic.
        const due = new Date(epoch + job.dueTick * tickMs + (job.label === "quiet" ? 1 : 0)).toISOString();
        return `(${quote(job.id)}::uuid,${quote(job.org)}::uuid,${quote(due)}::timestamptz)`;
      }).join(",");
      // Bulk seed otherwise canonical ready rows. Claims and settlements use the public guarded commands.
      if (queue.name === "notifications") {
        sql(`with arrivals(id,org,due) as (values ${values})
          insert into private.notification_jobs(id,organization_id,template_code,locale,channel,recipient_address,payload,available_at,created_at,idempotency_key)
          select id,org,'document_delivered','en-US','email','receipt@fairness.example.invalid','{}'::jsonb,due,due,id::text from arrivals;`);
      } else {
        sql(`with arrivals as materialized (select *,gen_random_uuid() document_id,gen_random_uuid() version_id
            from (values ${values}) input(job_id,org,due)),
          documents as (insert into public.documents(id,organization_id,document_type,title,created_at)
            select document_id,org,'notice','Synthetic worker fairness document',due from arrivals returning id),
          versions as (insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
              size_bytes,sha256_hex,original_filename,uploaded_at,upload_status)
            select a.version_id,a.org,a.document_id,1,'private-documents','fairness/'||a.job_id::text||'.pdf','application/pdf',
              128,${quote(checksum)},'fixture.pdf',a.due,'quarantined' from arrivals a join documents d on d.id=a.document_id
            returning id,storage_bucket,storage_path,sha256_hex)
          insert into private.document_scan_jobs(id,organization_id,document_version_id,storage_bucket,storage_path,expected_sha256_hex,available_at,created_at)
          select a.job_id,a.org,v.id,v.storage_bucket,v.storage_path,v.sha256_hex,a.due,a.due
          from arrivals a join versions v on v.id=a.version_id;`);
      }
      for (const job of input) {
        pending.set(job.id, job);
        enqueued[job.label] += 1;
      }
    }

    function claimAndSettle(phase) {
      const ready = new Set([...pending.values()].map((job) => job.label));
      const key = `fairness-${queue.name}-${tick}`;
      const start = performance.now();
      const batch = JSON.parse(worker(`select public.${queue.claim(queue.limit, key)};`));
      if (phase === "sustained") claimTimes.push(performance.now() - start);
      assert.equal(batch.claimed, batch.jobs.length);
      assert.equal(batch.claimed, Math.min(pending.size, queue.limit));
      const got = new Set();
      for (const job of batch.jobs) {
        const id = job[queue.idKey];
        const fixture = pending.get(id);
        assert.ok(fixture, `${queue.name} returned an unexpected or repeated job.`);
        assert.equal(job.organizationId, fixture.org);
        assert.equal(job.attempt, 1);
        got.add(fixture.label);
        served[fixture.label].push({ tick, dueTick: fixture.dueTick });
        pending.delete(id);
      }
      for (const label of ready) {
        runWithoutClaim[label] = got.has(label) ? 0 : runWithoutClaim[label] + 1;
        maxRunWithoutClaim[label] = Math.max(maxRunWithoutClaim[label], runWithoutClaim[label]);
      }
      const results = worker(batch.jobs.map((job) => `select public.${queue.settle(job, key)};`).join("\n"));
      const receipts = results ? results.split("\n").map((result) => JSON.parse(result)) : [];
      assert.equal(receipts.length, batch.claimed);
      assert.ok(receipts.every(queue.validReceipt));
      tick += 1;
    }

    seed(Array.from({ length: backlogTicks }, (_, index) => jobs("busy", index - backlogTicks, queue.limit)).flat());
    while (tick < ticks) {
      seed([...jobs("busy", tick, busyArrivalRate), ...jobs("quiet", tick, tick % 4 === 0 ? 1 : 0)]);
      claimAndSettle("sustained");
    }
    const claimedDuringLoad = Object.fromEntries(Object.entries(served).map(([label, claims]) => [label, claims.length]));
    const remainingAtCutoff = Object.fromEntries(Object.entries(enqueued).map(([label, count]) => [label, count - claimedDuringLoad[label]]));
    const sustainedGap = { ...maxRunWithoutClaim };

    const maximumDrainTicks = Math.ceil(pending.size / queue.limit);
    while (pending.size && tick < ticks + maximumDrainTicks) claimAndSettle("drain");
    assert.equal(pending.size, 0);
    assert.equal(Number(sql(`select count(*) from private.${queue.table} where status=${quote(queue.status)};`)), enqueued.busy + enqueued.quiet);
    if (queue.name === "document-scans") {
      assert.equal(Number(sql(`select count(*) from public.document_versions where upload_status='clean'
        and malware_scan_provider='synthetic_fixture';`)), enqueued.busy + enqueued.quiet);
    }

    const byWorkspace = Object.fromEntries(Object.entries(served).map(([label, claims]) => [label, {
      enqueued: enqueued[label], claimedDuringLoad: claimedDuringLoad[label], remainingAtCutoff: remainingAtCutoff[label],
      firstClaimTick: claims[0]?.tick ?? null,
      lastClaimTick: claims.at(-1)?.tick ?? null,
      maxConsecutiveReadyTicksWithoutClaimDuringLoad: sustainedGap[label],
      modeledLagMinutesThroughDrain: summarize(claims.map((item) => (item.tick - item.dueTick) * minutes)),
    }]));
    return { queue: queue.name, cadenceMinutes: minutes, batchLimit: queue.limit, initialBusyBacklog: initialBacklog,
      busyArrivalsPerTick: busyArrivalRate, quietArrivalEveryTicks: 4, drainTicks: tick - ticks,
      claimClientRoundTripMsDuringLoad: summarize(claimTimes), byWorkspace };
  }

  console.log(JSON.stringify({ postgres, migrations, sustainedTicks: ticks, scannerBatchProfile: values.scanner,
    evidence: "Native guarded claim and fenced settlement. Lag uses modeled enqueue and cron ticks.",
    exclusions: ["real cron execution", "provider latency and cost", "overlapping workers", "actual file bytes and scanning"],
    queues: queues.map(qualify) }, null, 2));
});
