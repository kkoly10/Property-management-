import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_owner_portal_remittance_history";
const remittanceHistoryVersion = "20261210194038";
const key = () => quote(randomUUID());
const nullable = (value) => value === null ? "null" : quote(value);

await withLocalPostgres(async ({ psql, postgres }) => {
  assert.equal(psql("postgres", "show listen_addresses"), "");
  psql("postgres", `create database ${database}`);
  const { counts, sha256, selected } = schemaMigrationPlan({ expandThrough: remittanceHistoryVersion });
  const migrationIndex = selected.findIndex(({ version }) => version === remittanceHistoryVersion);
  assert.ok(migrationIndex > 0, "The owner remittance history migration is missing.");
  const baseline = replayCurrentSchema(psql, database, { phase: { expandThrough: selected[migrationIndex - 1].version } });
  const { sql, actor, command, admin, resident, org, book, property, owners, episode } =
    prepareMaintenancePostgresFixture(psql, database);
  const [owner, sibling] = owners;
  const [day, earlier] = sql("select current_date-2,current_date-3;").split("|");

  sql(`update public.charge_schedules set starts_on=${quote(day)},next_run_on=${quote(day)}
    where organization_id=${org} and id=${quote(episode.chargeScheduleId)};`);
  const rent = JSON.parse(sql(`set role service_role; select public.generate_recurring_charges(
    ${quote(day)},array[${quote(episode.chargeScheduleId)}]::uuid[],${key()});`));
  assert.equal(rent.generatedCount, 1);

  function finalize(entity) {
    const args = [org, book, quote(entity.ownerEntityId), property, quote(day), quote(day)].join(",");
    const draft = command(admin, `get_owner_statement_draft(${args})`);
    const statement = command(admin, `finalize_owner_statement(${args},${quote(draft.sha256Hex)},${key()},null)`);
    assert.equal(statement.netOwnerPositionMinor, 55000);
    return statement;
  }

  const statement = finalize(owner);
  const siblingStatement = finalize(sibling);
  const evidence = key();
  sql(`insert into public.documents(id,organization_id,property_id,document_type,title,created_by)
    values(${evidence},${org},${property},'owner_remittance_evidence','Synthetic owner receipt fixture',${quote(admin.id)});
    insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,
      sha256_hex,original_filename,uploaded_by,upload_status) values(${org},${evidence},1,'private-documents',${key()},
      'application/pdf',100,repeat('b',64),'remittance-fixture.pdf',${quote(admin.id)},'clean');`);

  const record = (entity, snapshotId, paidOn, reference) => `record_owner_remittance(${org},${quote(entity.ownerEntityId)},${property},
    ${nullable(snapshotId)},100,'USD',${quote(paidOn)},${reference},${evidence},gen_random_uuid()::text)`;
  const receipts = JSON.parse(actor(admin, `select jsonb_agg(public.${record(owner, statement.statementSnapshotId,
    day, "'SYNTHETIC-PORTAL-'||entry")}) from generate_series(1,24) entry;`));
  const unlinked = command(admin, record(owner, null, earlier, "'SYNTHETIC-UNLINKED'"));
  const neighboring = command(admin, record(sibling, siblingStatement.statementSnapshotId, day, "'SYNTHETIC-OTHER-OWNER'"));
  const expected = [...receipts.map(({ remittanceId }) => remittanceId).toSorted().toReversed(), unlinked.remittanceId];

  const history = (who, after = null, limit = 20) => command(who, `get_owner_portal_remittance_history(${nullable(after)},${limit})`, "aal1");
  const accounting = () => sql(`select jsonb_build_object(
    'receipts',(select jsonb_agg(to_jsonb(r) order by r.id) from public.owner_remittance_records r where r.organization_id=${org}),
    'statements',(select jsonb_agg(to_jsonb(s) order by s.id) from reporting.owner_statement_snapshots s where s.organization_id=${org}),
    'journals',(select jsonb_agg(to_jsonb(j) order by j.id) from public.journal_transactions j where j.organization_id=${org}),
    'entries',(select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e where e.organization_id=${org}),
    'audit',(select count(*) from audit.audit_events a where a.organization_id=${org}),
    'outbox',(select count(*) from private.outbox_events o where o.organization_id=${org}));`);
  const beforeReads = accounting();
  const canonicalList = command(owner.who, "get_owner_statement_workspace()", "aal1").remittances;
  assert.deepEqual(canonicalList.map(({ remittanceId }) => remittanceId).sort(), expected.toSorted());
  sql(selected[migrationIndex].sql);
  assert.equal(accounting(), beforeReads);

  const first = history(owner.who);
  const second = history(owner.who, first.nextId);
  const listed = [...first.items, ...second.items];
  assert.equal(first.nextId, expected[19]);
  assert.deepEqual([first.items.length, second.items.length, second.nextId], [20, 5, null]);
  assert.deepEqual(listed.map(({ remittanceId }) => remittanceId), expected);
  assert.equal(new Set(listed.slice(0, 24).map(({ paidOn, recordedAt }) => `${paidOn}|${recordedAt}`)).size, 1);
  assert.deepEqual(Object.keys(listed[0]).sort(), ["amountMinor", "currencyCode", "externalReference", "paidOn", "propertyName",
    "publicReference", "recordedAt", "remittanceId", "statementSnapshotId"]);
  assert.deepEqual(listed.slice(0, 24).map(({ statementSnapshotId }) => statementSnapshotId), Array(24).fill(statement.statementSnapshotId));
  assert.equal(listed.at(-1).statementSnapshotId, null);
  assert.equal(listed.at(-1).externalReference, "SYNTHETIC-UNLINKED");
  assert.equal(listed.at(-1).paidOn, earlier);
  assert.equal(listed.at(-1).propertyName, "Handoff fixture primary");
  assert.equal(listed.at(-1).amountMinor, 100);
  const original = command(owner.who, `get_owner_statement_detail(${quote(listed[23].statementSnapshotId)})`, "aal1");
  assert.equal(original.sha256Hex, statement.sha256Hex);

  const empty = { items: [], nextId: null };
  assert.deepEqual(history(sibling.who).items.map(({ remittanceId }) => remittanceId), [neighboring.remittanceId]);
  assert.throws(() => history(owner.who, neighboring.remittanceId), /INVALID_OWNER_PORTAL_REMITTANCE_CURSOR/);
  assert.throws(() => history(sibling.who, first.nextId), /INVALID_OWNER_PORTAL_REMITTANCE_CURSOR/);
  assert.throws(() => history(owner.who, randomUUID()), /INVALID_OWNER_PORTAL_REMITTANCE_CURSOR/);
  assert.deepEqual(history(admin), empty);
  assert.deepEqual(history(resident), empty);
  assert.throws(() => history(owner.who, null, 51), /INVALID_OWNER_PORTAL_REMITTANCE_LIMIT/);
  for (const role of ["anon", "service_role"]) {
    assert.throws(() => sql(`set role ${role}; select public.get_owner_portal_remittance_history(null,20);`), /permission denied/);
  }

  const boundary = first.items.at(-1);
  const seek = sql(`set enable_seqscan=off; explain (costs off)
    select id from public.owner_remittance_records where organization_id=${org} and owner_entity_id=${quote(owner.ownerEntityId)}
      and (paid_on,recorded_at,id)<(${quote(boundary.paidOn)}::date,${quote(boundary.recordedAt)}::timestamptz,${quote(first.nextId)}::uuid)
    order by paid_on desc,recorded_at desc,id desc limit 21;`);
  assert.match(seek, /Index Only Scan using owner_remittances_portal_history_idx/);
  assert.match(seek, /ROW\(paid_on, recorded_at, id\) < ROW/);

  sql(`update public.organization_subscriptions set status='restricted' where organization_id=${org} and plan_code='pro';`);
  assert.deepEqual(history(owner.who), first);
  assert.deepEqual(history(owner.who, first.nextId), second);
  sql(`update public.organization_subscriptions set status='canceled' where organization_id=${org} and plan_code='pro';`);
  assert.deepEqual(history(owner.who), empty);
  assert.throws(() => history(owner.who, first.nextId), /INVALID_OWNER_PORTAL_REMITTANCE_CURSOR/);

  sql(`update public.organization_subscriptions set status='active' where organization_id=${org} and plan_code='pro';
    update public.user_relationships set status='revoked' where user_id=${quote(owner.who.id)}
      and organization_id=${org} and relationship_type='owner_entity' and relationship_id=${quote(owner.ownerEntityId)};`);
  assert.deepEqual(history(owner.who), empty);
  assert.throws(() => history(owner.who, first.nextId), /INVALID_OWNER_PORTAL_REMITTANCE_CURSOR/);
  assert.equal(accounting(), beforeReads);

  console.log(JSON.stringify({ postgres, baseline, migrations: { counts, sha256 }, unixSocketOnly: true,
    existingRemittancesPreserved: true, pageSizes: [first.items.length, second.items.length],
    tiedPaidAndRecordedDates: true, indexSupportsExactSeek: true, originalSnapshotAndUnlinkedReceipt: true,
    samePropertyCoOwnerDenied: true, revokedAndCanceledDenied: true, restrictedHistoricalAccess: true, accountingUnchanged: true }));
});
