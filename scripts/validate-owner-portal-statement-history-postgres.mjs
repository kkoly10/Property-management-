import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { seedOwnerPortalStatementHistory } from "./owner-portal-statement-history-fixture.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_owner_portal_statement_history";
const versionMigration = "20261210204400";

await withLocalPostgres(async ({ psql, postgres }) => {
  assert.equal(psql("postgres", "show listen_addresses"), "");
  psql("postgres", `create database ${database}`);
  const { counts, sha256, selected } = schemaMigrationPlan();
  const target = selected.findIndex(({ version }) => version === versionMigration);
  assert.ok(target > 0, "The owner statement version history migration is missing.");
  const baseline = replayCurrentSchema(psql, database, { phase: { expandThrough: selected[target - 1].version } });
  const fixture = prepareMaintenancePostgresFixture(psql, database);
  const { sql, command, admin, resident, org, separateProperty } = fixture;
  const { owner, sibling, original, corrected, siblingStatement, statements, accountingState } = seedOwnerPortalStatementHistory(fixture);
  const read = (who, after = null, limit = 20) => command(who,
    `get_owner_portal_statement_history(${after === null ? "null" : quote(after)},${limit})`, "aal1");
  const detail = (who, id) => command(who, `get_owner_statement_detail(${quote(id)})`, "aal1");
  const staffDetail = (id) => command(admin, `get_owner_statement_detail(${org},${quote(id)})`, "aal1");
  const initial = accountingState();
  const grants = () => sql(`select jsonb_agg(jsonb_build_array(oid,proacl) order by oid) from pg_catalog.pg_proc
    where oid in ('public.get_owner_statement_detail(uuid)'::regprocedure,'public.get_owner_statement_detail(uuid,uuid)'::regprocedure);`);
  const baselineGrants = grants();
  const firstVersion = detail(owner.who, original.statementSnapshotId);
  const secondVersion = detail(owner.who, corrected.statementSnapshotId);
  assert.equal(Object.hasOwn(firstVersion, "versionHistory"), false);
  for (const row of selected.slice(target).filter(({ directory }) => directory === "migrations")) sql(row.sql);
  assert.equal(grants(), baselineGrants);
  assert.equal(accountingState(), initial);
  const firstLinks = { previous: null, latest: { statementSnapshotId: corrected.statementSnapshotId, versionNumber: 2 } };
  const secondLinks = { previous: { statementSnapshotId: original.statementSnapshotId, versionNumber: 1 }, latest: null };
  assert.deepEqual(detail(owner.who, original.statementSnapshotId), { ...firstVersion, versionHistory: firstLinks });
  assert.deepEqual(detail(owner.who, corrected.statementSnapshotId), { ...secondVersion, versionHistory: secondLinks });
  assert.deepEqual(staffDetail(original.statementSnapshotId), { ...firstVersion, versionHistory: firstLinks });
  assert.deepEqual(detail(sibling.who, siblingStatement.statementSnapshotId).versionHistory, { previous: null, latest: null });
  assert.throws(() => detail(sibling.who, corrected.statementSnapshotId), /OWNER_STATEMENT_NOT_FOUND/);
  const first = read(owner.who);
  assert.equal(first.items.length, 20);
  assert.equal(first.nextId, statements[19].id);
  const second = read(owner.who, first.nextId);
  assert.equal(second.nextId, null);
  const all = [...first.items, ...second.items];
  assert.deepEqual(all.map(({ statementSnapshotId, netOwnerPositionMinor, versionNumber }) =>
    [statementSnapshotId, netOwnerPositionMinor, versionNumber]),
  statements.map(({ id, netOwnerPositionMinor, versionNumber }) => [id, netOwnerPositionMinor, versionNumber]));
  assert.equal(new Set(all.map(({ statementSnapshotId }) => statementSnapshotId)).size, 23);
  assert.deepEqual(Object.keys(all[0]).sort(), [
    "currencyCode", "finalizedAt", "netOwnerPositionMinor", "ownerName", "periodEnd", "periodStart",
    "propertyName", "statementSnapshotId", "versionNumber",
  ]);
  assert.equal(second.items[0].statementSnapshotId, statements[20].id);
  assert.equal(second.items[0].netOwnerPositionMinor, 0);
  for (const snapshot of [original, corrected]) {
    const item = detail(owner.who, snapshot.statementSnapshotId);
    assert.equal(item.statementSnapshotId, snapshot.statementSnapshotId);
    assert.equal(item.sha256Hex, snapshot.sha256Hex);
  }
  const formerProperty = statements.find(({ propertyId }) => propertyId === separateProperty);
  assert.ok(formerProperty);
  assert.equal(detail(owner.who, formerProperty.id).sha256Hex, formerProperty.sha256Hex);
  assert.deepEqual(detail(owner.who, formerProperty.id).versionHistory, { previous: null, latest: null });

  const empty = { items: [], nextId: null };
  assert.deepEqual(read(admin), empty);
  assert.deepEqual(read(resident), empty);
  assert.deepEqual(read(sibling.who).items.map(({ statementSnapshotId }) => statementSnapshotId), [siblingStatement.statementSnapshotId]);
  assert.throws(() => detail(sibling.who, original.statementSnapshotId), /OWNER_STATEMENT_NOT_FOUND/);
  for (const invalid of [siblingStatement.statementSnapshotId, randomUUID()]) {
    assert.throws(() => read(owner.who, invalid), /INVALID_OWNER_PORTAL_STATEMENT_CURSOR/);
  }
  assert.throws(() => read(owner.who, null, 51), /INVALID_OWNER_PORTAL_STATEMENT_LIMIT/);
  assert.throws(() => sql("set role anon; select public.get_owner_portal_statement_history(null,20);"), /permission denied/);

  sql(`update public.organization_subscriptions set status='restricted' where organization_id=${org} and plan_code='pro';`);
  assert.deepEqual(read(owner.who, first.nextId), second);
  assert.equal(detail(owner.who, original.statementSnapshotId).sha256Hex, original.sha256Hex);
  assert.deepEqual(detail(owner.who, original.statementSnapshotId).versionHistory, firstLinks);
  sql(`update public.organization_subscriptions set status='canceled' where organization_id=${org} and plan_code='pro';`);
  assert.deepEqual(read(owner.who), empty);
  assert.throws(() => read(owner.who, first.nextId), /INVALID_OWNER_PORTAL_STATEMENT_CURSOR/);
  assert.throws(() => detail(owner.who, original.statementSnapshotId), /OWNER_STATEMENT_NOT_FOUND/);
  assert.deepEqual(staffDetail(original.statementSnapshotId).versionHistory, firstLinks);
  sql(`update public.organizations set status='suspended' where id=${org};`);
  assert.throws(() => staffDetail(original.statementSnapshotId), /OWNER_STATEMENT_NOT_FOUND/);
  sql(`update public.organizations set status='active' where id=${org};`);
  sql(`update public.organization_subscriptions set status='active' where organization_id=${org} and plan_code='pro';
    update public.user_relationships set status='revoked' where organization_id=${org} and user_id=${quote(owner.who.id)}
      and relationship_type='owner_entity' and relationship_id=${quote(owner.ownerEntityId)};`);
  assert.deepEqual(read(owner.who), empty);
  assert.throws(() => read(owner.who, first.nextId), /INVALID_OWNER_PORTAL_STATEMENT_CURSOR/);
  assert.deepEqual(read(sibling.who).items.map(({ statementSnapshotId }) => statementSnapshotId), [siblingStatement.statementSnapshotId]);
  assert.equal(accountingState(), initial);

  console.log(JSON.stringify({ postgres, baseline, migrations: { counts, sha256 }, unixSocketOnly: true,
    statements: all.length, pageSizes: [first.items.length, second.items.length],
    tiedSortAtBoundary: true, originalSnapshotsRetained: 2, zeroValueShown: true, formerPropertyRetained: true,
    readOnlyOwnerScope: true, foreignAndRevokedCursorDenied: true, restrictedPlanContinuity: true,
    canceledPlanDenied: true, exactVersionLinks: true, priorProjectionsAndGrantsRetained: true,
    operatorCanceledPlanContinuity: true, suspendedOperatorDenied: true, accountingUnchanged: true }));
});
