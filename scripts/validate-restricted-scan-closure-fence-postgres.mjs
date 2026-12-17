import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { quote } from "./maintenance-postgres-fixture.mjs";
import { prepareRentalEvidencePostgresWorkspace, rentalEvidenceFixtureChecksum } from "./rental-evidence-postgres-fixture.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_restricted_scan_closure_fence";
const key = () => quote(randomUUID());

function openSession(connect, isolation = "read committed") {
  const child = connect(database);
  let output = "";
  let errors = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { errors += chunk; });
  child.stdin.on("error", () => {});
  const send = (sql) => child.stdin.write(`${sql}\n`);
  send(`begin isolation level ${isolation}; set local statement_timeout='12s'; select 'PID:'||pg_backend_pid();`);
  return {
    send,
    async result(pattern) {
      for (let attempt = 0; attempt < 220; attempt += 1) {
        const match = output.match(pattern);
        if (match) return match[1];
        if (child.exitCode !== null) break;
        await sleep(25);
      }
      throw new Error(`Expected ${pattern} from the disposable session. ${output} ${errors}`);
    },
    close() { child.stdin.end("rollback;\n\\q\n"); },
  };
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  psql("postgres", `create database ${database}`);
  const { selected } = schemaMigrationPlan();
  const index = selected.findIndex(({ version }) => version === "20261204022360");
  assert.ok(index > 0, "The restricted evidence admission fence migration is missing.");
  const baseline = replayCurrentSchema(psql, database, { phase: { expandThrough: selected[index - 1].version } });
  const run = (sql) => psql(database, sql, { script: true });
  const worker = (call) => JSON.parse(run(`set statement_timeout='1s'; set role service_role; select to_jsonb(public.${call});`) || "null");
  const counts = (workspace) => workspace.readiness().counts.queuedOrClaimedRentalEvidenceScans;
  const batchClaim = (runId, limit, file = "null") => `claim_rental_evidence_scan_batch(${runId},${limit},${file})`;
  const legacyClaim = (runId) => `claim_rental_evidence_scan(${runId})`;
  const settle = (runId, file) => worker(`settle_rental_evidence_scan(${runId},${file},'clean',${quote(rentalEvidenceFixtureChecksum)})`);
  const settleNow = (runId, file) => assert.equal(settle(runId, file), true);
  const expire = (file) => run(`update private.rental_application_evidence_files set claim_until=now()-interval '1 second' where id=${file};`);
  const fileState = (file) => JSON.parse(run(`select jsonb_build_object('status',status,'attempts',attempts,'claimId',claim_id)
    from private.rental_application_evidence_files where id=${file};`));

  function workspace(label) {
    const fixture = prepareRentalEvidencePostgresWorkspace(run, worker, label);
    const { asOwner, org } = fixture;
    const request = asOwner(`record_workspace_closure_action(${org},null,0,'request',${key()})`);
    const reviewed = asOwner(`record_workspace_closure_action(${org},${quote(request.caseId)},${request.caseVersion},'review',${key()})`);
    return {
      ...fixture,
      pause: `record_workspace_intake_action(${org},0,${quote(reviewed.caseId)},${reviewed.caseVersion},'pause',${key()},true)`,
    };
  }

  // Reproduce the original window at the exact predecessor schema. The
  // reference is returned inside the transaction; no scanner is run.
  const legacy = workspace("old-claim-window");
  const legacyPacket = legacy.seedPacket();
  const legacyFile = legacyPacket.file("quarantined");
  const legacyWorker = openSession(connect);
  try {
    legacyWorker.send(`set local role service_role; select 'JOB:'||(public.${batchClaim(key(), 1, legacyFile)}->0->>'id');`);
    assert.equal(quote(await legacyWorker.result(/JOB:([a-f0-9-]+)/)), legacyFile);
    legacyPacket.close();
    assert.equal(legacy.asOwner(legacy.pause).organizationStatus, "closing");
    assert.equal(counts(legacy), 0);
    legacyWorker.send("commit; select 'CLAIM:durable';");
    await legacyWorker.result(/CLAIM:(durable)/);
    assert.equal(counts(legacy), 1);
  } finally {
    legacyWorker.close();
  }
  expire(legacyFile);

  const recoveryDefinitions = () => JSON.parse(run(`select jsonb_object_agg(signature,pg_get_functiondef(signature::regprocedure))
    from unnest(array['public.settle_rental_evidence_scan(uuid,uuid,text,text)',
      'public.claim_rental_evidence_purge(uuid,integer)','public.complete_rental_evidence_purge(uuid,uuid)']) as routines(signature);`));
  const priorRecovery = recoveryDefinitions();
  run(selected[index].sql);
  assert.deepEqual(recoveryDefinitions(), priorRecovery);

  function ownerContext(owner) {
    return `set local role authenticated; set local request.jwt.claim.sub=${owner}; set local request.jwt.claim.aal='aal2';`;
  }
  async function assertWaiting(waiting, leader) {
    for (let attempt = 0; attempt < 125; attempt += 1) {
      if (run(`select ${leader}=any(pg_blocking_pids(${waiting}));`) === "t") return;
      await sleep(25);
    }
    throw new Error("The canonical pause must wait for the admitted workspace scan.");
  }

  const ahead = workspace("claim-first");
  const aheadPacket = ahead.seedPacket();
  const aheadFile = aheadPacket.file("quarantined");
  const aheadRun = key();
  const scanning = openSession(connect);
  const pausing = openSession(connect);
  try {
    const scanningPid = Number(await scanning.result(/PID:(\d+)/));
    const pausingPid = Number(await pausing.result(/PID:(\d+)/));
    scanning.send(`set local role service_role; select 'JOB:'||(public.${batchClaim(aheadRun, 1, aheadFile)}->0->>'id');`);
    assert.equal(quote(await scanning.result(/JOB:([a-f0-9-]+)/)), aheadFile);
    aheadPacket.close();
    pausing.send(`${ownerContext(ahead.owner)} select 'PAUSED:'||(public.${ahead.pause}->>'organizationStatus');`);
    await assertWaiting(pausingPid, scanningPid);
    // A second scanner already defers on the global admission try-lock.
    assert.deepEqual(worker(batchClaim(key(), 3)), []);
    scanning.send("commit;");
    assert.equal(await pausing.result(/PAUSED:(\w+)/), "closing");
    pausing.send(`select 'COUNT:'||(public.get_organization_closure_readiness(${ahead.org})->'counts'->>'queuedOrClaimedRentalEvidenceScans');`);
    assert.equal(Number(await pausing.result(/COUNT:(\d+)/)), 1);
    pausing.send("commit; select 'PAUSE:durable';");
    await pausing.result(/PAUSE:(durable)/);
  } finally {
    scanning.close();
    pausing.close();
  }
  assert.equal(settle(aheadRun, aheadFile), false);

  const first = workspace("pause-first");
  const firstPacket = first.seedPacket();
  const firstDue = firstPacket.file("quarantined");
  const firstExhausted = firstPacket.file("quarantined");
  const quiet = workspace("other-workspace");
  const quietPacket = quiet.seedPacket();
  const oldestQuiet = quietPacket.file("quarantined");
  const nextQuiet = quietPacket.file("quarantined");
  const lastQuiet = quietPacket.file("quarantined");
  run(`update private.rental_application_evidence_files set next_scan_at=now()-interval '4 hours' where id=${firstDue};
    update private.rental_application_evidence_files set next_scan_at=now()-interval '5 hours',attempts=4 where id=${firstExhausted};
    update private.rental_application_evidence_files set next_scan_at=now()-interval '3 hours' where id=${oldestQuiet};
    update private.rental_application_evidence_files set next_scan_at=now()-interval '2 hours' where id=${nextQuiet};
    update private.rental_application_evidence_files set next_scan_at=now()-interval '1 hour' where id=${lastQuiet};`);
  const oldestRun = key();
  const nextRun = key();
  const lastRun = key();
  const leadingPause = openSession(connect);
  try {
    leadingPause.send(`${ownerContext(first.owner)} select 'PAUSED:'||(public.${first.pause}->>'organizationStatus');`);
    assert.equal(await leadingPause.result(/PAUSED:(\w+)/), "closing");
    // The pause is uncommitted, so ordinary readers still see the workspace
    // open. The scanner must skip its locked marker without waiting.
    assert.deepEqual(worker(batchClaim(key(), 1, firstDue)), []);
    assert.deepEqual(worker(batchClaim(key(), 1, firstExhausted)), []);
    assert.equal(quote(worker(batchClaim(oldestRun, 1))[0].id), oldestQuiet);
    assert.equal(quote(worker(legacyClaim(nextRun)).id), nextQuiet);
    assert.deepEqual(worker(batchClaim(lastRun, 1, lastQuiet)), []);
    assert.deepEqual(fileState(firstDue), { status: "quarantined", attempts: 0, claimId: null });
    assert.deepEqual(fileState(firstExhausted), { status: "quarantined", attempts: 4, claimId: null });
    leadingPause.send("commit; select 'PAUSE:durable';");
    await leadingPause.result(/PAUSE:(durable)/);
  } finally {
    leadingPause.close();
  }
  assert.deepEqual(worker(batchClaim(key(), 1, firstDue)), []);
  assert.equal(settle(nextRun, oldestQuiet), false);
  assert.equal(settle(oldestRun, oldestQuiet), true);
  assert.equal(quote(worker(batchClaim(lastRun, 1, lastQuiet))[0].id), lastQuiet);
  expire(lastQuiet);
  const replacement = key();
  assert.equal(quote(worker(batchClaim(replacement, 1, lastQuiet))[0].id), lastQuiet);
  assert.deepEqual(fileState(lastQuiet), { status: "scanning", attempts: 2, claimId: replacement.slice(1, -1) });
  assert.equal(settle(lastRun, lastQuiet), false);
  settleNow(replacement, lastQuiet);
  settleNow(nextRun, nextQuiet);
  const quietExhausted = quietPacket.file("quarantined");
  run(`update private.rental_application_evidence_files set attempts=4 where id=${quietExhausted};`);
  assert.deepEqual(worker(batchClaim(key(), 1, quietExhausted)), []);
  assert.deepEqual(fileState(quietExhausted), { status: "rejected", attempts: 4, claimId: null });

  const staleWorkspace = workspace("stale-snapshot");
  const staleFile = staleWorkspace.seedPacket().file("quarantined");
  const stale = openSession(connect, "repeatable read");
  try {
    stale.send(`select 'OLD:'||allows_new_work from private.workspace_work_admission where organization_id=${staleWorkspace.org};`);
    assert.equal(await stale.result(/OLD:(true)/), "true");
    assert.equal(staleWorkspace.asOwner(staleWorkspace.pause).organizationStatus, "closing");
    stale.send(`set local role service_role; do $fixture$ begin
      perform public.${batchClaim(key(), 1, staleFile)};
      perform set_config('fixture.scan_error','unexpected success',true);
      exception when others then perform set_config('fixture.scan_error',sqlstate||':'||sqlerrm,true);
      end $fixture$; select 'STALE:'||current_setting('fixture.scan_error');`);
    assert.match(await stale.result(/STALE:([^\n]+)/), /^40001:could not serialize access due to concurrent update$/);
  } finally {
    stale.close();
  }
  assert.deepEqual(fileState(staleFile), { status: "quarantined", attempts: 0, claimId: null });
  assert.throws(() => quiet.asOwner(batchClaim(key(), 1, lastQuiet)), /permission denied/);
  console.log(JSON.stringify({ postgres, baseline, applied: selected[index].file,
    predecessorWindowReproduced: true, claimFirstVisible: true, pauseFirstUnrelatedFifoProgress: true,
    exactAndLegacySharedCap: true, expiredAttemptFenced: true, exhaustionPreserved: true,
    retainedSettlementPolicy: true, staleSnapshotRejected: true }));
});
