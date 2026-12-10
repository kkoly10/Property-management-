import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import { migrationObservationSql, reconcileMigrationLedger } from "./reconcile-migration-ledger.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";
import { compareInventories, currentInventoryFormatVersion, inventorySql } from "./schema-inventory.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const { selected: [first, second] } = schemaMigrationPlan();
const phase = { expandThrough: second.version, contractThrough: null };
const { counts, sha256 } = schemaMigrationPlan(phase);
const exact = ({ version, name }) => ({ version, name, statementsSha256: null });
const canonicalReview = ({ version, name, sqlSha256 }, statementsSha256) => ({
  version, name, sqlSha256, statementsSha256, reviewEvidence: "synthetic canonical statement evidence",
});
const firstReview = canonicalReview(first, "a".repeat(64));
const secondReview = canonicalReview(second, "b".repeat(64));
const alias = {
  canonical: { version: second.version, name: second.name, sqlSha256: second.sqlSha256 },
  observed: { version: "20000101000000", name: "synthetic_earlier_name", statementsSha256: "a".repeat(64) },
  reviewEvidence: "synthetic-approved-stage-evidence",
};

function fixture(overrides = {}, formatVersion = currentInventoryFormatVersion) {
  const inventory = { formatVersion, relations: [], functions: [], policies: [], constraints: [], indexes: [], triggers: [] };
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
  input.observed.inventory.relations.push({ identity: "public.synthetic_catalog_drift", kind: "r", view: null });
  const result = compare(input);
  assert.equal(result.matchesStage, false);
  assert.deepEqual(result.catalog.differences.relations.unexpected, ["public.synthetic_catalog_drift"]);
});

test("keeps archived v1 comparisons and requires current metadata for strict release", () => {
  const legacy = fixture({}, 1);
  assert.equal(compareInventories(legacy.expected, legacy.observed).matches, true);
  assert.equal(compare(legacy).matchesStage, true);
  legacy.observed.inventory.relations.push({ identity: "public.synthetic_legacy_relation", kind: "r" });
  assert.deepEqual(compare(legacy).catalog.differences.relations.unexpected, ["public.synthetic_legacy_relation"]);
  assert.throws(() => compareInventories(legacy.expected, fixture().observed), /Catalog inventory formats differ/);
  assert.throws(() => compare(fixture({ canonicalStatements: [firstReview, secondReview] }, 1)),
    /Strict release requires two catalog inventory v2 captures/);

  const incomplete = fixture({ canonicalStatements: [firstReview, secondReview] });
  incomplete.observed.inventory.functions.push({ identity: "public.synthetic_missing_owner()" });
  assert.throws(() => compare(incomplete), /invalid catalog inventory v2 metadata: functions/);
  incomplete.observed.inventory.functions.length = 0;
  incomplete.observed.inventory.relations.push({ identity: "private.synthetic_missing_definition", kind: "v" });
  assert.throws(() => compare(incomplete), /invalid catalog inventory v2 metadata: relations/);
});

test("keeps structural matches separate from reviewed canonical statement integrity", () => {
  const input = fixture({ canonicalStatements: [firstReview, secondReview] });
  input.observed.ledger.migrations = [firstReview, secondReview].map(({ version, name, statementsSha256 }) =>
    ({ version, name, statementsSha256 }));
  assert.notEqual(firstReview.sqlSha256, firstReview.statementsSha256);
  const matched = compare(input);
  assert.equal(matched.matchesStage, true);
  assert.equal(matched.matchesStrictRelease, true);
  assert.equal(matched.statementIntegrity.verifiedCanonicalCount, 2);

  const changed = input.observed.ledger.migrations[0];
  changed.statementsSha256 = firstReview.sqlSha256;
  input.observed.ledger.migrations[1].statementsSha256 = null;
  const discrepant = compare(input);
  assert.equal(discrepant.matchesStage, true);
  assert.equal(discrepant.matchesStrictRelease, false);
  assert.deepEqual(discrepant.statementIntegrity.differences.changedCanonicalStatements, [`${first.version}_${first.name}`]);
  assert.deepEqual(discrepant.statementIntegrity.differences.missingCanonicalStatements, [`${second.version}_${second.name}`]);
  assert.equal(discrepant.statementIntegrity.verifiedCanonicalCount, 0);
  delete input.review.canonicalStatements;
  assert.equal(compare(input).matchesStage, true);
  assert.equal(compare(input).statementIntegrity, undefined);
});

