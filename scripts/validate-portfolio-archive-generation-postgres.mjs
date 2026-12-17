import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_portfolio_archive_generation";
const hash = (text) => createHash("sha256").update(text).digest("hex");

function startRecorder(connect) {
  const child = connect(database);
  let output = "";
  let errors = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { errors += chunk; });
  child.stdin.on("error", () => {});
  const send = (statement) => child.stdin.write(`${statement}\n`);
  send("set role service_role; begin; set local statement_timeout='8s'; select 'PID:'||pg_backend_pid();");
  return {
    send,
    async until(pattern) {
      for (let attempt = 0; attempt < 290; attempt += 1) {
        const match = output.match(pattern);
        if (match) return match[1];
        if (child.exitCode !== null) break;
        await pause(25);
      }
      throw new Error(`Expected recorder response ${pattern}. ${output} ${errors}`);
    },
    close: () => child.stdin.end("rollback;\n\\q\n"),
  };
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const sql = (statement) => psql(database, statement, { script: true });
  const [org, foreign, owner, alternateOwner, outsider, document, version] = Array.from({ length: 7 }, () => quote(randomUUID()));
  sql(`insert into auth.users(id) values (${owner}),(${alternateOwner}),(${outsider});
    insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,status,created_by)
    values(${org},'Archive generation fixture',${org},'US','en-US','UTC','property_manager','closed',${owner}),
      (${foreign},'Different workspace fixture',${foreign},'US','en-US','UTC','property_manager','active',${outsider});
    insert into public.organization_memberships(organization_id,user_id,role_code,status)
    values(${org},${owner},'org_owner','active'),(${org},${alternateOwner},'org_owner','active'),(${foreign},${outsider},'org_owner','active');
    insert into public.documents(id,organization_id,document_type,title) values(${document},${org},'lease','Synthetic signed lease');
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
      size_bytes,sha256_hex,original_filename,upload_status)
    values(${version},${org},${document},1,'private-documents','synthetic/archive-proof.pdf','application/pdf',6,${quote(hash("sample"))},'sample.pdf','clean');`);
  const actor = (who, statement, aal = "aal2") => sql(`set role authenticated; set request.jwt.claim.sub=${who};
    set request.jwt.claim.aal=${quote(aal)}; ${statement}`);
  const service = (statement) => sql(`set role service_role; ${statement}`);
  const prepare = (includeOriginals, who = owner) => JSON.parse(actor(who, `select public.prepare_portfolio_export(${org},${includeOriginals});`));
  const authorize = (item, aal = "aal2", who = owner) => actor(who, `select public.authorize_portfolio_export_download(
    ${org},${quote(item.exportId)},${quote(item.snapshotSha256)});`, aal);
  const count = (item) => Object.values(JSON.parse(item.snapshotText).datasets).reduce((total, rows) => total + rows.length, 0);
  const record = (receipt, { workspace = org, user = owner, snapshot = receipt.snapshotSha256,
    manifest = hash(`manifest-${receipt.exportId}`), records = count(receipt), originals = receipt.files.length } = {}) =>
    `select public.record_portfolio_archive_generation(${workspace},${user},${quote(receipt.exportId)},${quote(snapshot)},
      ${quote(manifest)},${records},${originals})`;
  const events = (item) => sql(`select count(*) from audit.audit_events where organization_id=${org} and
    resource_id=${quote(item.exportId)} and action_code='portfolio_export.archive_generated';`);

  const original = prepare(true);
  assert.equal(hash(original.snapshotText), original.snapshotSha256);
  assert.equal(original.files.length, 1);
  assert.throws(() => authorize(original, "aal1"), /MFA_REQUIRED/);
  assert.equal(authorize(original), "t");
  assert.equal(events(original), "0");
  assert.throws(() => actor(owner, `${record(original)};`), /permission denied/);
  assert.throws(() => sql(`set role anon; ${record(original)};`), /permission denied/);
  assert.equal(service(`${record(original, { workspace: foreign })};`), "f");
  assert.equal(service(`${record(original, { user: outsider })};`), "f");
  assert.equal(service(`${record(original, { user: alternateOwner })};`), "f");
  assert.equal(service(`${record(original, { snapshot: hash("another snapshot") })};`), "f");
  assert.equal(service(`${record(original, { records: count(original) + 1 })};`), "f");
  assert.equal(service(`${record(original, { originals: 0 })};`), "f");
  assert.throws(() => service(`${record(original, { manifest: "not a digest" })};`), /PORTFOLIO_EXPORT_GENERATION_INVALID/);
  assert.throws(() => service(`${record(original, { records: 10001 })};`), /PORTFOLIO_EXPORT_GENERATION_INVALID/);
  assert.equal(events(original), "0");

  // Rejection after successful user authorization still prevents generation recording.
  sql(`update public.document_versions set upload_status='rejected' where id=${version};`);
  assert.equal(service(`${record(original)};`), "f");
  sql(`update public.document_versions set upload_status='clean' where id=${version};`);

  const leading = startRecorder(connect);
  const waiting = startRecorder(connect);
  try {
    const [leadPid, waitPid] = (await Promise.all([leading.until(/PID:(\d+)/), waiting.until(/PID:(\d+)/)])).map(Number);
    const command = record(original);
    leading.send(`${command.replace(/^select /, "select 'FIRST:'||")}::text;`);
    assert.equal(await leading.until(/FIRST:(true|false)/), "true");
    waiting.send(`${command.replace(/^select /, "select 'SECOND:'||")}::text;`);
    let blocked = false;
    for (let attempt = 0; attempt < 90 && !blocked; attempt += 1) {
      blocked = sql(`select ${leadPid}=any(pg_blocking_pids(${waitPid}));`) === "t";
      if (!blocked) await pause(25);
    }
    assert.ok(blocked, "Concurrent archive recording must wait before replay.");
    leading.send("commit;");
    assert.equal(await waiting.until(/SECOND:(true|false)/), "true");
    waiting.send("commit;");
  } finally {
    leading.close();
    waiting.close();
  }
  assert.equal(events(original), "1");
  assert.throws(() => service(`${record(original, { manifest: hash("different manifest") })};`), /PORTFOLIO_EXPORT_GENERATION_CONFLICT/);
  assert.deepEqual(JSON.parse(sql(`select a.after_data from audit.audit_events a join audit.audit_events p
    on p.id=(a.after_data->>'snapshotAuditId')::uuid and p.organization_id=a.organization_id and p.actor_user_id=a.actor_user_id
    and p.correlation_id=a.correlation_id and p.action_code='portfolio_export.snapshot_prepared'
    where a.resource_id=${quote(original.exportId)} and a.action_code='portfolio_export.archive_generated';`)), {
    snapshotAuditId: sql(`select id from audit.audit_events where resource_id=${quote(original.exportId)}
      and action_code='portfolio_export.snapshot_prepared';`),
    snapshotSha256: original.snapshotSha256, manifestSha256: hash(`manifest-${original.exportId}`),
    recordCount: count(original), originalCount: 1,
  });

  const dataOnly = prepare(false, alternateOwner);
  assert.equal(dataOnly.files.length, 0);
  assert.equal(authorize(dataOnly, "aal2", alternateOwner), "t");
  const bookkeeping = ["portfolio_export.snapshot_prepared", "portfolio_export.archive_generated"];
  assert.ok(JSON.parse(dataOnly.snapshotText).datasets.audit_history.every((event) => !bookkeeping.includes(event.action_code)));
  sql(`update public.organization_memberships set status='suspended' where organization_id=${org} and user_id=${alternateOwner};`);
  assert.throws(() => service(`${record(dataOnly, { user: alternateOwner })};`), /WORKSPACE_OWNER_REQUIRED/);
  assert.equal(events(dataOnly), "0");
  sql(`update public.organization_memberships set status='active' where organization_id=${org} and user_id=${alternateOwner};`);
  assert.equal(service(`${record(dataOnly, { user: alternateOwner })};`), "t");
  assert.equal(events(dataOnly), "1");

  function historicalPreparation(seconds) {
    const exportId = randomUUID();
    const snapshotAt = new Date(Date.now() - seconds * 1000).toISOString();
    const snapshotText = JSON.stringify({ ...JSON.parse(dataOnly.snapshotText), exportId, snapshotAt });
    const snapshotSha256 = hash(snapshotText);
    sql(`insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,
      resource_id,correlation_id,after_data,occurred_at) values(${org},${owner},'user','portfolio_export.snapshot_prepared',
      'portfolio_export',${quote(exportId)},${quote(exportId)},${quote(JSON.stringify({ recordCount: count(dataOnly),
        snapshotSha256, originalsRequested: false, versionIds: [] }))}::jsonb,${quote(snapshotAt)});`);
    return { exportId, snapshotText, snapshotSha256, files: [] };
  }
  const aged = historicalPreparation(65);
  assert.equal(authorize(aged), "t");
  assert.equal(service(`${record(aged)};`), "t");
  const expired = historicalPreparation(180);
  assert.equal(authorize(expired), "f");
  assert.equal(service(`${record(expired)};`), "f");
  assert.equal(sql(`select status from public.organizations where id=${org};`), "closed");
  process.stdout.write(`${JSON.stringify({ postgres, migrations, exactPreparation: true, archiveGenerationOnly: true,
    concurrentReplay: true, latestAuthority: true, originalVersionRecheck: true, historicalDownload: true,
    sameFreshnessAsAuthorization: true })}\n`);
});
