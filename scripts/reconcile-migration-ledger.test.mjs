import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import { migrationObservationSql, reconcileMigrationLedger } from "./reconcile-migration-ledger.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";
import { inventorySql } from "./schema-inventory.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const { selected: [first, second] } = schemaMigrationPlan();
const phase = { expandThrough: second.version, contractThrough: null };
const { counts, sha256 } = schemaMigrationPlan(phase);
const exact = ({ version, name }) => ({ version, name, statementsSha256: null });
const alias = {
  canonical: { version: second.version, name: second.name, sqlSha256: second.sqlSha256 },
  observed: { version: "20000101000000", name: "synthetic_earlier_name", statementsSha256: "a".repeat(64) },
  reviewEvidence: "synthetic-approved-stage-evidence",
};

function fixture(overrides = {}) {
  const inventory = { formatVersion: 1, relations: [], functions: [], policies: [], constraints: [], indexes: [], triggers: [] };
  return {
    review: { phase, aliases: [], ...overrides },
    expected: { migrations: { counts, sha256 }, inventory },
    observed: { ledger: { formatVersion: 1, migrations: [exact(first), exact(second)] }, inventory: structuredClone(inventory) },
  };
}

function compare({ review, expected, observed }) {
  return reconcileMigrationLedger(review, expected, observed);
}

test("counts exact matches and accepts explicitly approved timestamp, name, or combined aliases", () => {
  assert.equal(compare(fixture()).migrations.exactCount, 2);
  const aliases = [alias, { ...alias, observed: { ...alias.observed, version: second.version } },
    { ...alias, observed: { ...alias.observed, name: second.name } }];
  for (const reviewed of aliases) {
    const input = fixture({ aliases: [reviewed] });
    input.observed.ledger.migrations[1] = reviewed.observed;
    const result = compare(input);
    assert.equal(result.matchesStage, true);
    assert.equal(result.aliases[0].reviewEvidence, reviewed.reviewEvidence);
  }
});

test("blocks unreviewed history, duplicate versions, omitted rows, and rows outside the phase", () => {
  const input = fixture();
  const third = schemaMigrationPlan().selected[2];
  input.observed.ledger.migrations = [exact(first), exact(first), alias.observed, exact(third)];
  const result = compare(input);
  assert.equal(result.matchesStage, false);
  assert.deepEqual(result.ledgerDifferences, {
    missing: [`${second.version}_${second.name}`],
    duplicates: [`${first.version}_${first.name}`],
    unexpected: [`${alias.observed.version}_${alias.observed.name}`, `${third.version}_${third.name}`],
    changedAliasStatements: [], unusedAliases: [],
  });
});

test("rejects simultaneous canonical/alias records and aliases with changed backstory", () => {
  const input = fixture({ aliases: [alias] });
  input.observed.ledger.migrations.push(alias.observed);
  assert.equal(compare(input).ledgerDifferences.duplicates.length, 1);
  input.observed.ledger.migrations = [exact(first), { ...alias.observed, statementsSha256: null }];
  const result = compare(input);
  assert.equal(result.matchesStage, false);
  assert.equal(result.ledgerDifferences.changedAliasStatements.length, 1);
  assert.equal(result.ledgerDifferences.unusedAliases.length, 1);
});

test("rejects duplicate, stale, unreviewed, and canonical-conflicting alias approvals", () => {
  assert.throws(() => compare(fixture({ aliases: [alias, alias] })), /Duplicate alias/);
  assert.throws(() => compare(fixture({ aliases: [{ ...alias, reviewEvidence: "" }] })), /reviewEvidence/);
  assert.throws(() => compare(fixture({ aliases: [{ ...alias, canonical: { ...alias.canonical, sqlSha256: "b".repeat(64) } }] })), /canonical file changed/);
  assert.throws(() => compare(fixture({ aliases: [{ ...alias, observed: { ...alias.observed, version: first.version } }] })), /conflicting canonical identity/);
});

test("requires a phase-bound catalog and blocks drift despite exact ledger identities", () => {
  const input = fixture();
  assert.throws(() => compare({ ...input, expected: { ...input.expected, migrations: { counts, sha256: "other" } } }), /does not match/);
  input.observed.inventory.relations.push({ identity: "public.synthetic_catalog_drift" });
  const result = compare(input);
  assert.equal(result.matchesStage, false);
  assert.deepEqual(result.catalog.differences.relations.unexpected, ["public.synthetic_catalog_drift"]);
});

test("CLI reports a match, differences, or invalid input without connecting", () => {
  const scratch = mkdtempSync(resolve(tmpdir(), "crecy-migration-ledger-test-"));
  const input = fixture();
  const run = () => {
    const paths = ["review", "expected", "observed"].map((key) => {
      const path = resolve(scratch, `${key}.json`);
      writeFileSync(path, JSON.stringify(input[key]));
      return path;
    });
    return spawnSync(process.execPath, [resolve(import.meta.dirname, "reconcile-migration-ledger.mjs"), ...paths], { encoding: "utf8" });
  };
  try {
    const match = run();
    assert.equal(match.status, 0, match.stderr);
    assert.equal(JSON.parse(match.stdout).matchesStage, true);
    input.observed.ledger.migrations.pop();
    assert.equal(run().status, 1);
    input.review.phase = { expandThrough: second.version };
    assert.equal(run().status, 2);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("captures a synthetic alias and catalog drift in the same native PostgreSQL inventory", {
  skip: process.env.CRECY_TEST_MIGRATION_LEDGER_NATIVE !== "1",
}, async () => {
  await withLocalPostgres(({ psql, postgres }) => {
    const database = "crecy_migration_ledger_evidence";
    const live = schemaMigrationPlan();
    const head = live.selected.filter((row) => row.directory === "migrations").at(-1);
    const nativePhase = { expandThrough: head.version, contractThrough: null };
    const staged = schemaMigrationPlan(nativePhase);
    psql("postgres", `create database ${database}`);
    const migrations = replayCurrentSchema(psql, database, { phase: nativePhase });
    const inventory = JSON.parse(psql(database, inventorySql, { script: true }));
    const expected = { migrations, inventory };
    psql(database, "create schema supabase_migrations; create table supabase_migrations.schema_migrations(version text primary key, name text, statements text[])");
    const values = staged.selected.map(({ version, name }) => version === second.version
      ? `('${alias.observed.version}','${alias.observed.name}',array['select 42 /* synthetic history */'])`
      : `('${version}','${name}',null)`);
    psql(database, `insert into supabase_migrations.schema_migrations values ${values.join(",")}`);
    const capture = () => JSON.parse(psql(database, migrationObservationSql, { script: true }));
    const observed = capture();
    const synthetic = observed.ledger.migrations.find(({ version }) => version === alias.observed.version);
    assert.match(synthetic.statementsSha256, /^[a-f0-9]{64}$/);
    assert.doesNotMatch(JSON.stringify(observed), /select 42/);
    const review = { phase: nativePhase, aliases: [{ ...alias, observed: synthetic }] };
    const result = reconcileMigrationLedger(review, expected, observed);
    assert.equal(result.matchesStage, true);
    assert.equal(result.migrations.exactCount, staged.selected.length - 1);
    psql(database, "create table public.synthetic_catalog_drift(id integer)");
    assert.equal(reconcileMigrationLedger(review, expected, capture()).matchesStage, false);
    console.log(JSON.stringify({ postgres, expand: staged.selected.length, contracts: 0, sha256: migrations.sha256, aliases: result.aliases.length }));
  });
});
