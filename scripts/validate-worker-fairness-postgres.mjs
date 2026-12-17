import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { parseArgs } from "node:util";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const { values } = parseArgs({ options: {
  ticks: { type: "string", default: "48" },
  "backlog-ticks": { type: "string", default: "48" },
  "busy-arrival-delta": { type: "string", default: "1" },
  "quiet-workspaces": { type: "string", default: "1" },
  scanner: { type: "string", default: "relay" },
  selection: { type: "string", default: "fifo" },
  workers: { type: "string", default: "1" },
} });
const ticks = Number(values.ticks);
const backlogTicks = Number(values["backlog-ticks"]);
const busyArrivalDelta = Number(values["busy-arrival-delta"]);
const quietWorkspaceCount = Number(values["quiet-workspaces"]);
const workers = Number(values.workers);
assert.ok(Number.isInteger(ticks) && ticks >= 4 && ticks <= 200, "Enter 4–200 sustained ticks.");
assert.ok(Number.isInteger(backlogTicks) && backlogTicks >= 0 && backlogTicks <= 200, "Enter 0–200 backlog ticks.");
assert.ok(Number.isInteger(busyArrivalDelta) && busyArrivalDelta >= -1 && busyArrivalDelta <= 8, "Enter a busy arrival delta from -1 to 8.");
assert.ok(Number.isInteger(quietWorkspaceCount) && quietWorkspaceCount >= 1 && quietWorkspaceCount <= 24, "Enter 1–24 quiet workspaces.");
assert.ok(values.scanner === "relay" || values.scanner === "sandbox", "Choose relay or sandbox for the scan batch profile.");
assert.ok(values.selection === "fifo" || values.selection === "fair", "Choose fifo or fair worker selection.");
assert.ok(workers === 1 || workers === 2, "Choose one or two workers per tick.");
const fair = values.selection === "fair";
const quietArrivalEveryTicks = 4;
const quietWorkspaces = Array.from({ length: quietWorkspaceCount }, (_, index) => ({
  label: index === 0 ? "quiet" : `quiet-${index + 1}`,
  offset: index % quietArrivalEveryTicks,
}));
const workspaceLabels = ["busy", ...quietWorkspaces.map(({ label }) => label)];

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

