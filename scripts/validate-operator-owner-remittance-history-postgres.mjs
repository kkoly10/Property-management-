import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_operator_owner_remittance_history";
const key = () => quote(randomUUID());
const json = (value) => quote(JSON.stringify(value)) + "::jsonb";
const nullable = (value) => value === null ? "null" : quote(value);

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, actor, command, admin, successor, resident, org, book, property, separateProperty, owners, episode } =
    prepareMaintenancePostgresFixture(psql, database);
  const [owner, sibling] = owners;
  const entity = quote(owner.ownerEntityId);
  const other = quote(separateProperty);
  const [day, earlier] = sql("select current_date-2,current_date-14;").split("|");

  function evidence(site, type) {
    const id = key();
    sql(`insert into public.documents(id,organization_id,property_id,document_type,title,created_by)
      values(${id},${org},${site},${quote(type)},'Synthetic owner receipt fixture',${quote(admin.id)});
      insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,
        sha256_hex,original_filename,uploaded_by,upload_status) values(${org},${id},1,'private-documents',${key()},
        'application/pdf',100,repeat('b',64),'remittance-fixture.pdf',${quote(admin.id)},'clean');`);
    return id;
  }

  function finalize(site, schedule) {
    sql(`update public.charge_schedules set starts_on=${quote(day)},next_run_on=${quote(day)}
      where organization_id=${org} and id=${quote(schedule)};`);
    const rent = JSON.parse(sql(`set role service_role; select public.generate_recurring_charges(
      ${quote(day)},array[${quote(schedule)}]::uuid[],${key()});`));
    assert.equal(rent.generatedCount, 1);
    const args = [org, book, entity, site, quote(day), quote(day)].join(",");
    const draft = command(admin, `get_owner_statement_draft(${args})`);
    return command(admin, `finalize_owner_statement(${args},${quote(draft.sha256Hex)},${key()},null)`);
  }

  const firstStatement = finalize(property, episode.chargeScheduleId);
  assert.equal(firstStatement.netOwnerPositionMinor, 55000);
  const receiptEvidence = evidence(property, "owner_remittance_evidence");
  const operation = (site, statementId, file, reference) => `record_owner_remittance(${org},${entity},${site},
    ${quote(statementId)},100,'USD',${quote(day)},${reference},${file},gen_random_uuid()::text)`;
  const receipts = JSON.parse(actor(admin, `select jsonb_agg(public.${operation(property, firstStatement.statementSnapshotId,
    receiptEvidence, "'SYNTHETIC-REM-'||entry")}) from generate_series(1,26) entry;`));
  assert.equal(receipts.length, 26);

  const unit = command(admin, `create_unit(${org},${other},null,'Fixture B','Other property',1,1,600,${key()})`).unitId;
  const file = evidence(other, "signed_lease");
  const otherEpisode = command(admin, `activate_existing_lease(${org},${other},${quote(unit)},
    ${json({ displayName: "Separate property household", members: [{ firstName: "Second", lastName: "Fixture",
      primaryContact: true, financiallyResponsible: true }] })},
    ${json({ source: "operator_supplied", startDate: earlier, endDate: "", rentAmountMinor: 110000,
      currencyCode: "USD", rentFrequency: "monthly", signedDocumentId: file.slice(1, -1) })},0,${quote(day)},${key()})`);
  command(admin, `create_ownership_interest(${org},${other},${entity},1,${quote(earlier)},null,${key()})`);
  const otherStatement = finalize(other, otherEpisode.chargeScheduleId);
  const foreignReceipt = command(admin, operation(other, otherStatement.statementSnapshotId,
    evidence(other, "owner_remittance_evidence"), "'SYNTHETIC-REM-1'"));

  function history(who, { after = null, receipt = null, site = property, ownerId = entity, limit = 20 } = {}) {
    return command(who, `get_operator_owner_remittance_history(${org},${ownerId},${site},
      ${nullable(after)},${nullable(receipt)},${limit})`, "aal1");
  }
  const expected = receipts.map(({ remittanceId }) => remittanceId).toSorted().toReversed();
  const accounting = () => sql(`select jsonb_build_object(
    'receipts',(select jsonb_agg(to_jsonb(r) order by r.id) from public.owner_remittance_records r where r.organization_id=${org}),
    'statements',(select jsonb_agg(to_jsonb(s) order by s.id) from reporting.owner_statement_snapshots s where s.organization_id=${org}),
    'journals',(select jsonb_agg(to_jsonb(j) order by j.id) from public.journal_transactions j where j.organization_id=${org}),
    'entries',(select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e where e.organization_id=${org}),
    'audit',(select count(*) from audit.audit_events a where a.organization_id=${org}),
    'outbox',(select count(*) from private.outbox_events o where o.organization_id=${org}));`);
  const beforeReads = accounting();
  const first = history(admin);
  const second = history(admin, { after: first.nextId });
  const listed = [...first.items, ...second.items];
  assert.equal(first.nextId, expected[19]);
  assert.equal(second.nextId, null);
  assert.deepEqual(listed.map(({ remittanceId }) => remittanceId), expected);
  assert.equal(new Set(listed.map(({ paidOn, recordedAt }) => `${paidOn}|${recordedAt}`)).size, 1);
  const boundary = first.items.at(-1);
  // This tiny fixture need not prefer an index on cost. Verify the continuation predicate can seek
  // within the exact index without sorting or evaluating earlier tuples.
  const seek = sql(`set enable_seqscan=off; explain (costs off)
    select id,public_reference from public.owner_remittance_records
    where organization_id=${org} and owner_entity_id=${entity} and property_id=${property}
      and accounting_book_id=${book} and (paid_on,recorded_at,id)<
      (${quote(boundary.paidOn)}::date,${quote(boundary.recordedAt)}::timestamptz,${quote(first.nextId)}::uuid)
    order by paid_on desc,recorded_at desc,id desc limit 21;`);
  assert.match(seek, /Index Scan using owner_remittances_exact_history_idx/);
  assert.match(seek, /ROW\(paid_on, recorded_at, id\) < ROW/);
  assert.deepEqual(Object.keys(listed[0]).sort(), [
    "amountMinor", "currencyCode", "externalReference", "paidOn", "publicReference", "recordedAt", "remittanceId", "statementSnapshotId",
  ]);
  const oldest = expected.at(-1);
  const exact = history(admin, { receipt: oldest, after: first.nextId });
  assert.deepEqual(exact, { ...first, items: [listed.at(-1)], nextId: null });
  assert.equal(exact.items[0].statementSnapshotId, firstStatement.statementSnapshotId);
  const original = command(admin, `get_owner_statement_detail(${quote(exact.items[0].statementSnapshotId)})`, "aal1");
  assert.equal(original.sha256Hex, firstStatement.sha256Hex);

  const foreignId = foreignReceipt.remittanceId;
  const closedCursor = { ...first, items: [], nextId: null, cursorAvailable: false };
  assert.deepEqual(history(admin, { after: foreignId }), closedCursor);
  assert.deepEqual(history(admin, { receipt: oldest, after: foreignId }), { ...exact, cursorAvailable: false });
  assert.deepEqual(history(admin, { receipt: foreignId }).items, []);
  assert.deepEqual(history(admin, { site: other }).items.map(({ remittanceId }) => remittanceId), [foreignId]);
  assert.equal(history(admin, { ownerId: quote(sibling.ownerEntityId), site: other }), null);
  assert.equal(history(successor, { receipt: oldest }), null);
  assert.throws(() => history(resident), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => history(admin, { limit: 51 }), /INVALID_OWNER_REMITTANCE_HISTORY_LIMIT/);
  assert.throws(() => sql("set role anon; select public.get_operator_owner_remittance_history(null,null,null,null,null,20);"), /permission denied/);

  sql(`update public.organization_subscriptions set plan_code='free' where organization_id=${org} and plan_code='pro';`);
  assert.deepEqual(history(admin, { receipt: oldest }), exact);
  assert.equal(history(admin, { ownerId: quote(sibling.ownerEntityId) }), null);
  sql(`update public.organizations set status='suspended' where id=${org};`);
  assert.equal(history(admin, { receipt: oldest }), null);
  assert.equal(accounting(), beforeReads);

  console.log(JSON.stringify({ postgres, migrations, exactScope: true, pageSizes: [first.items.length, second.items.length],
    tiedPaidAndRecordedDates: true, indexSupportsExactSeek: true, foreignPropertyCursorDenied: true, exactOlderReceiptRecovered: true,
    retainedStatementEntitlement: true, suspendedFallbackDenied: true, accountingUnchanged: true }));
});