test("strict release review requires evidence for each exact row and stored digests for reviewed aliases", () => {
  const input = fixture({ canonicalStatements: [firstReview], aliases: [alias] });
  input.observed.ledger.migrations = [{ ...exact(first), statementsSha256: firstReview.statementsSha256 }, alias.observed];
  const matched = compare(input);
  assert.equal(matched.matchesStrictRelease, true);
  assert.equal(matched.statementIntegrity.verifiedCanonicalCount, 1);
  assert.equal(matched.statementIntegrity.verifiedAliasDigestCount, 1);

  input.review.canonicalStatements = [secondReview];
  const insufficient = compare(input);
  assert.equal(insufficient.matchesStrictRelease, false);
  assert.deepEqual(insufficient.statementIntegrity.differences.unreviewedCanonicalStatements, [`${first.version}_${first.name}`]);
  assert.deepEqual(insufficient.statementIntegrity.differences.unusedCanonicalReviews, [`${second.version}_${second.name}`]);

  input.review.canonicalStatements = [firstReview];
  const aliasWithoutStatements = { ...alias.observed, statementsSha256: null };
  input.review.aliases = [{ ...alias, observed: aliasWithoutStatements }];
  input.observed.ledger.migrations[1] = aliasWithoutStatements;
  const missingAlias = compare(input);
  assert.equal(missingAlias.matchesStage, true);
  assert.equal(missingAlias.matchesStrictRelease, false);
  assert.deepEqual(missingAlias.statementIntegrity.differences.aliasesWithoutStatements, [
    `${alias.observed.version}_${alias.observed.name}`,
  ]);
});

test("rejects malformed, stale, duplicate and out-of-phase canonical statement reviews", () => {
  assert.throws(() => compare(fixture({ canonicalStatements: null })), /must be an array/);
  assert.throws(() => compare(fixture({ canonicalStatements: [{ ...firstReview, statementsSha256: null }] })),
    /both digests/);
  assert.throws(() => compare(fixture({ canonicalStatements: [{ ...firstReview, reviewEvidence: " " }] })),
    /reviewEvidence reference/);
  assert.throws(() => compare(fixture({ canonicalStatements: [{ ...firstReview, sqlSha256: "c".repeat(64) }] })),
    /SQL file changed/);
  assert.throws(() => compare(fixture({ canonicalStatements: [firstReview, firstReview] })), /Duplicate canonical/);
  const third = schemaMigrationPlan().selected[2];
  assert.throws(() => compare(fixture({ canonicalStatements: [canonicalReview(third, "c".repeat(64))] })),
    /outside the phase/);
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
    input.review.canonicalStatements = [firstReview, secondReview];
    const strictMissing = run();
    assert.equal(strictMissing.status, 1);
    assert.equal(JSON.parse(strictMissing.stdout).matchesStage, true);
    assert.equal(JSON.parse(strictMissing.stdout).matchesStrictRelease, false);
    input.observed.ledger.migrations[0].statementsSha256 = firstReview.statementsSha256;
    input.observed.ledger.migrations[1].statementsSha256 = secondReview.statementsSha256;
    assert.equal(run().status, 0);
    input.observed.ledger.migrations.pop();
    assert.equal(run().status, 1);
    input.review.phase = { expandThrough: second.version };
    assert.equal(run().status, 2);
    input.review.phase = phase;
    input.observed.inventory.formatVersion = 1;
    const oldCatalog = run();
    assert.equal(oldCatalog.status, 2);
    assert.match(oldCatalog.stderr, /Strict release requires two catalog inventory v2 captures/);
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