await withLocalPostgres(async ({ connect, psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const sql = (statement) => psql(database, statement, { script: true });
  const worker = (statement) => sql(`set statement_timeout='4s'; set role service_role; ${statement}`);
  const claimContext = "begin; set local statement_timeout='4s'; set local role service_role;";
  const fairContext = `${claimContext} set local crecy.worker_fairness_test='on';`;
  const fairWorker = (statement) => sql(`${fairContext} ${statement} commit;`);
  const claimWorker = fair ? fairWorker : worker;
  const organizations = Object.fromEntries(workspaceLabels.map((label) => {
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
      claim: (limit, key) => `${fair ? "claim_local_fair_notification_jobs" : "claim_notification_jobs_v2"}('email',${limit},${quote(key)})`,
      settle: (job, key) => `complete_notification_attempt(${quote(job.notificationJobId)},${quote(key)},'synthetic_fixture',${quote(`receipt-${job.notificationJobId}`)})`,
      validReceipt: (receipt) => receipt.status === "sent" && !receipt.duplicate },
    { name: "document-scans", table: "document_scan_jobs", idKey: "documentScanJobId", status: "succeeded",
      limit: workerBudget(values.scanner === "sandbox" ? "SCAN_SANDBOX_WORKER_BATCH_SIZE" : "SCAN_WORKER_BATCH_SIZE"),
      claim: (limit, key) => `${fair ? "claim_local_fair_document_scan_jobs" : "claim_document_scan_jobs"}(${limit},${quote(key)})`,
      settle: (job, key) => `complete_document_scan_attempt(${quote(job.documentScanJobId)},${quote(key)},'clean',
        ${quote(job.expectedSha256Hex)},'synthetic_fixture',${quote(`verdict-${job.documentScanJobId}`)})`,
      validReceipt: (receipt) => receipt.uploadStatus === "clean" && !receipt.duplicate },
  ];

  function seedScans(values) {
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

  async function withOpenClaim(context, statement, inspect, finish = "rollback") {
    const connection = connect(database);
    let output = "";
    let errors = "";
    connection.stdout.on("data", (chunk) => { output += chunk; });
    connection.stderr.on("data", (chunk) => { errors += chunk; });
    connection.stdin.on("error", () => {});
    async function waitFor(marker) {
      for (let check = 0; check < 240; check += 1) {
        if (output.includes(marker)) return output.split(marker)[0].trim();
        if (connection.exitCode !== null) break;
        await pause(25);
      }
      throw new Error(`Claim transaction did not reach ${marker}. ${errors}`);
    }
    try {
      connection.stdin.write(`${context}\n${statement}\n\\echo claim_held\n`);
      const result = inspect(JSON.parse(await waitFor("claim_held")));
      connection.stdin.write(`${finish};\n\\echo transaction_finished\n`);
      await waitFor("transaction_finished");
      return result;
    } finally {
      connection.stdin.end("rollback;\n\\q\n");
    }
  }

  async function qualify(queue) {
    const minutes = scheduledMinutes(queue.name);
    const tickMs = minutes * 60 * 1000;
    const epoch = Date.now() - (ticks + backlogTicks + 2) * tickMs;
    const pending = new Map();
    const served = Object.fromEntries(workspaceLabels.map((label) => [label, []]));
    const enqueued = Object.fromEntries(workspaceLabels.map((label) => [label, 0]));
    const maxRunWithoutClaim = { ...enqueued };
    const runWithoutClaim = { ...enqueued };
    const capacity = queue.limit * workers;
    const initialBacklog = capacity * backlogTicks;
    const busyArrivalRate = capacity + busyArrivalDelta;
    const claimTimes = [];
    const databaseTimes = [];
    let overlappingTicks = 0;
    let tick = 0;

    function jobs(label, dueTick, quantity) {
      return Array.from({ length: quantity }, () => ({ id: randomUUID(), label, dueTick, org: organizations[label] }));
    }

    function seed(input) {
      if (!input.length) return;
      const values = input.map((job) => {
        // A quiet arrival follows the busy arrival in the same tick. Keep that ordering deterministic.
        const due = new Date(epoch + job.dueTick * tickMs + (job.label === "busy" ? 0 : 1)).toISOString();
        return `(${quote(job.id)}::uuid,${quote(job.org)}::uuid,${quote(due)}::timestamptz)`;
      }).join(",");
      // Bulk seed otherwise canonical ready rows. Claims and settlements use the public guarded commands.
      if (queue.name === "notifications") {
        sql(`with arrivals(id,org,due) as (values ${values})
          insert into private.notification_jobs(id,organization_id,template_code,locale,channel,recipient_address,payload,available_at,created_at,idempotency_key)
          select id,org,'document_delivered','en-US','email','receipt@fairness.example.invalid','{}'::jsonb,due,due,id::text from arrivals;`);
      } else {
        seedScans(values);
      }
      for (const job of input) {
        pending.set(job.id, job);
        enqueued[job.label] += 1;
      }
    }

    async function claimAndSettle(phase) {
      const ready = new Set([...pending.values()].map((job) => job.label));
      const key = `fairness-${queue.name}-${tick}`;
      const claim = (workerKey) => `with started as materialized (select clock_timestamp() as started_at),
        claimed as materialized (select started_at,public.${queue.claim(queue.limit, workerKey)} as batch from started)
        select jsonb_build_object('batch',batch,'backendPid',pg_backend_pid(),
          'elapsedMs',extract(epoch from clock_timestamp()-started_at)*1000) from claimed;`;
      const start = performance.now();
      function measured(result, workerKey, beganAt) {
        if (phase === "sustained") {
          claimTimes.push(performance.now() - beganAt);
          databaseTimes.push(result.elapsedMs);
        }
        return { ...result, workerKey };
      }
      let batches;
      if (workers === 1) {
        batches = [measured(JSON.parse(claimWorker(claim(key))), key, start)];
      } else {
        const secondKey = `${key}-parallel`;
        batches = await withOpenClaim(fair ? fairContext : claimContext, claim(key), (first) => {
          const firstResult = measured(first, key, start);
          const secondStart = performance.now();
          const second = measured(JSON.parse(claimWorker(claim(secondKey))), secondKey, secondStart);
          assert.ok(Number.isInteger(first.backendPid) && Number.isInteger(second.backendPid));
          assert.notEqual(first.backendPid, second.backendPid);
          assert.equal(sql(`select state='idle in transaction' from pg_stat_activity where pid=${first.backendPid};`), "t");
          if (phase === "sustained") overlappingTicks += 1;
          return [firstResult, second];
        }, "commit");
      }
      assert.equal(batches.reduce((total, { batch }) => total + batch.claimed, 0), Math.min(pending.size, capacity));
      const got = new Set();
      for (const { batch, workerKey } of batches) {
        assert.equal(batch.claimed, batch.jobs.length);
        assert.ok(batch.claimed <= queue.limit);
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
        if (!batch.claimed) continue;
        const results = worker(batch.jobs.map((job) => `select public.${queue.settle(job, workerKey)};`).join("\n"));
        const receipts = results.split("\n").map((result) => JSON.parse(result));
        assert.equal(receipts.length, batch.claimed);
        assert.ok(receipts.every(queue.validReceipt));
      }
      for (const label of ready) {
        runWithoutClaim[label] = got.has(label) ? 0 : runWithoutClaim[label] + 1;
        maxRunWithoutClaim[label] = Math.max(maxRunWithoutClaim[label], runWithoutClaim[label]);
      }
      tick += 1;
    }

    seed(Array.from({ length: backlogTicks }, (_, index) => jobs("busy", index - backlogTicks, capacity)).flat());
    while (tick < ticks) {
      const arrivingQuietWorkspaces = quietWorkspaces.filter(({ offset }) => tick % quietArrivalEveryTicks === offset);
      seed([...jobs("busy", tick, busyArrivalRate), ...arrivingQuietWorkspaces.flatMap(({ label }) => jobs(label, tick, 1))]);
      await claimAndSettle("sustained");
    }
    const claimedDuringLoad = Object.fromEntries(Object.entries(served).map(([label, claims]) => [label, claims.length]));
    const remainingAtCutoff = Object.fromEntries(Object.entries(enqueued).map(([label, count]) => [label, count - claimedDuringLoad[label]]));
    const sustainedGap = { ...maxRunWithoutClaim };
    if (fair && workers === 1) {
      // With one worker, any continuously ready workspace should be reached within one rotation.
      const maximumUnservedTicks = Math.ceil(workspaceLabels.length / queue.limit) - 1;
      for (const { label } of quietWorkspaces) {
        assert.ok(sustainedGap[label] <= maximumUnservedTicks, `${queue.name} exceeded one rotation for ${label}.`);
      }
    }

    const maximumDrainTicks = Math.ceil(pending.size / capacity);
    while (pending.size && tick < ticks + maximumDrainTicks) await claimAndSettle("drain");
    assert.equal(pending.size, 0);
    assert.equal(overlappingTicks, workers === 2 ? ticks : 0);
    const enqueuedTotal = Object.values(enqueued).reduce((sum, count) => sum + count, 0);
    assert.equal(Number(sql(`select count(*) from private.${queue.table} where status=${quote(queue.status)};`)), enqueuedTotal);
    if (queue.name === "document-scans") {
      assert.equal(Number(sql(`select count(*) from public.document_versions where upload_status='clean'
        and malware_scan_provider='synthetic_fixture';`)), enqueuedTotal);
    }

    const byWorkspace = Object.fromEntries(Object.entries(served).map(([label, claims]) => [label, {
      enqueued: enqueued[label], claimedDuringLoad: claimedDuringLoad[label], remainingAtCutoff: remainingAtCutoff[label],
      firstClaimTick: claims[0]?.tick ?? null,
      lastClaimTick: claims.at(-1)?.tick ?? null,
      maxConsecutiveReadyTicksWithoutClaimDuringLoad: sustainedGap[label],
      modeledLagMinutesThroughDrain: summarize(claims.map((item) => (item.tick - item.dueTick) * minutes)),
    }]));
    return { queue: queue.name, cadenceMinutes: minutes, batchLimit: queue.limit, aggregateTickCapacity: capacity, overlappingTicks,
      initialBusyBacklog: initialBacklog,
      busyArrivalsPerTick: busyArrivalRate, quietArrivalEveryTicks, drainTicks: tick - ticks,
      claimDatabaseMsDuringLoad: summarize(databaseTimes), claimClientRoundTripMsDuringLoad: summarize(claimTimes), byWorkspace };
  }

  async function testFairClaimSafety() {
    const { busy, quiet } = organizations;
    const localClaim = (call) => JSON.parse(fairWorker(`select public.${call};`));
    const normal = (call) => JSON.parse(worker(`select public.${call};`));
    const fairMail = (channel, limit, key) => `claim_local_fair_notification_jobs(${quote(channel)},${limit},${quote(key)})`;
    const fairScan = (limit, key) => `claim_local_fair_document_scan_jobs(${limit},${quote(key)})`;
    const localCalls = [fairMail("email", 1, "guarded-mail"), fairScan(1, "guarded-scan")];
    sql("create role fairness_gateway_fixture nologin; grant service_role to fairness_gateway_fixture;");
    for (const call of localCalls) {
      assert.throws(() => normal(call), /WORKER_FAIRNESS_LOCAL_ONLY/);
      assert.throws(() => sql(`begin; set local role authenticated; set local crecy.worker_fairness_test='on';
        select public.${call}; commit;`), /permission denied/);
      assert.throws(() => sql(`set session authorization fairness_gateway_fixture; ${fairContext} select public.${call}; commit;`),
        /WORKER_FAIRNESS_LOCAL_ONLY/);
    }
    assert.throws(() => localClaim(fairMail("email", 201, "oversized-mail")), /INVALID_NOTIFICATION_BATCH_SIZE/);
    assert.throws(() => localClaim(fairScan(101, "oversized-scan")), /INVALID_SCAN_BATCH_SIZE/);
    assert.throws(() => localClaim(fairMail("other", 1, "invalid-channel")), /INVALID_NOTIFICATION_CHANNEL/);

    function mail(org, channel, minutes, { recipient, template = "document_delivered" } = {}) {
      const id = randomUUID();
      sql(`insert into private.notification_jobs(id,organization_id,template_code,locale,channel,recipient_address,recipient_user_id,
          payload,available_at,idempotency_key)
        values(${quote(id)},${org ? quote(org) : "null"},${quote(template)},'en-US',${quote(channel)},'notice@fairness.example.invalid',
          ${recipient ? quote(recipient) : "null"},'{}'::jsonb,now()+make_interval(mins=>${minutes}),${quote(id)});`);
      return id;
    }
    function scan(org, minutes) {
      const id = randomUUID();
      seedScans(`(${quote(id)}::uuid,${quote(org)}::uuid,now()+make_interval(mins=>${minutes}))`);
      return id;
    }
    const turns = (lane) => Number(sql(`select count(*) from private.worker_fair_workspace_turns where lane=${quote(lane)};`));
    const settleMail = (job, key) => normal(queues[0].settle(job, key));
    const settleScan = (job, key) => normal(queues[1].settle(job, key));

    const fifoMail = [mail(busy, "in_app", -3), mail(busy, "in_app", -2), mail(quiet, "in_app", -1)];
    const fifoScan = [scan(busy, -3), scan(busy, -2), scan(quiet, -1)];
    const scanTurnsBeforeFifo = turns("document-scans");
    for (let index = 0; index < fifoMail.length; index += 1) {
      const key = `ordinary-worker-${index}`;
      const mailJob = JSON.parse(fairWorker(`select public.claim_notification_jobs_v2('in_app',1,${quote(key)});`)).jobs[0];
      const scanJob = JSON.parse(fairWorker(`select public.claim_document_scan_jobs(1,${quote(key)});`)).jobs[0];
      assert.equal(mailJob.notificationJobId, fifoMail[index]);
      assert.equal(scanJob.documentScanJobId, fifoScan[index]);
      settleMail(mailJob, key);
      settleScan(scanJob, key);
    }
    assert.equal(turns("notification:in_app"), 0);
    assert.equal(turns("document-scans"), scanTurnsBeforeFifo);

    const optOutUser = sql("select id from auth.users where email='quiet@fairness.example.invalid';");
    sql(`insert into public.notification_preferences(user_id,category,channel,enabled) values(${quote(optOutUser)},'documents','email',false);`);
    const optedOut = mail(quiet, "email", -8, { recipient: optOutUser });
    const revoked = mail(quiet, "email", -7, { recipient: optOutUser, template: "rental_agreement_co_lessee_requested" });
    const retryMailId = mail(quiet, "email", -6);
    const futureMail = mail(quiet, "email", 30);
    const emailTurnsBefore = turns("notification:email");
    const initialMail = localClaim(fairMail("email", 1, "initial-fair-mail"));
    assert.equal(initialMail.suppressed, 1);
    assert.equal(initialMail.jobs[0].notificationJobId, retryMailId);
    assert.equal(turns("notification:email"), emailTurnsBefore + 1);
    assert.equal(sql(`select last_error from private.notification_jobs where id=${quote(optedOut)};`), "RECIPIENT_OPTED_OUT");
    assert.equal(sql(`select last_error from private.notification_jobs where id=${quote(revoked)};`), "RECIPIENT_SCOPE_ENDED");
    assert.equal(normal(`fail_notification_attempt(${quote(retryMailId)},'initial-fair-mail','FIXTURE_RELAY_TIMEOUT',true)`).status, "queued");
    assert.equal(localClaim(fairMail("email", 1, "mail-during-backoff")).claimed, 0);
    sql(`update private.notification_jobs set available_at=now()-interval '1 minute' where id=${quote(retryMailId)};`);
    const retryMail = localClaim(fairMail("email", 1, "retry-fair-mail")).jobs[0];
    assert.equal(retryMail.attempt, 2);
    assert.throws(() => settleMail(retryMail, "initial-fair-mail"), /QUEUE_ATTEMPT_STALE/);
    assert.equal(settleMail(retryMail, "retry-fair-mail").status, "sent");
    assert.equal(settleMail(retryMail, "retry-fair-mail").duplicate, true);
    assert.equal(sql(`select status from private.notification_jobs where id=${quote(futureMail)};`), "queued");

    const systemMail = mail(null, "whatsapp", -3);
    const systemClaim = localClaim(fairMail("whatsapp", 1, "system-fair-mail")).jobs[0];
    assert.equal(systemClaim.notificationJobId, systemMail);
    assert.equal(systemClaim.organizationId, null);
    assert.equal(sql("select workspace_key from private.worker_fair_workspace_turns where lane='notification:whatsapp';"), "system");
    assert.equal(settleMail(systemClaim, "system-fair-mail").status, "sent");

    const mismatchedScan = scan(busy, -5);
    sql(`update private.document_scan_jobs set organization_id=${quote(quiet)} where id=${quote(mismatchedScan)};`);
    const retryScanId = scan(quiet, -3);
    const futureScan = scan(quiet, 30);
    const initialScan = localClaim(fairScan(1, "initial-fair-scan")).jobs[0];
    assert.equal(initialScan.documentScanJobId, retryScanId);
    assert.equal(initialScan.organizationId, quiet);
    assert.equal(normal(`fail_document_scan_attempt(${quote(retryScanId)},'initial-fair-scan','FIXTURE_SCANNER_TIMEOUT',true)`).status, "queued");
    assert.equal(localClaim(fairScan(1, "scan-during-backoff")).claimed, 0);
    sql(`update private.document_scan_jobs set available_at=now()-interval '1 minute' where id=${quote(retryScanId)};`);
    const retryScan = localClaim(fairScan(1, "retry-fair-scan")).jobs[0];
    assert.equal(retryScan.attempt, 2);
    assert.throws(() => settleScan(retryScan, "initial-fair-scan"), /QUEUE_ATTEMPT_STALE/);
    assert.equal(settleScan(retryScan, "retry-fair-scan").uploadStatus, "clean");
    assert.equal(settleScan(retryScan, "retry-fair-scan").duplicate, true);
    for (const job of [mismatchedScan, futureScan]) {
      assert.equal(sql(`select q.status||'/'||d.upload_status from private.document_scan_jobs q
        join public.document_versions d on d.id=q.document_version_id where q.id=${quote(job)};`), "queued/quarantined");
    }

    const withHeldClaim = (call, inspect) => withOpenClaim(fairContext, `select public.${call};`, ({ jobs }) => inspect(jobs[0]));

    const busyFirst = mail(busy, "sms", -4);
    const busySecond = mail(busy, "sms", -3);
    const quietNext = mail(quiet, "sms", -2);
    const pushFirst = mail(busy, "push", -4);
    const pushNext = mail(quiet, "push", -2);
    await withHeldClaim(fairMail("sms", 1, "held-fair-claim"), (first) => {
      assert.equal(first.notificationJobId, busyFirst);
      const second = localClaim(fairMail("sms", 1, "parallel-fair-claim")).jobs[0];
      assert.equal(second.notificationJobId, busySecond);
      assert.equal(second.organizationId, busy);
      assert.equal(turns("notification:sms"), 1);
      settleMail(second, "parallel-fair-claim");
      const push = localClaim(fairMail("push", 1, "first-push-claim")).jobs[0];
      assert.equal(push.notificationJobId, pushFirst);
      settleMail(push, "first-push-claim");
    });
    assert.equal(turns("notification:sms"), 1);
    assert.equal(sql(`select status from private.notification_jobs where id=${quote(busyFirst)};`), "queued");
    const next = localClaim(fairMail("sms", 1, "after-rollback-claim")).jobs[0];
    assert.equal(next.notificationJobId, quietNext);
    settleMail(next, "after-rollback-claim");
    const again = localClaim(fairMail("sms", 1, "reclaimed-fair-claim")).jobs[0];
    assert.equal(again.notificationJobId, busyFirst);
    assert.throws(() => settleMail(again, "held-fair-claim"), /QUEUE_ATTEMPT_STALE/);
    settleMail(again, "reclaimed-fair-claim");
    const pushAgain = localClaim(fairMail("push", 1, "second-push-claim")).jobs[0];
    assert.equal(pushAgain.notificationJobId, pushNext);
    settleMail(pushAgain, "second-push-claim");

    const scanFirst = scan(busy, -4);
    const scanSecond = scan(busy, -3);
    const scanTurnsBeforeOverlap = turns("document-scans");
    await withHeldClaim(fairScan(1, "held-fair-scan"), (first) => {
      assert.equal(first.documentScanJobId, scanFirst);
      const second = localClaim(fairScan(1, "parallel-fair-scan")).jobs[0];
      assert.equal(second.documentScanJobId, scanSecond);
      assert.equal(second.organizationId, busy);
      assert.equal(turns("document-scans"), scanTurnsBeforeOverlap + 1);
      settleScan(second, "parallel-fair-scan");
    });
    assert.equal(turns("document-scans"), scanTurnsBeforeOverlap + 1);
    const reclaimed = localClaim(fairScan(1, "reclaimed-fair-scan")).jobs[0];
    assert.equal(reclaimed.documentScanJobId, scanFirst);
    assert.throws(() => settleScan(reclaimed, "held-fair-scan"), /QUEUE_ATTEMPT_STALE/);
    settleScan(reclaimed, "reclaimed-fair-scan");
    return { localOnly: true, normalFifoCallsUnchanged: true, capacityGuards: true, exactScanScope: true,
      recipientGuards: true, systemNotifications: true, fencedRetries: true, independentChannels: true,
      overlappingDistinctNotificationAndScanClaims: true, rollbackDoesNotAdvance: true };
  }

  const results = [];
  for (const queue of queues) results.push(await qualify(queue));
  const safety = fair ? await testFairClaimSafety() : undefined;
  console.log(JSON.stringify({ postgres, migrations, sustainedTicks: ticks, quietWorkspaceCount, workers, scannerBatchProfile: values.scanner, selection: values.selection,
    evidence: "Native guarded claim and fenced settlement. Lag uses modeled enqueue and cron ticks.",
    exclusions: ["real cron execution", "provider latency and cost", ...(workers === 1 ? ["overlapping workers during sustained load"] : []), "actual file bytes and scanning"],
    queues: results, safety }, null, 2));
});
