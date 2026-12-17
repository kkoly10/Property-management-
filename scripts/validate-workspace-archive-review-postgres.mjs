import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_workspace_archive_review";
const hash = (value) => createHash("sha256").update(value).digest("hex");

function transaction(connect, actor) {
  const child = connect(database);
  let output = "";
  let errors = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { errors += chunk; });
  child.stdin.on("error", () => {});
  const send = (statement) => child.stdin.write(`${statement}\n`);
  send(`set role authenticated; set request.jwt.claim.sub=${actor}; set request.jwt.claim.aal='aal2';
    begin; set local statement_timeout='10s'; select 'PID:'||pg_backend_pid();`);
  return {
    send,
    async until(pattern) {
      for (let attempt = 0; attempt < 340; attempt += 1) {
        const match = output.match(pattern);
        if (match) return match[1];
        if (child.exitCode !== null) break;
        await delay(25);
      }
      throw new Error(`Expected ${pattern} from PostgreSQL. ${output} ${errors}`);
    },
    close: () => child.stdin.end("rollback;\n\\q\n"),
  };
}

async function race(connect, sql, actor, first, second, expected) {
  const leading = transaction(connect, actor);
  const waiting = transaction(connect, actor);
  try {
    const [firstPid, secondPid] = (await Promise.all([leading.until(/PID:(\d+)/), waiting.until(/PID:(\d+)/)])).map(Number);
    leading.send(`select 'FIRST:'||public.${first}::text;`);
    const receipt = JSON.parse(await leading.until(/FIRST:(\{[^\n]+\})/));
    waiting.send(`do $race$ begin perform public.${second}; perform set_config('fixture.archive_result','success',true);
      exception when others then perform set_config('fixture.archive_result',sqlerrm,true); end; $race$;
      select 'SECOND:'||current_setting('fixture.archive_result');`);
    let blocked = false;
    for (let attempt = 0; attempt < 100 && !blocked; attempt += 1) {
      blocked = sql(`select ${firstPid}=any(pg_blocking_pids(${secondPid}));`) === "t";
      if (!blocked) await delay(25);
    }
    assert.ok(blocked, "The second command must wait for the workspace authority lock.");
    leading.send("commit;");
    assert.equal(await waiting.until(/SECOND:([^\n]+)/), expected);
    return receipt;
  } finally {
    leading.close();
    waiting.close();
  }
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const sql = (statement) => psql(database, statement, { script: true });
  const actor = (owner, statement, aal = "aal2") => sql(`set role authenticated; set request.jwt.claim.sub=${owner};
    set request.jwt.claim.aal=${quote(aal)}; ${statement}`);
  const command = (owner, call, aal) => JSON.parse(actor(owner, `select public.${call};`, aal) || "null");
  const [org, owner, otherOwner, foreign, outside] = Array.from({ length: 5 }, () => quote(randomUUID()));
  sql(`insert into auth.users(id) values(${owner}),(${otherOwner}),(${outside});
    insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,status,created_by)
    values(${org},'Archive review fixture',${org},'US','en-US','UTC','property_manager','active',${owner}),
      (${foreign},'Concurrent archive fixture',${foreign},'US','en-US','UTC','property_manager','active',${outside});
    insert into public.organization_memberships(organization_id,user_id,role_code,status)
    values(${org},${owner},'org_owner','active'),(${org},${otherOwner},'org_owner','active'),(${foreign},${outside},'org_owner','active');`);

  function beginReview(workspace, who) {
    const requested = command(who, `record_workspace_closure_action(${workspace},null,0,'request',${quote(randomUUID())})`);
    return command(who, `record_workspace_closure_action(${workspace},${quote(requested.caseId)},1,'review',${quote(randomUUID())})`);
  }
  const status = (workspace) => sql(`select status from public.organizations where id=${workspace};`);
  const pause = (workspace, who, review, priorVersion = 0) => command(who, `record_workspace_intake_action(${workspace},${priorVersion},
    ${quote(review.caseId)},${review.caseVersion},'pause',${quote(randomUUID())},true)`);
  const resume = (workspace, current) => `record_workspace_intake_action(${workspace},${current},null,null,'resume',${quote(randomUUID())},true)`;
  const prepare = (workspace, who) => command(who, `prepare_portfolio_export(${workspace},false)`);
  const audit = (workspace, item, action) => JSON.parse(sql(`select to_jsonb(a) from audit.audit_events a
    where a.organization_id=${workspace} and a.resource_id=${quote(item.exportId)} and a.action_code=${quote(action)};`) || "null");
  const archiveReview = (workspace, who, aal) => command(who, `get_workspace_archive_review(${workspace})`, aal);
  const findArchive = (workspace, who, exportId, aal) => command(who,
    `get_workspace_archive_review_candidate(${workspace},${exportId ? quote(exportId) : "null"})`, aal);
  const history = (workspace, who, before, limit = 25, aal) => command(who,
    `get_workspace_archive_review_history(${workspace},${before ? quote(before) : "null"},${limit})`, aal);
  const savedReadiness = (workspace, who, reviewId, aal) => command(who,
    `get_workspace_archive_review_readiness(${workspace},${quote(reviewId)})`, aal);
  const readinessTrace = (workspace) => sql(`select jsonb_build_array(
    (select count(*) from private.organization_closure_actions where organization_id=${workspace}),
    (select count(*) from private.workspace_archive_reviews where organization_id=${workspace}),
    (select count(*) from private.workspace_intake_actions where organization_id=${workspace}),
    (select count(*) from audit.audit_events where organization_id=${workspace}),
    (select count(*) from private.outbox_events where organization_id=${workspace}));`);
  function generate(workspace, who, snapshot) {
    assert.equal(actor(who, `select public.authorize_portfolio_export_download(${workspace},${quote(snapshot.exportId)},
      ${quote(snapshot.snapshotSha256)});`), "t");
    const manifest = hash(`synthetic manifest for ${snapshot.exportId}`);
    const count = Object.values(JSON.parse(snapshot.snapshotText).datasets).reduce((total, records) => total + records.length, 0);
    assert.equal(sql(`set role service_role; select public.record_portfolio_archive_generation(${workspace},${who},
      ${quote(snapshot.exportId)},${quote(snapshot.snapshotSha256)},${quote(manifest)},${count},0);`), "t");
    return { generation: audit(workspace, snapshot, "portfolio_export.archive_generated"), manifest };
  }
  const record = (workspace, context, archive, { operation = randomUUID(), manifest = archive.manifest, confirmed = true } = {}) =>
    `record_workspace_archive_review(${workspace},${quote(context.caseId)},${context.caseVersion},${context.intakeVersion},
      ${quote(archive.generation.id)},${quote(manifest)},${quote(operation)},${confirmed})`;

  const activeCase = beginReview(org, owner);
  const oldSnapshot = prepare(org, otherOwner);
  assert.equal(JSON.parse(oldSnapshot.snapshotText).datasets.organization[0].status, "active");
  assert.equal(audit(org, oldSnapshot, "portfolio_export.snapshot_prepared").after_data.archiveReviewContext, undefined);
  const paused = pause(org, owner, activeCase);
  assert.deepEqual(paused.action, "pause");
  const context = { caseId: activeCase.caseId, caseVersion: activeCase.caseVersion, intakeVersion: paused.version };
  const lateAssembly = generate(org, otherOwner, oldSnapshot);
  assert.ok(Date.parse(lateAssembly.generation.occurred_at) >= Date.parse(paused.recordedAt));
  assert.deepEqual(archiveReview(org, otherOwner).candidates, []);
  assert.throws(() => command(otherOwner, record(org, context, lateAssembly)), /WORKSPACE_ARCHIVE_UNAVAILABLE/);

  const snapshot = prepare(org, owner);
  const prepared = audit(org, snapshot, "portfolio_export.snapshot_prepared");
  assert.equal(JSON.parse(snapshot.snapshotText).datasets.organization[0].status, "closing");
  assert.deepEqual(Object.keys(snapshot).sort(), ["exportId", "files", "snapshotSha256", "snapshotText"]);
  assert.equal(hash(snapshot.snapshotText), snapshot.snapshotSha256);
  assert.ok(!snapshot.snapshotText.includes("archiveReviewContext"));
  assert.deepEqual(prepared.after_data.archiveReviewContext, context);
  assert.deepEqual(archiveReview(org, owner).candidates, []);
  const archive = generate(org, owner, snapshot);
  const candidate = archiveReview(org, owner).candidates[0];
  assert.deepEqual(candidate, { generationAuditId: archive.generation.id, exportId: snapshot.exportId,
    recordCount: prepared.after_data.recordCount, originalCount: 0, originalsRequested: false, generatedAt: archive.generation.occurred_at });
  assert.throws(() => archiveReview(org, owner, "aal1"), /MFA_REQUIRED/);
  assert.throws(() => archiveReview(org, outside), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => actor(owner, `set crecy.active_organization_id=${foreign}; select public.get_workspace_archive_review(${org});`),
    /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => sql(`set role anon; select public.get_workspace_archive_review(${org});`), /permission denied/);
  assert.throws(() => command(owner, record(org, context, archive), "aal1"), /MFA_REQUIRED/);
  assert.throws(() => command(otherOwner, record(org, context, archive)), /WORKSPACE_ARCHIVE_UNAVAILABLE/);
  assert.throws(() => command(owner, record(org, context, archive, { manifest: hash("another manifest") })), /WORKSPACE_ARCHIVE_CHECKSUM_MISMATCH/);
  assert.throws(() => command(owner, record(org, context, archive, { confirmed: false })), /INVALID_WORKSPACE_ARCHIVE_REVIEW/);

  // Model later generated archives so the original is older than the bounded selector. The
  // original below still uses the real preparation, authorization and generation commands.
  const newer = Array.from({ length: 12 }, () => {
    const [exportId, snapshotId, generationId] = Array.from({ length: 3 }, () => randomUUID());
    const snapshotSha256 = hash(exportId);
    return { exportId, rows: [
      [snapshotId, "snapshot_prepared", { snapshotSha256, archiveReviewContext: context, originalsRequested: false }],
      [generationId, "archive_generated", { snapshotAuditId: snapshotId, snapshotSha256, manifestSha256: hash(generationId), recordCount: 1, originalCount: 0 }],
    ].map(([id, action, data]) => `(${quote(id)},${org},${owner},'user','portfolio_export.${action}','portfolio_export',
      ${quote(exportId)},${quote(exportId)},now()+interval '1 second',${quote(JSON.stringify(data))}::jsonb)`) };
  });
  sql(`insert into audit.audit_events(id,organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,occurred_at,after_data)
    values ${newer.flatMap(({ rows }) => rows).join(",")};`);
  const auditCount = () => sql(`select count(*) from audit.audit_events where organization_id=${org};`);
  const beforeLookup = auditCount();
  const recent = archiveReview(org, owner).candidates;
  assert.equal(recent.length, 12);
  assert.ok(recent.every((item) => item.exportId !== snapshot.exportId));
  const exact = { organizationId: org.slice(1, -1), context, candidate };
  assert.deepEqual(findArchive(org, owner, snapshot.exportId), exact);
  assert.deepEqual(findArchive(org, otherOwner, snapshot.exportId), { ...exact, candidate: null });
  assert.deepEqual(findArchive(org, owner, randomUUID()), { ...exact, candidate: null });
  assert.deepEqual(findArchive(org, otherOwner, oldSnapshot.exportId), { ...exact, candidate: null });
  assert.throws(() => findArchive(org, owner, null, "aal1"), /MFA_REQUIRED/);
  assert.throws(() => findArchive(org, owner, null), /INVALID_WORKSPACE_ARCHIVE_REFERENCE/);
  assert.throws(() => findArchive(org, outside, snapshot.exportId), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => actor(owner, `set crecy.active_organization_id=${foreign};
    select public.get_workspace_archive_review_candidate(${org},${quote(snapshot.exportId)});`), /ORGANIZATION_SCOPE_DENIED/);
  for (const role of ["anon", "service_role"]) {
    assert.throws(() => sql(`set role ${role}; select public.get_workspace_archive_review_candidate(${org},${quote(snapshot.exportId)});`), /permission denied/);
  }
  assert.equal(auditCount(), beforeLookup);

  const operation = randomUUID();
  const action = record(org, context, archive, { operation });
  const receipt = await race(connect, sql, owner, action, action, "success");
  assert.deepEqual(command(owner, action), receipt);
  assert.equal(status(org), "closing");
  assert.throws(() => command(owner, record(org, context, archive)), /WORKSPACE_ARCHIVE_ALREADY_REVIEWED/);
  assert.throws(() => command(owner, record(org, context, archive, { operation, manifest: hash("changed attempt") })), /IDEMPOTENCY_CONFLICT/);
  assert.equal(sql(`select count(*) from audit.audit_events where resource_id=${quote(receipt.reviewId)}
    and action_code='workspace_archive.review_recorded' and correlation_id=${quote(operation)};`), "1");
  assert.equal(sql(`select snapshot_audit_id from private.workspace_archive_reviews where id=${quote(receipt.reviewId)};`), prepared.id);
  assert.deepEqual(archiveReview(org, owner).candidates, recent);
  assert.deepEqual(findArchive(org, owner, snapshot.exportId), { ...exact, candidate: null });
  assert.deepEqual(archiveReview(org, owner).reviews, [receipt]);
  assert.deepEqual(archiveReview(org, otherOwner).reviews, []);
  assert.deepEqual(history(org, owner), { organizationId: org.slice(1, -1), context, items: [receipt], nextId: null });
  const originalReadiness = JSON.parse(sql(`select readiness from private.organization_closure_actions a
    where a.organization_id=${org} and a.case_id=${quote(receipt.caseId)} and a.case_version=${receipt.caseVersion};`));
  const expectedReadiness = {
    organizationId: org.slice(1, -1), reviewId: receipt.reviewId, exportId: receipt.exportId,
    manifestSha256: receipt.manifestSha256, caseId: receipt.caseId, caseVersion: receipt.caseVersion,
    intakeVersion: receipt.intakeVersion, readiness: originalReadiness,
  };
  const beforeReadinessRead = readinessTrace(org);
  assert.deepEqual(savedReadiness(org, owner, receipt.reviewId), expectedReadiness);
  assert.equal(savedReadiness(org, otherOwner, receipt.reviewId), null);
  assert.equal(savedReadiness(foreign, outside, receipt.reviewId), null);
  assert.throws(() => savedReadiness(org, owner, receipt.reviewId, "aal1"), /MFA_REQUIRED/);
  assert.throws(() => actor(owner, `set crecy.active_organization_id=${foreign}; select public.get_workspace_archive_review_readiness(${org},${quote(receipt.reviewId)});`),
    /ORGANIZATION_SCOPE_DENIED/);
  assert.equal(readinessTrace(org), beforeReadinessRead);

  const refreshed = command(owner, `record_workspace_closure_action(${org},${quote(context.caseId)},${context.caseVersion},'review',${quote(randomUUID())})`);
  const refreshedContext = { ...context, caseVersion: refreshed.caseVersion };
  assert.deepEqual(archiveReview(org, owner).context, refreshedContext);
  assert.ok(refreshed.caseVersion > receipt.caseVersion);
  assert.deepEqual(savedReadiness(org, owner, receipt.reviewId), expectedReadiness);
  assert.deepEqual(findArchive(org, owner, newer[0].exportId), { ...exact, context: refreshedContext, candidate: null });
  assert.throws(() => command(owner, record(org, context, archive)), /WORKSPACE_ARCHIVE_REVIEW_VERSION_CONFLICT/);
  assert.throws(() => command(owner, record(org, refreshedContext, archive)), /WORKSPACE_ARCHIVE_UNAVAILABLE/);
  assert.deepEqual(command(owner, action), receipt);
  assert.equal(command(owner, resume(org, paused.version)).organizationStatus, "active");
  assert.equal(archiveReview(org, owner).context, null);
  assert.deepEqual(archiveReview(org, owner).reviews, [receipt]);
  const repaused = pause(org, owner, refreshed, paused.version + 1);
  assert.equal(repaused.version, paused.version + 2);
  assert.deepEqual(archiveReview(org, owner).candidates, []);
  assert.deepEqual(findArchive(org, owner, newer[0].exportId), {
    ...exact, context: { ...refreshedContext, intakeVersion: repaused.version }, candidate: null,
  });
  const canceled = command(owner, `record_workspace_closure_action(${org},${quote(context.caseId)},${refreshed.caseVersion},'cancel',${quote(randomUUID())})`);
  assert.equal(archiveReview(org, owner).context, null);
  assert.equal(status(org), "closing");
  assert.deepEqual(command(owner, action), receipt);
  assert.equal(command(owner, resume(org, repaused.version)).organizationStatus, "active");
  const nextCase = command(owner, `record_workspace_closure_action(${org},${quote(canceled.caseId)},${canceled.caseVersion},'request',${quote(randomUUID())})`);
  assert.notEqual(nextCase.caseId, receipt.caseId);
  const nextReview = command(owner, `record_workspace_closure_action(${org},${quote(nextCase.caseId)},${nextCase.caseVersion},'review',${quote(randomUUID())})`);
  assert.equal(command(owner, `get_workspace_closure_review(${org})`).case.caseId, nextReview.caseId);
  const afterNewCase = readinessTrace(org);
  assert.deepEqual(savedReadiness(org, owner, receipt.reviewId), expectedReadiness);
  assert.equal(savedReadiness(org, owner, randomUUID()), null);
  assert.equal(readinessTrace(org), afterNewCase);

  const outsideCase = beginReview(foreign, outside);
  const outsidePause = pause(foreign, outside, outsideCase);
  const outsideContext = { caseId: outsideCase.caseId, caseVersion: outsideCase.caseVersion, intakeVersion: outsidePause.version };
  const outsideArchive = generate(foreign, outside, prepare(foreign, outside));
  const outsideReview = record(foreign, outsideContext, outsideArchive);
  const resumedFirst = await race(connect, sql, outside, resume(foreign, outsidePause.version), outsideReview, "WORKSPACE_ARCHIVE_REVIEW_VERSION_CONFLICT");
  assert.equal(resumedFirst.organizationStatus, "active");
  assert.deepEqual(archiveReview(foreign, outside).reviews, []);
  assert.equal(sql(`select count(*) from private.workspace_archive_reviews where organization_id=${foreign};`), "0");

  function seedHistoricalReceipts(workspace, who, historicalContext, count) {
    // Populate enough tied historical records to cross both different register limits.
    // The first real receipt above still comes from the public prepare/generate/review flow.
    const tiedAt = "2020-01-01T01:00:00+00:00";
    const expected = Array.from({ length: count }, () => {
      const [reviewId, generationAuditId, exportId, snapshotId, operationId] = Array.from({ length: 5 }, () => randomUUID());
      return { reviewId, generationAuditId, exportId, snapshotId, operationId, manifestSha256: hash(exportId),
        recordedAt: tiedAt, ...historicalContext };
    });
    const audits = expected.flatMap((item) => [[item.snapshotId, "snapshot_prepared"], [item.generationAuditId, "archive_generated"]]
      .map(([id, code]) => `(${quote(id)},${workspace},${who},'user',${quote("portfolio_export." + code)},'portfolio_export',
        ${quote(item.exportId)},${quote(item.exportId)},${quote(tiedAt)})`));
    const reviews = expected.map((item) => `(${quote(item.reviewId)},${workspace},${who},${quote(item.caseId)},${item.caseVersion},${item.intakeVersion},
      ${quote(item.generationAuditId)},${quote(item.snapshotId)},${quote(item.exportId)},${quote(item.manifestSha256)},${quote(item.operationId)},${quote(tiedAt)})`);
    sql(`begin;
      insert into audit.audit_events(id,organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,occurred_at)
      values ${audits.join(",")};
      insert into private.workspace_archive_reviews(id,organization_id,actor_user_id,case_id,case_version,intake_version,generation_audit_id,
        snapshot_audit_id,export_id,manifest_sha256,operation_id,recorded_at) values ${reviews.join(",")};
      commit;`);
    return expected.map(({ reviewId, generationAuditId, exportId, manifestSha256, recordedAt, caseId, caseVersion, intakeVersion }) =>
      ({ reviewId, generationAuditId, exportId, manifestSha256, recordedAt, caseId, caseVersion, intakeVersion }))
      .sort((a, b) => b.reviewId.localeCompare(a.reviewId));
  }

  const older = seedHistoricalReceipts(org, owner, context, 27);
  const coOwner = seedHistoricalReceipts(org, otherOwner, context, 1)[0];
  const otherWorkspace = seedHistoricalReceipts(foreign, outside, outsideContext, 1)[0];
  const all = [receipt, ...older];
  const page = history(org, owner);
  assert.deepEqual(page, { organizationId: org.slice(1, -1), context: null, items: all.slice(0, 25), nextId: all[24].reviewId });
  assert.deepEqual(history(org, owner, page.nextId), { ...page, items: all.slice(25), nextId: null });
  assert.deepEqual(archiveReview(org, owner).reviews, all.slice(0, 12));
  assert.deepEqual(history(org, otherOwner).items, [coOwner]);
  assert.deepEqual(history(foreign, outside).items, [otherWorkspace]);
  assert.throws(() => history(org, owner, coOwner.reviewId), /ARCHIVE_REVIEW_HISTORY_CURSOR_UNAVAILABLE/);
  assert.throws(() => history(org, owner, otherWorkspace.reviewId), /ARCHIVE_REVIEW_HISTORY_CURSOR_UNAVAILABLE/);
  assert.throws(() => history(org, owner, null, 26), /INVALID_ARCHIVE_REVIEW_HISTORY_PAGE/);
  assert.throws(() => history(org, owner, null, 25, "aal1"), /MFA_REQUIRED/);
  assert.throws(() => history(org, outside), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => actor(owner, `set crecy.active_organization_id=${foreign}; select public.get_workspace_archive_review_history(${org});`),
    /ORGANIZATION_SCOPE_DENIED/);
  for (const role of ["anon", "service_role"]) {
    assert.throws(() => sql(`set role ${role}; select public.get_workspace_archive_review_history(${org});`), /permission denied/);
    assert.throws(() => sql(`set role ${role}; select public.get_workspace_archive_review_readiness(${org},${quote(receipt.reviewId)});`), /permission denied/);
  }
  assert.deepEqual(command(owner, action), receipt);
  sql(`update public.organization_memberships set status='revoked' where organization_id=${org} and user_id=${owner};`);
  assert.throws(() => history(org, owner), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => savedReadiness(org, owner, receipt.reviewId), /ORGANIZATION_SCOPE_DENIED/);
  assert.deepEqual(history(org, otherOwner).items, [coOwner]);

  process.stdout.write(`${JSON.stringify({ postgres, migrations, snapshotContext: true, staleAssemblyDenied: true, readAndWriteScope: true,
    checksumAcknowledged: true, exactReplay: true, historicalReceipt: true, historyPages: [25, 3], originatorBound: true, resumeRace: true,
    offListExactArchiveRecovered: true, exactSavedReadinessAfterLaterRevisionAndCase: true, readSideEffects: false })}\n`);
});
