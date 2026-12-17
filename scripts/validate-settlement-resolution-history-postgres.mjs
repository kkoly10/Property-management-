import assert from "node:assert/strict";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { createSettlementHistoryForeignWorkspace, seedSettlementResolutionHistory } from "./settlement-resolution-history-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_settlement_resolution_history";
const nullable = (value) => value === null ? "null" : quote(value);

await withLocalPostgres(async ({ psql, postgres }) => {
  assert.equal(psql("postgres", "show listen_addresses"), "");
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const fixture = prepareMaintenancePostgresFixture(psql, database);
  const { sql, actor, command, admin, predecessor, successor, resident, previousStaff, org } = fixture;
  const { settlement, other, earlier, waived, resolved, foreign, stillOpen, state } = seedSettlementResolutionHistory(fixture);
  const history = (who, batchId = settlement, after = null, workspace = org) =>
    command(who, `get_settlement_resolution_history(${workspace},${quote(batchId)},${nullable(after)},20)`, "aal1");
  const summary = (who) => command(who, `get_settlement_reconciliation_workspace(${org})`, "aal1");
  const readback = state();
  const first = history(admin);
  const second = history(admin, settlement, first.nextId);
  assert.deepEqual([first.items.length, second.items.length, second.nextId], [20, 6, null]);
  assert.equal(first.reference, "SET-HISTORY");
  assert.equal(first.reconciliationStatus, "unreconciled");
  const all = [...first.items, ...second.items];
  assert.deepEqual(all.map(({ exceptionId }) => exceptionId), [resolved, waived, ...earlier]);
  assert.deepEqual(all.slice(0, 2).map(({ status, actualMinor }) => [status, actualMinor]), [["resolved", 0], ["waived", 0]]);
  assert.equal(new Set(all.slice(2).map(({ resolvedAt }) => resolvedAt)).size, 1);
  assert.deepEqual(Object.keys(all[0]).sort(), ["actualMinor", "currencyCode", "exceptionId", "exceptionType", "expectedMinor", "resolvedAt", "status"]);
  assert.throws(() => history(admin, settlement, foreign), /INVALID_SETTLEMENT_RESOLUTION_HISTORY_CURSOR/);
  assert.throws(() => history(admin, other, stillOpen), /INVALID_SETTLEMENT_RESOLUTION_HISTORY_CURSOR/);
  assert.deepEqual(history(admin, other).items.map(({ exceptionId }) => exceptionId), [foreign]);
  assert.deepEqual(summary(admin).exceptions.map(({ exceptionId }) => exceptionId), [stillOpen]);
  assert.equal(summary(admin).batches.find(({ settlementId }) => settlementId === settlement).canReadResolutionHistory, true);

  sql(`update public.organization_memberships set role_code='accountant' where id=${quote(previousStaff.membershipId)};`);
  assert.equal(summary(predecessor).batches.find(({ settlementId }) => settlementId === settlement).canReadResolutionHistory, false);
  assert.equal(history(predecessor), null);
  assert.equal(history(successor), null);
  assert.throws(() => history(resident), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => sql("set role anon; select public.get_settlement_resolution_history(null,null,null,20);"), /permission denied/);

  const orgTwo = quote(createSettlementHistoryForeignWorkspace(fixture, admin));
  assert.equal(history(admin, settlement, null, orgTwo), null);
  assert.throws(() => actor(admin, `set crecy.active_organization_id=${orgTwo};
    select public.get_settlement_resolution_history(${org},${quote(settlement)},null,20);`, "aal1"), /ORGANIZATION_SCOPE_DENIED/);
  assert.equal(sql(`select count(*) from public.settlement_batches b where b.id=${quote(settlement)} and b.journal_transaction_id is not null;`), "0");
  assert.equal(state(), readback);
  console.log(JSON.stringify({ postgres, migrations, unixSocketOnly: true, pageSizes: [first.items.length, second.items.length],
    typedTerminalOutcomes: true, actualZeroRetained: true, sameTimestampPageBoundary: true, exactBatchAndWorkspace: true,
    propertyScopedAccountantDenied: true, currentBatchUnreconciled: true, readbacksIdentical: true }));
});
