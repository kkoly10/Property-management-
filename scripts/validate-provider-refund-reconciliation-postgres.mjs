import assert from "node:assert/strict";
import { prepareRefundReconciliationFixture, verifyProviderRefundReconciliation } from "./provider-refund-reconciliation-postgres-fixture.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const version = "20261214090704";
const database = "crecy_provider_refund_reconciliation";

await withLocalPostgres(async ({ postgres, psql, connect }) => {
  assert.equal(psql("postgres", "show listen_addresses"), "");
  const { selected } = schemaMigrationPlan();
  const index = selected.findIndex((migration) => migration.version === version);
  assert.ok(index > 0);
  const target = selected[index];
  psql("postgres", `create database ${database}`);
  const baseline = replayCurrentSchema(psql, database, { phase: { expandThrough: selected[index - 1].version } });
  const fixture = prepareRefundReconciliationFixture(psql, database);
  psql(database, target.sql, { script: true });
  const witness = await verifyProviderRefundReconciliation(fixture, { connect });
  const { counts, sha256 } = schemaMigrationPlan({ expandThrough: version });
  console.log(JSON.stringify({ postgres, unixSocketOnly: true, baseline, migrations: { counts, sha256 },
    migrationSha256: target.sqlSha256, witness }));
});
