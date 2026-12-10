import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const digest = (value) => createHash("sha256").update(value).digest("hex");
const workerContract = "20261122144145_retire_unfenced_queue_settlement.sql";
const retired = [
  "complete_notification_job(uuid,text,text)", "fail_notification_job(uuid,text,boolean)",
  "complete_document_scan(uuid,text,text,text,text)", "fail_document_scan(uuid,text,boolean)",
];
const fenced = [
  "complete_notification_attempt(uuid,text,text,text)", "fail_notification_attempt(uuid,text,text,boolean)",
  "complete_document_scan_attempt(uuid,text,text,text,text,text)", "fail_document_scan_attempt(uuid,text,text,boolean)",
];

function heldTransaction(connection) {
  let stdout = "";
  let stderr = "";
  let closed = false;
  connection.stdout.on("data", (chunk) => { stdout += chunk; });
  connection.stderr.on("data", (chunk) => { stderr += chunk; });
  connection.on("close", () => { closed = true; });
  connection.on("error", (error) => { stderr += error.message; closed = true; });
  connection.stdin.on("error", (error) => { stderr += error.message; });
  return {
    send(command) { connection.stdin.write(command + "\n"); },
    async waitFor(marker) {
      for (let attempt = 0; attempt < 150 && !closed; attempt += 1) {
        if (stdout.includes(marker)) return stdout.split(marker)[0].trim();
        await sleep(20);
      }
      throw new Error(`Claim session did not reach ${marker}. ${stderr}`);
    },
    close() { if (!closed) connection.stdin.end("rollback;\n\\q\n"); },
  };
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  const database = "crecy_worker_cutover";
  psql("postgres", `create database ${database}`);
  const run = (sql) => psql(database, sql, { script: true });
  const workerSql = (fn) => `set statement_timeout='3s'; set role service_role; select public.${fn};`;
  const worker = (fn) => JSON.parse(run(workerSql(fn)));
  const asActor = (actor, fn) => JSON.parse(run(`set role authenticated; set request.jwt.claim.sub=${quote(actor)};
    set request.jwt.claim.aal='aal2'; select public.${fn};`));
  const catalog = (routines, role = "service_role") => run(`select count(*) from unnest(array[${routines.map(quote).join(",")}]) f(signature)
    where has_function_privilege(${quote(role)},'public.'||f.signature,'execute');`);
  const actor = (name) => {
    const identity = { id: randomUUID(), email: `${name}@workers.example.invalid` };
    run(`insert into auth.users(id,email,email_confirmed_at) values(${quote(identity.id)},${quote(identity.email)},now());`);
    return identity;
  };
  const organization = (name) => {
    const owner = actor(`${name}-owner`);
    const result = worker(`create_organization_as_actor(${quote(owner.id)},${quote(name)},${quote(name)},
      'property_manager','US','en-US','America/New_York',
      'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${quote(randomUUID())})`);
    const id = quote(result.organizationId);
    const book = asActor(owner.id, `create_operating_entity_and_book(${id},${quote(name + " LLC")},${quote(name)},
      'US','company','USD','Worker fixture book',${quote(randomUUID())})`);
    const property = asActor(owner.id, `create_property(${id},${quote(book.operatingEntityId)},${quote(book.accountingBookId)},
      'US_NATIONAL',${quote(name + " property")},'multifamily','14 Worker Fixture Street',null,'Richmond','VA',
      '23220','US','America/New_York',${quote(randomUUID())})`);
    return {
      id: result.organizationId, propertyId: property.propertyId, owner: owner.id,
      operatingEntityId: book.operatingEntityId, bookId: book.accountingBookId,
    };
  };
  const enqueueMail = (org, label) => {
    const recipient = actor(label);
    const token = randomUUID();
    const hash = digest(token);
    const { invitationId } = asActor(org.owner, `invite_staff_member(${quote(org.id)},${quote(recipient.id)},${quote(recipient.email)},
      'read_only_auditor','{}'::uuid[],now(),null,false,'en-US',${quote(hash)},${quote(hash.slice(0, 10))},
      null,${quote(randomUUID())},${quote(token)},true)`);
    assert.equal(worker(`attach_invitation_auth_token(${quote(org.id)},'staff',${quote(invitationId)},
      ${quote(recipient.email)},${quote(digest(randomUUID()))})`).attached, true);
    const id = run(`select id from private.notification_jobs where idempotency_key=${quote(`staff-invitation:${invitationId}`)};`);
    assert.ok(id, "Staff invitation did not enqueue a notification.");
    return { id, invitationId, organizationId: org.id, recipientId: recipient.id, tokenHash: hash };
  };
  const enqueueScan = (org, label) => {
    const checksum = digest(`synthetic document for ${label}`);
    const grant = asActor(org.owner, `create_document_upload_grant(${quote(org.id)},'property',${quote(org.propertyId)},
      'notice',${quote(label)},'worker-fixture.pdf','application/pdf',64,${quote(randomUUID())})`);
    const document = worker(`finalize_document(${quote(org.owner)},${quote(grant.grantId)},${quote(checksum)},${quote(randomUUID())})`);
    const id = run(`select id from private.document_scan_jobs where document_version_id=${quote(document.versionId)};`);
    assert.ok(id, "Document finalization did not enqueue a scan.");
    return { id, documentId: document.documentId, versionId: document.versionId, checksum, organizationId: org.id };
  };
  const mailClaim = (limit, runId, legacy = false) =>
    `${legacy ? "claim_notification_jobs" : "claim_notification_jobs_v2"}('email',${limit},${quote(runId)})`;
  const scanClaim = (limit, runId) => `claim_document_scan_jobs(${limit},${quote(runId)})`;
  const staleMail = (id) => `fail_notification_attempt(${quote(id)},${quote("legacy-notification-run")},'TIMEOUT',true)`;
  const staleScan = (id) => `fail_document_scan_attempt(${quote(id)},${quote("legacy-scan-run")},'TIMEOUT',true)`;
  const mailComplete = (id, runId, receipt) =>
    `complete_notification_attempt(${quote(id)},${quote(runId)},'synthetic_fixture',${quote(receipt)})`;
  const scanComplete = (job, runId) =>
    `complete_document_scan_attempt(${quote(job.id)},${quote(runId)},'clean',${quote(job.checksum)},'synthetic_fixture','local-verdict')`;
  const versionStatus = (job) => run(`select upload_status from public.document_versions where id=${quote(job.versionId)};`);
  const makeDue = (table, id, minutes = 1) =>
    run(`update private.${table} set available_at=clock_timestamp()-make_interval(mins=>${minutes}) where id=${quote(id)};`);

  let cutover;
  const migrations = replayCurrentSchema(psql, database, {
    beforeContract(file) {
      if (file !== workerContract) return;
      assert.equal(catalog(retired), "4");
      assert.equal(catalog(fenced), "4");
      const first = organization("busy-workspace");
      const second = organization("quiet-workspace");
      const completedMail = enqueueMail(first, "drained-mail");
      const expiredMail = enqueueMail(second, "expired-mail");
      const completedScan = enqueueScan(first, "Drained scan");
      const expiredScan = enqueueScan(second, "Expired scan");

      const legacyMail = worker(mailClaim(2, "legacy-notification-run", true));
      assert.deepEqual(new Set(legacyMail.jobs.map((job) => job.notificationJobId)), new Set([completedMail.id, expiredMail.id]));
      const legacyScans = worker(scanClaim(2, "legacy-scan-run"));
      assert.deepEqual(new Set(legacyScans.jobs.map((job) => job.documentScanJobId)), new Set([completedScan.id, expiredScan.id]));
      assert.equal(worker(`complete_notification_job(${quote(completedMail.id)},'synthetic_fixture','legacy-receipt')`).status, "sent");
      assert.equal(worker(`complete_document_scan(${quote(completedScan.id)},'clean',${quote(completedScan.checksum)},
        'synthetic_fixture','legacy-verdict')`).uploadStatus, "clean");

      // Advance only the disposable claims' clock. The sweeps own the queue and version transitions.
      run(`update private.notification_jobs set claimed_at=now()-interval '31 minutes' where id=${quote(expiredMail.id)};
        update private.document_scan_jobs set claimed_at=now()-interval '31 minutes' where id=${quote(expiredScan.id)};`);
      assert.deepEqual(worker("requeue_stalled_notification_jobs(30)"), { requeued: 1, deadLettered: 0 });
      assert.deepEqual(worker("requeue_stalled_document_scans(30)"), { requeued: 1, deadLettered: 0, stallMinutes: 30 });
      assert.equal(versionStatus(expiredScan), "quarantined");
      assert.equal(run(`select (select count(*) from private.notification_jobs where status='processing') +
        (select count(*) from private.document_scan_jobs where status='scanning');`), "0", "Old workers still hold in-flight jobs.");
      cutover = { first, second, completedMail, completedScan, expiredMail, expiredScan };
    },
  });

  assert.ok(cutover, "The worker settlement contract was absent from the schema replay.");
  assert.equal(catalog(retired), "0");
  assert.equal(catalog(fenced), "4");
  assert.equal(catalog(fenced, "authenticated"), "0");
  const { first, second, completedMail, completedScan, expiredMail, expiredScan } = cutover;

  makeDue("notification_jobs", expiredMail.id);
  const mailAttempt = "current-notification-timeout";
  const recoveringMail = worker(mailClaim(1, mailAttempt)).jobs[0];
  assert.equal(recoveringMail.notificationJobId, expiredMail.id);
  assert.equal(recoveringMail.attempt, 2);
  assert.throws(() => worker(staleMail(expiredMail.id)), /QUEUE_ATTEMPT_STALE/);
  assert.equal(worker(`fail_notification_attempt(${quote(expiredMail.id)},${quote(mailAttempt)},'RELAY_TIMEOUT',true)`).status, "queued");
  assert.equal(worker(mailClaim(1, "current-before-backoff")).claimed, 0);
  makeDue("notification_jobs", expiredMail.id);
  const mailRetry = "current-notification-retry";
  assert.equal(worker(mailClaim(1, mailRetry)).jobs[0].attempt, 3);
  assert.throws(() => worker(mailComplete(expiredMail.id, mailRetry, "")), /NOTIFICATION_RECEIPT_REQUIRED/);
  assert.throws(() => worker(mailComplete(expiredMail.id, mailAttempt, "late-local-receipt")), /QUEUE_ATTEMPT_STALE/);
  assert.equal(worker(mailComplete(expiredMail.id, mailRetry, "current-local-receipt")).duplicate, false);
  assert.equal(worker(mailComplete(expiredMail.id, mailRetry, "current-local-receipt")).duplicate, true);
  const workspace = asActor(second.owner, `get_staff_management_workspace(${quote(second.id)})`);
  assert.equal(workspace.invitations.find((invite) => invite.invitationId === expiredMail.invitationId)?.deliveryState, "sent");
  assert.equal(run(`select count(*) from private.notification_deliveries where notification_job_id=${quote(expiredMail.id)}
    and status='accepted' and provider_message_id='current-local-receipt';`), "1");
  assert.equal(run(`select not (payload ?| array['invitationToken','authTokenHash']) from private.notification_jobs
    where id=${quote(expiredMail.id)};`), "t");

  const scanMaxAttempts = Number(run(`select max_attempts from private.document_scan_jobs where id=${quote(expiredScan.id)};`));
  assert.ok(scanMaxAttempts > 2, "Expected a scan retry budget after the stale claim.");
  for (let attempt = 2; attempt <= scanMaxAttempts; attempt += 1) {
    makeDue("document_scan_jobs", expiredScan.id);
    const runId = `current-scan-timeout-${attempt}`;
    const scan = worker(scanClaim(1, runId)).jobs[0];
    assert.equal(scan.documentScanJobId, expiredScan.id);
    assert.equal(scan.attempt, attempt);
    assert.throws(() => worker(staleScan(expiredScan.id)), /QUEUE_ATTEMPT_STALE/);
    const failed = worker(`fail_document_scan_attempt(${quote(expiredScan.id)},${quote(runId)},'SCANNER_TIMEOUT',true)`);
    assert.equal(failed.status, attempt === scanMaxAttempts ? "dead_letter" : "queued");
    assert.equal(versionStatus(expiredScan), "quarantined");
  }
  assert.equal(worker(scanClaim(1, "before-operator-retry")).claimed, 0);
  const support = actor("runtime-support");
  run(`insert into private.platform_actors(user_id,platform_role,status,display_name)
    values(${quote(support.id)},'support_agent','active','Worker fixture support');`);
  const session = asActor(support.id, `start_support_session(${quote(second.id)},'Review synthetic scanner timeout',15,${quote(randomUUID())})`);
  const diagnostics = () => asActor(support.id, `support_get_runtime_diagnostics(${quote(second.id)},20)`);
  const degraded = diagnostics();
  assert.equal(degraded.counts.deadLetterScans, 1);
  const stalled = degraded.documentScans.find((job) => job.documentScanJobId === expiredScan.id);
  assert.equal(stalled?.state, "dead_letter");
  assert.ok(!degraded.documentScans.some((job) => job.documentScanJobId === completedScan.id));

  const { recipientId: reader, tokenHash } = expiredMail;
  assert.equal(asActor(reader, `accept_staff_invitation(${quote(tokenHash)})`).status, "active");
  const registerPage = (who, { exact = expiredScan.documentId, view = "all", org = second.id } = {}) =>
    asActor(who, `get_operator_document_register_page(${quote(org)},${quote(view)},null,${exact ? quote(exact) : "null"},25)`);
  const failure = { reasonCode: "SCANNER_TIMEOUT", retryJobId: expiredScan.id };
  const exactRow = registerPage(second.owner).items[0];
  assert.equal(exactRow.versionId, expiredScan.versionId);
  assert.equal(exactRow.uploadStatus, "quarantined");
  assert.deepEqual(exactRow.scanFailure, failure);
  const pendingPage = registerPage(second.owner, { exact: null, view: "pending" });
  assert.equal(pendingPage.summary.pending, 1);
  assert.deepEqual(pendingPage.items[0].scanFailure, failure);
  assert.deepEqual(registerPage(reader).items[0].scanFailure, { ...failure, retryJobId: null });
  assert.throws(() => registerPage(first.owner), /ORGANIZATION_SCOPE_DENIED/);

  const otherProperty = asActor(second.owner, `create_property(${quote(second.id)},${quote(second.operatingEntityId)},${quote(second.bookId)},
    'US_NATIONAL','Separate work order property','multifamily','18 Worker Fixture Street',null,'Richmond','VA',
    '23220','US','America/New_York',${quote(randomUUID())})`).propertyId;
  const otherManager = actor("different-property-manager");
  // This scoped control needs membership only. It must not seed a fifth notification job.
  run(`with membership as (
    insert into public.organization_memberships(organization_id,user_id,role_code,status)
    values(${quote(second.id)},${quote(otherManager.id)},'property_manager','active') returning id
  ) insert into public.membership_property_scopes(organization_id,membership_id,property_id)
    select ${quote(second.id)},id,${quote(otherProperty)} from membership;`);
  assert.deepEqual(registerPage(otherManager.id).items, []);

  const operationId = quote(randomUUID());
  const reason = "'Synthetic scanner relay recovered'";
  const retry = (selectedVersion = expiredScan.versionId) => `retry_exact_operator_document_scan(
    ${quote(second.id)},${quote(selectedVersion)},${quote(expiredScan.id)},${reason},${operationId})`;
  for (const unauthorized of [reader, otherManager.id]) {
    assert.throws(() => asActor(unauthorized, retry()), /DOCUMENT_SCAN_RETRY_TARGET_UNAVAILABLE/);
  }
  assert.throws(() => asActor(first.owner, retry()), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => asActor(second.owner, retry(randomUUID())), /DOCUMENT_SCAN_RETRY_TARGET_UNAVAILABLE/);
  assert.deepEqual(registerPage(second.owner).items[0].scanFailure, failure);
  assert.equal(run(`select count(*) from audit.audit_events where action_code='document.scanRetried'
    and resource_id=${quote(expiredScan.versionId)};`), "0");

  const reopened = asActor(second.owner, retry());
  assert.equal(reopened.status, "queued");
  assert.equal(reopened.uploadStatus, "quarantined");
  assert.equal(reopened.documentScanJobId, expiredScan.id);
  assert.equal(reopened.documentVersionId, expiredScan.versionId);
  assert.deepEqual(asActor(second.owner, retry()), reopened);
  assert.deepEqual(asActor(second.owner, `retry_document_scan(${quote(second.id)},${quote(expiredScan.id)},${reason},${operationId})`), reopened);
  assert.equal(registerPage(second.owner).items[0].scanFailure, null);
  assert.equal(registerPage(second.owner).items[0].uploadStatus, "quarantined");
  assert.equal(run(`select count(*) from audit.audit_events where action_code='document.scanRetried'
    and resource_id=${quote(expiredScan.versionId)} and reason=${reason};`), "1");
  const resumedScan = "current-scan-recovered";
  const reclaimed = worker(scanClaim(1, resumedScan)).jobs[0];
  assert.equal(reclaimed.documentScanJobId, expiredScan.id);
  assert.equal(reclaimed.attempt, 1);
  assert.throws(() => worker(staleScan(expiredScan.id)), /QUEUE_ATTEMPT_STALE/);
  assert.equal(worker(scanComplete(expiredScan, resumedScan)).uploadStatus, "clean");
  assert.equal(worker(scanComplete(expiredScan, resumedScan)).duplicate, true);
  assert.equal(registerPage(second.owner).items[0].uploadStatus, "clean");
  assert.deepEqual(asActor(second.owner, retry()), reopened);
  assert.equal(diagnostics().counts.deadLetterScans, 0);
  assert.equal(asActor(support.id, `end_support_session(${quote(second.id)},${quote(session.supportSessionId)},
    'ended',${quote(randomUUID())})`).status, "ended");

  async function proveDisjointClaims(queue, claim, firstJob, secondJob, idKey) {
    makeDue(queue, firstJob.id, 2);
    makeDue(queue, secondJob.id);
    const firstWorker = heldTransaction(connect(database));
    try {
      firstWorker.send(`begin; ${workerSql(claim(1, `${queue}-contended-first`))}\n\\echo first_claim_held`);
      const left = JSON.parse(await firstWorker.waitFor("first_claim_held")).jobs[0];
      assert.equal(left[idKey], firstJob.id);
      assert.equal(left.organizationId, firstJob.organizationId);
      const right = worker(claim(1, `${queue}-contended-second`)).jobs[0];
      assert.equal(right[idKey], secondJob.id);
      assert.equal(right.organizationId, secondJob.organizationId);
      assert.equal(run(`select status from private.${queue} where id=${quote(firstJob.id)};`), "queued",
        "The second worker must finish while the first claim is still uncommitted.");
      firstWorker.send("commit;\n\\echo first_claim_committed");
      await firstWorker.waitFor("first_claim_committed");
      assert.equal(worker(claim(1, `${queue}-contended-empty`)).claimed, 0);
    } finally {
      firstWorker.close();
    }
  }

  const firstMail = enqueueMail(first, "parallel-first-mail");
  const secondMail = enqueueMail(second, "parallel-second-mail");
  await proveDisjointClaims("notification_jobs", mailClaim, firstMail, secondMail, "notificationJobId");
  assert.equal(worker(mailComplete(firstMail.id, "notification_jobs-contended-first", "parallel-first-receipt")).status, "sent");
  assert.equal(worker(mailComplete(secondMail.id, "notification_jobs-contended-second", "parallel-second-receipt")).status, "sent");
  const firstScan = enqueueScan(first, "Parallel first scan");
  const secondScan = enqueueScan(second, "Parallel second scan");
  assert.throws(() => asActor(second.owner, retry(secondScan.versionId)), /DOCUMENT_SCAN_RETRY_TARGET_UNAVAILABLE/);
  await proveDisjointClaims("document_scan_jobs", scanClaim, firstScan, secondScan, "documentScanJobId");
  assert.equal(worker(scanComplete(firstScan, "document_scan_jobs-contended-first")).uploadStatus, "clean");
  assert.equal(worker(scanComplete(secondScan, "document_scan_jobs-contended-second")).uploadStatus, "clean");

  const revision = "a".repeat(40);
  const deployment = "dpl_CrecyFixtureHeartbeat01";
  const started = run("select now()::text;");
  const invocation = `record_runtime_deployment_heartbeat('document-scans',${quote(started)},200,${quote(revision)},${quote(deployment)})`;
  assert.throws(() => asActor(first.owner, invocation), /permission denied/);
  run(`set role service_role;
    select public.${invocation};
    select public.record_runtime_heartbeat('document-scans',${quote(started)}::timestamptz-interval '1 minute',503);
    select public.record_runtime_heartbeat('document-scans',${quote(started)},503);`);
  assert.equal(run("select status from private.runtime_heartbeats where job='document-scans';"), "200");
  const admin = actor("runtime-platform-admin");
  run(`insert into private.platform_actors(user_id,platform_role,status,display_name)
    values(${quote(admin.id)},'platform_admin','active','Fixture platform administrator');`);
  const readHeartbeat = () => {
    const snapshot = asActor(admin.id, "platform_business_overview_with_runtime()");
    const heartbeat = snapshot.operations.runtime.heartbeats["document-scans"];
    assert.ok(Date.parse(snapshot.generatedAt) >= Date.parse(heartbeat.finishedAt));
    return heartbeat;
  };
  assert.equal(readHeartbeat().deploymentRevision, revision);
  assert.equal(readHeartbeat().deploymentId, deployment);
  assert.throws(() => asActor(first.owner, "platform_business_overview_with_runtime()"), /NOT_PLATFORM_ADMIN/);
  run(`set role service_role;
    select public.record_runtime_heartbeat('document-scans',${quote(started)}::timestamptz+interval '1 millisecond',200);`);
  assert.equal(readHeartbeat().deploymentRevision, null);
  assert.equal(readHeartbeat().deploymentId, null);
  assert.equal(run(`select count(*) from private.notification_deliveries where notification_job_id=${quote(completedMail.id)}
    and status='accepted';`), "1");
  assert.equal(run("select count(*) from private.notification_jobs where status='sent';"), "4");
  assert.equal(run("select count(*) from private.document_scan_jobs where status='succeeded';"), "4");
  assert.equal(run(`select (select count(*) from private.notification_jobs where status in ('queued','processing')) +
    (select count(*) from private.document_scan_jobs where status in ('queued','scanning'));`), "0");

  console.log(JSON.stringify({
    postgres, migrations, workerContract, organizations: 2, retiredWorkerGrants: 4, legacyClaimsDrained: 4,
    notificationsSettled: 4, scansSettled: 4, scanTimeoutsBeforeRecovery: scanMaxAttempts - 1,
    disjointClaimRaces: 2, finalPendingJobs: 0, newerHeartbeatPreserved: true, deploymentHeartbeatScoped: true,
    legacyHeartbeatClearsOldDeployment: true, exactOperatorScanRecovery: true,
    scannerReadOnlyAndWrongPropertyDenied: true, retryAuditEvents: 1,
  }, null, 2));
});
