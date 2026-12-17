import assert from "node:assert/strict";
import { prepareRefundRetentionFixture, verifyRefundRetentionAfter, verifyRefundRetentionBefore } from "./provider-refund-retention-postgres-fixture.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const version = "20261214085300";
const database = "crecy_provider_refund_retention";

await withLocalPostgres(async ({ postgres, psql }) => {
  assert.equal(psql("postgres", "show listen_addresses"), "");
  const { selected } = schemaMigrationPlan();
  const index = selected.findIndex((migration) => migration.version === version);
  assert.ok(index > 0);
  const target = selected[index];
  psql("postgres", `create database ${database}`);
  const baseline = replayCurrentSchema(psql, database, { phase: { expandThrough: selected[index - 1].version } });
  const fixture = prepareRefundRetentionFixture(psql, database);
  const before = verifyRefundRetentionBefore(fixture);
  psql(database, target.sql, { script: true });
  const after = verifyRefundRetentionAfter(fixture);
  const { counts, sha256 } = schemaMigrationPlan({ expandThrough: version });
  console.log(JSON.stringify({ postgres, unixSocketOnly: true, baseline, migrations: { counts, sha256 },
    migrationSha256: target.sqlSha256, before, after }));
});
