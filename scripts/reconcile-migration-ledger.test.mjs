import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import {
  migrationObservationSql, migrationObservationWithStatementCountsSql, migrationObservationWithStorageBucketsSql,
  migrationObservationWithStorageBucketsAndStatementCountsSql, migrationObservationWithStorageAccessSql, reconcileMigrationLedger,
} from "./reconcile-migration-ledger.mjs";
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
const emptyStatementsSha256 = "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945";
const alias = {
  canonical: { version: second.version, name: second.name, sqlSha256: second.sqlSha256 },
  observed: { version: "20000101000000", name: "synthetic_earlier_name", statementsSha256: "a".repeat(64) },
  reviewEvidence: "synthetic-approved-stage-evidence",
};
const retained = {
  observed: { version: "20000102000000", name: first.name, statementsSha256: "c".repeat(64) },
  canonical: { version: first.version, name: first.name, sqlSha256: first.sqlSha256 },
  reviewEvidence: "synthetic retained-entry evidence",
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

const documentBucket = {
  id: "private-documents", public: false, fileSizeLimit: 26214400,
  allowedMimeTypes: ["application/pdf", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
};
const rentalEvidenceBucket = {
  id: "private-rental-evidence", public: false, fileSizeLimit: 8388608,
  allowedMimeTypes: ["application/pdf", "image/jpeg", "image/png"],
};
const bucketRelation = {
  identity: "storage.buckets", owner: "synthetic_storage_owner", rowLevelSecurity: true, forceRowLevelSecurity: false,
  grants: { anon: [], authenticated: ["SELECT"], service_role: ["SELECT", "INSERT"], PUBLIC: [] },
};
const objectRelation = {
  identity: "storage.objects", owner: "synthetic_storage_owner", rowLevelSecurity: true, forceRowLevelSecurity: false,
  grants: { anon: [], authenticated: ["SELECT", "INSERT"], service_role: ["SELECT", "INSERT"], PUBLIC: [] },
};

function storageFixture(expandThrough = "20261123055139", buckets = [documentBucket, rentalEvidenceBucket]) {
  const reviewPhase = { expandThrough, contractThrough: null };
  const plan = schemaMigrationPlan(reviewPhase);
  const input = fixture({ phase: reviewPhase, storageBuckets: structuredClone(buckets) });
  input.expected.migrations = { counts: plan.counts, sha256: plan.sha256 };
  input.observed.ledger.migrations = plan.selected.map(exact);
  input.observed.storageBuckets = structuredClone(buckets);
  return input;
}

function storageAccessFixture() {
  const storageRelations = [bucketRelation, objectRelation];
  const input = fixture({ storageRelations: structuredClone(storageRelations) });
  input.observed.storageRelations = structuredClone(storageRelations);
  return input;
}

function retainedFixture(entry = retained) {
  const input = fixture({ canonicalStatements: [firstReview, secondReview], retainedEntries: [entry] });
  input.observed.ledger.migrations = [
    { ...exact(first), statementsSha256: firstReview.statementsSha256 },
    { ...exact(second), statementsSha256: secondReview.statementsSha256 },
    { ...entry.observed },
  ];
  return input;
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

test("optionally compares the two phase buckets without changing the v2 inventory", () => {
  const input = storageFixture();
  input.observed.storageBuckets.reverse();
  input.observed.storageBuckets[0].allowedMimeTypes.reverse();
  assert.equal(compare(input).matchesStage, true);
  assert.deepEqual(compare(input).storageBuckets, {
    matches: true, captureMissing: false, missing: [], unexpected: [], changed: [],
  });
  delete input.review.storageBuckets;
  assert.equal(compare(input).storageBuckets, undefined);
  assert.doesNotMatch(migrationObservationSql, /'storageBuckets'/);
  assert.match(migrationObservationWithStorageBucketsSql, /^\s*begin read only;/);
  assert.match(migrationObservationWithStorageBucketsSql,
    /from storage\.buckets where id in \('private-documents','private-rental-evidence'\)/);
});

test("reports missing storage captures, rows, and values as mismatches", () => {
  const input = storageFixture();
  delete input.observed.storageBuckets;
  assert.deepEqual(compare(input).storageBuckets, {
    matches: false, captureMissing: true, missing: [documentBucket.id, rentalEvidenceBucket.id], unexpected: [], changed: [],
  });
  input.observed.storageBuckets = [{ id: documentBucket.id, public: null, allowedMimeTypes: null }];
  assert.deepEqual(compare(input).storageBuckets, {
    matches: false, captureMissing: false, missing: [rentalEvidenceBucket.id], unexpected: [],
    changed: [{ id: documentBucket.id, fields: ["public", "fileSizeLimit", "allowedMimeTypes"] }],
  });
});

test("reports storage setting drift even when the ledger, catalog and statement reviews match", () => {
  const input = storageFixture();
  const { selected } = schemaMigrationPlan(input.review.phase);
  input.review.canonicalStatements = selected.map((row) => canonicalReview(row, "d".repeat(64)));
  input.observed.ledger.migrations = selected.map((row) => ({ ...exact(row), statementsSha256: "d".repeat(64) }));
  assert.equal(compare(input).matchesStrictRelease, true);
  input.observed.storageBuckets[0] = { ...documentBucket, public: true, fileSizeLimit: 1, allowedMimeTypes: ["application/pdf"] };
  const drift = compare(input);
  assert.equal(drift.matchesStage, true);
  assert.equal(drift.statementIntegrity.matches, true);
  assert.equal(drift.matchesStrictRelease, false);
  assert.deepEqual(drift.storageBuckets.changed, [{ id: documentBucket.id, fields: ["public", "fileSizeLimit", "allowedMimeTypes"] }]);
  input.observed.storageBuckets[0] = { ...documentBucket, allowedMimeTypes: ["application/pdf", { toString: null }] };
  assert.deepEqual(compare(input).storageBuckets.changed, [{ id: documentBucket.id, fields: ["allowedMimeTypes"] }]);
});

test("requires complete reviewed bucket settings for the selected phase", () => {
  const early = storageFixture(phase.expandThrough, []);
  assert.equal(compare(early).storageBuckets.matches, true);
  early.observed.storageBuckets = null;
  assert.equal(compare(early).storageBuckets.matches, false);
  const documentsOnly = storageFixture("20260720113426", [{ ...documentBucket, allowedMimeTypes: ["application/pdf"] }]);
  assert.equal(compare(documentsOnly).storageBuckets.matches, true);
  documentsOnly.observed.storageBuckets.push(rentalEvidenceBucket);
  assert.deepEqual(compare(documentsOnly).storageBuckets.unexpected, [rentalEvidenceBucket.id]);
  documentsOnly.review.storageBuckets.push(rentalEvidenceBucket);
  assert.throws(() => compare(documentsOnly), /exactly the buckets established/);
  const incomplete = storageFixture(undefined, [documentBucket]);
  assert.throws(() => compare(incomplete), /exactly the buckets established/);
  const invalid = storageFixture();
  invalid.review.storageBuckets[0].public = true;
  assert.throws(() => compare(invalid), /needs private visibility/);
  invalid.review.storageBuckets[0].public = false;
  invalid.observed.storageBuckets.push(documentBucket);
  assert.throws(() => compare(invalid), /bucket is duplicated/);
  invalid.observed.storageBuckets.pop();
  invalid.observed.storageBuckets.push({ id: "other-bucket" });
  assert.throws(() => compare(invalid), /outside the reviewed scope/);
});

test("Storage relation access compares RLS, ownership and effective grants without altering v2 catalog results", () => {
  const input = storageAccessFixture();
  const objects = input.observed.storageRelations[1];
  objects.grants.authenticated.reverse();
  input.observed.storageRelations.reverse();
  assert.deepEqual(compare(input).storageRelations, { matches: true, captureMissing: false, missing: [], changed: [] });

  input.review.canonicalStatements = [firstReview, secondReview];
  input.observed.ledger.migrations = [firstReview, secondReview].map(({ version, name, statementsSha256 }) =>
    ({ version, name, statementsSha256 }));
  assert.equal(compare(input).matchesStrictRelease, true);

  objects.owner = "different_storage_owner";
  objects.rowLevelSecurity = false;
  objects.forceRowLevelSecurity = true;
  objects.grants.PUBLIC = ["SELECT"];
  objects.grants.anon = ["SELECT"];
  objects.grants.authenticated = [];
  const mismatch = compare(input);
  assert.equal(mismatch.matchesStage, true);
  assert.equal(mismatch.matchesStrictRelease, false);
  assert.deepEqual(mismatch.storageRelations.changed, [{ identity: objects.identity, fields: [
    "owner", "rowLevelSecurity", "forceRowLevelSecurity", "grants.anon", "grants.authenticated", "grants.PUBLIC",
  ] }]);

  delete input.review.storageRelations;
  const archived = compare(input);
  assert.equal(archived.matchesStage, true);
  assert.equal(archived.matchesStrictRelease, true);
  assert.equal(archived.storageRelations, undefined);
});

test("requiring Storage relation access rejects incomplete or invalid tuples", () => {
  const input = storageAccessFixture();
  delete input.observed.storageRelations;
  assert.deepEqual(compare(input).storageRelations, {
    matches: false, captureMissing: true, missing: [bucketRelation.identity, objectRelation.identity], changed: [],
  });
  input.observed.storageRelations = [bucketRelation];
  assert.deepEqual(compare(input).storageRelations, {
    matches: false, captureMissing: false, missing: [objectRelation.identity], changed: [],
  });
  for (const row of [
    { ...objectRelation, owner: null },
    { ...objectRelation, rowLevelSecurity: 1 },
    { ...objectRelation, forceRowLevelSecurity: undefined },
    { ...objectRelation, extra: "synthetic" },
    { ...objectRelation, grants: null },
    { ...objectRelation, grants: { ...objectRelation.grants, PUBLIC: undefined } },
    { ...objectRelation, grants: { ...objectRelation.grants, authenticated: ["SELECT", "SELECT"] } },
    { ...objectRelation, grants: { ...objectRelation.grants, service_role: ["CONNECT"] } },
  ]) {
    input.observed.storageRelations = [bucketRelation, row];
    assert.throws(() => compare(input), /needs an owner, RLS flags and exact table grants/);
  }
  input.observed.storageRelations = [bucketRelation, { ...objectRelation, identity: "storage.other" }];
  assert.throws(() => compare(input), /outside the reviewed scope/);
  input.observed.storageRelations = [bucketRelation, bucketRelation];
  assert.throws(() => compare(input), /Storage relation is duplicated/);

  input.observed.storageRelations = [bucketRelation, objectRelation];
  input.review.storageRelations.pop();
  assert.throws(() => compare(input), /must cover storage\.buckets and storage\.objects/);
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

test("empty statement arrays preserve structural identity and fail strict canonical and alias evidence", () => {
  const emptyCanonical = canonicalReview(first, emptyStatementsSha256);
  const emptyAlias = { ...alias, observed: { ...alias.observed, statementsSha256: emptyStatementsSha256 } };
  const input = fixture({ canonicalStatements: [emptyCanonical], aliases: [emptyAlias] });
  input.observed.ledger.migrations = [
    { ...exact(first), statementsSha256: emptyStatementsSha256 }, emptyAlias.observed,
  ];

  const strict = compare(input);
  assert.equal(strict.matchesStage, true);
  assert.equal(strict.matchesStrictRelease, false);
  assert.deepEqual(strict.statementIntegrity.differences.missingCanonicalStatements, [`${first.version}_${first.name}`]);
  assert.deepEqual(strict.statementIntegrity.differences.aliasesWithoutStatements, [
    `${alias.observed.version}_${alias.observed.name}`,
  ]);
  assert.equal(strict.statementIntegrity.verifiedCanonicalCount, 0);
  assert.equal(strict.statementIntegrity.verifiedAliasDigestCount, 0);

  delete input.review.canonicalStatements;
  const structural = compare(input);
  assert.equal(structural.matchesStage, true);
  assert.equal(structural.statementIntegrity, undefined);
});

test("strict review uses captured nonblank counts for canonical and aliased rows", () => {
  const input = fixture({ canonicalStatements: [firstReview], aliases: [alias] });
  input.observed.ledger.migrations = [
    { ...exact(first), statementsSha256: firstReview.statementsSha256, statementCount: 2, nonBlankStatementCount: 0 },
    { ...alias.observed, statementCount: 1, nonBlankStatementCount: 0 },
  ];

  const blank = compare(input);
  assert.equal(blank.matchesStage, true);
  assert.equal(blank.matchesStrictRelease, false);
  assert.deepEqual(blank.statementIntegrity.differences.missingCanonicalStatements, [`${first.version}_${first.name}`]);
  assert.deepEqual(blank.statementIntegrity.differences.aliasesWithoutStatements, [
    `${alias.observed.version}_${alias.observed.name}`,
  ]);

  for (const row of input.observed.ledger.migrations) row.nonBlankStatementCount = 1;
  assert.equal(compare(input).matchesStrictRelease, true);
  for (const row of input.observed.ledger.migrations) {
    delete row.statementCount;
    delete row.nonBlankStatementCount;
  }
  assert.equal(compare(input).matchesStrictRelease, true);
});

test("validates complete statement counts and rejects contradictory observations", () => {
  const input = fixture();
  const [entry, secondEntry] = input.observed.ledger.migrations;
  Object.assign(secondEntry, { statementCount: null, nonBlankStatementCount: null });
  for (const counts of [
    {},
    { statementCount: null },
    { statementCount: 0, nonBlankStatementCount: 0 },
    { statementsSha256: firstReview.statementsSha256, statementCount: null, nonBlankStatementCount: null },
    { statementsSha256: firstReview.statementsSha256, statementCount: 0, nonBlankStatementCount: 0 },
    { statementsSha256: firstReview.statementsSha256, statementCount: 1, nonBlankStatementCount: 2 },
    { statementsSha256: firstReview.statementsSha256, statementCount: 1, nonBlankStatementCount: -1 },
    { statementsSha256: firstReview.statementsSha256, statementCount: 1.5, nonBlankStatementCount: 1 },
    { statementsSha256: emptyStatementsSha256, statementCount: 1, nonBlankStatementCount: 1 },
  ]) {
    input.observed.ledger.migrations[0] = { ...entry, ...counts };
    assert.throws(() => compare(input), /statement counts must be present on every row/);
  }
  input.observed.ledger.migrations[0] = { ...entry, statementsSha256: emptyStatementsSha256,
    statementCount: 0, nonBlankStatementCount: 0 };
  assert.equal(compare(input).matchesStage, true);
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

test("retains only the reviewed extra identity while maintaining exact canonical coverage", () => {
  const historicalRows = [
    retained.observed,
    { ...retained.observed, statementsSha256: firstReview.statementsSha256 },
    { ...retained.observed, name: `${first.version}_${first.name}` },
  ];
  for (const observed of historicalRows) {
    const entry = { ...retained, observed };
    const input = retainedFixture(entry);
    input.observed.ledger.migrations.reverse();
    const result = compare(input);
    assert.equal(result.matchesStrictRelease, true);
    assert.equal(result.migrations.exactCount, 2);
    assert.equal(result.statementIntegrity.verifiedCanonicalCount, 2);
    assert.deepEqual(result.retainedEntries, [{
      observed: `${entry.observed.version}_${entry.observed.name}`,
      canonical: `${first.version}_${first.name}`,
      reviewEvidence: entry.reviewEvidence,
    }]);
    assert.deepEqual(result.aliases, []);

    delete input.review.retainedEntries;
    const unapproved = compare(input);
    assert.equal(unapproved.matchesStrictRelease, false);
    assert.deepEqual(unapproved.ledgerDifferences.unexpected, [`${entry.observed.version}_${entry.observed.name}`]);
    assert.equal(unapproved.retainedEntries, undefined);
  }

  const input = retainedFixture();
  input.review.aliases = [alias];
  input.review.canonicalStatements = [firstReview];
  input.observed.ledger.migrations[1] = alias.observed;
  const mixed = compare(input);
  assert.equal(mixed.matchesStrictRelease, true);
  assert.equal(mixed.migrations.exactCount, 1);
  assert.equal(mixed.aliases.length, 1);
  assert.equal(mixed.retainedEntries.length, 1);
  assert.equal(mixed.statementIntegrity.verifiedAliasDigestCount, 1);
});

test("retained entries require a separate exact canonical row with reviewed statement integrity", () => {
  const input = retainedFixture({ ...retained, observed: { ...retained.observed, statementsSha256: firstReview.statementsSha256 } });
  const canonical = input.observed.ledger.migrations.shift();
  const historicalIdentity = `${retained.observed.version}_${retained.observed.name}`;
  const canonicalIdentity = `${first.version}_${first.name}`;
  const missing = compare(input);
  assert.equal(missing.matchesStrictRelease, false);
  assert.deepEqual(missing.ledgerDifferences.missing, [canonicalIdentity]);
  assert.deepEqual(missing.ledgerDifferences.unverifiedRetainedCanonical, [{
    observed: historicalIdentity, canonical: canonicalIdentity,
  }]);
  assert.deepEqual(missing.retainedEntries, []);

  const canonicalAlias = { ...alias, canonical: retained.canonical };
  input.review.aliases = [canonicalAlias];
  input.observed.ledger.migrations.unshift(canonicalAlias.observed);
  const aliasWitness = compare(input);
  assert.equal(aliasWitness.aliases.length, 1);
  assert.equal(aliasWitness.matchesStage, false);
  assert.equal(aliasWitness.ledgerDifferences.unverifiedRetainedCanonical.length, 1);

  input.review.aliases = [];
  input.observed.ledger.migrations[0] = canonical;
  for (const digest of [null, retained.observed.statementsSha256]) {
    canonical.statementsSha256 = digest;
    const invalidWitness = compare(input);
    assert.equal(invalidWitness.matchesStrictRelease, false);
    assert.equal(invalidWitness.ledgerDifferences.unverifiedRetainedCanonical.length, 1);
    assert.deepEqual(invalidWitness.retainedEntries, []);
  }

  canonical.statementsSha256 = firstReview.statementsSha256;
  input.observed.ledger.migrations[1].statementsSha256 = null;
  const unrelated = compare(input);
  assert.equal(unrelated.matchesStage, true);
  assert.equal(unrelated.matchesStrictRelease, false);
  assert.deepEqual(unrelated.statementIntegrity.differences.missingCanonicalStatements, [`${second.version}_${second.name}`]);
});

test("empty statement arrays fail evidence for retained rows and their canonical companions", () => {
  const historicalIdentity = `${retained.observed.version}_${retained.observed.name}`;
  const canonicalIdentity = `${first.version}_${first.name}`;
  const emptyRetained = { ...retained, observed: { ...retained.observed, statementsSha256: emptyStatementsSha256 } };
  const missingHistoricalStatements = compare(retainedFixture(emptyRetained));
  assert.equal(missingHistoricalStatements.matchesStrictRelease, false);
  assert.deepEqual(missingHistoricalStatements.ledgerDifferences.retainedEntriesWithoutStatements, [historicalIdentity]);
  assert.deepEqual(missingHistoricalStatements.retainedEntries, []);

  const input = retainedFixture();
  input.review.canonicalStatements = [canonicalReview(first, emptyStatementsSha256), secondReview];
  input.observed.ledger.migrations[0].statementsSha256 = emptyStatementsSha256;
  const missingCanonicalStatements = compare(input);
  assert.equal(missingCanonicalStatements.matchesStrictRelease, false);
  assert.deepEqual(missingCanonicalStatements.ledgerDifferences.unverifiedRetainedCanonical, [{
    observed: historicalIdentity, canonical: canonicalIdentity,
  }]);
  assert.deepEqual(missingCanonicalStatements.retainedEntries, []);
});

test("counted all-blank statements invalidate retained history and companion evidence", () => {
  const input = retainedFixture();
  for (const row of input.observed.ledger.migrations) Object.assign(row, { statementCount: 2, nonBlankStatementCount: 1 });
  assert.equal(compare(input).matchesStrictRelease, true);

  input.observed.ledger.migrations[2].nonBlankStatementCount = 0;
  const missingHistory = compare(input);
  assert.equal(missingHistory.matchesStrictRelease, false);
  const historicalIdentity = `${retained.observed.version}_${retained.observed.name}`;
  assert.deepEqual(missingHistory.ledgerDifferences.retainedEntriesWithoutStatements, [historicalIdentity]);

  input.observed.ledger.migrations[2].nonBlankStatementCount = 1;
  input.observed.ledger.migrations[0].nonBlankStatementCount = 0;
  const missingCompanion = compare(input);
  assert.equal(missingCompanion.matchesStrictRelease, false);
  assert.deepEqual(missingCompanion.ledgerDifferences.unverifiedRetainedCanonical, [{
    observed: historicalIdentity, canonical: `${first.version}_${first.name}`,
  }]);
  assert.deepEqual(missingCompanion.retainedEntries, []);
});

test("reports exact historical row drift, duplicated observations and an unused retained review", () => {
  const input = retainedFixture();
  const history = input.observed.ledger.migrations.pop();
  const recorded = `${history.version}_${history.name}`;
  const unused = compare(input);
  assert.equal(unused.matchesStrictRelease, false);
  assert.deepEqual(unused.ledgerDifferences.unusedRetainedEntries, [recorded]);

  input.observed.ledger.migrations.push({ ...history, name: "synthetic_renamed_history" });
  const renamed = compare(input);
  assert.equal(renamed.matchesStrictRelease, false);
  assert.deepEqual(renamed.ledgerDifferences.unexpected, [`${history.version}_synthetic_renamed_history`]);
  assert.deepEqual(renamed.ledgerDifferences.unusedRetainedEntries, [recorded]);

  for (const statementsSha256 of [null, "d".repeat(64)]) {
    input.observed.ledger.migrations[2] = { ...history, statementsSha256 };
    const changed = compare(input);
    assert.equal(changed.matchesStrictRelease, false);
    assert.deepEqual(changed.ledgerDifferences.changedRetainedStatements, [recorded]);
  }

  input.observed.ledger.migrations[2] = history;
  input.observed.ledger.migrations.push(history);
  const duplicate = compare(input);
  assert.equal(duplicate.matchesStrictRelease, false);
  assert.deepEqual(duplicate.ledgerDifferences.duplicates, [recorded]);
});

test("rejects unbound, conflicting, or malformed retained reviews and requires both v2 catalogs", () => {
  const input = retainedFixture();
  const invalid = (entry, pattern) => assert.throws(() => compare({
    ...input, review: { ...input.review, retainedEntries: [entry] },
  }), pattern);
  invalid({ ...retained, reviewEvidence: "" }, /reviewEvidence/);
  invalid({ ...retained, observed: { ...retained.observed, statementsSha256: null } }, /both digests/);
  invalid({ ...retained, canonical: { ...retained.canonical, sqlSha256: "d".repeat(64) } }, /canonical file changed/);
  invalid({ ...retained, observed: { ...retained.observed, version: first.version } }, /distinct non-checkout version/);
  invalid({ ...retained, observed: { ...retained.observed, name: alias.observed.name } }, /canonical name/);
  invalid({ ...retained, observed: { ...retained.observed, name: `${second.version}_${first.name}` } },
    /exact filename stem/);
  const third = schemaMigrationPlan().selected[2];
  invalid({ ...retained, observed: { ...retained.observed, version: third.version } }, /distinct non-checkout version/);
  invalid({ ...retained, canonical: third }, /outside the phase/);

  assert.throws(() => compare(fixture({ retainedEntries: [retained] })), /strict canonical statement reviews/);
  assert.throws(() => compare(fixture({ retainedEntries: null })), /must be an array/);
  assert.throws(() => compare(fixture({ retainedEntries: [retained], canonicalStatements: [secondReview] })),
    /independent canonical statement review/);
  assert.throws(() => compare(fixture({ retainedEntries: [retained, retained], canonicalStatements: [firstReview] })),
    /Duplicate or alias-conflicting/);
  const overlappingAlias = { ...alias, observed: { ...alias.observed, version: retained.observed.version } };
  assert.throws(() => compare(fixture({
    retainedEntries: [retained], aliases: [overlappingAlias], canonicalStatements: [firstReview],
  })), /Duplicate or alias-conflicting/);
  assert.throws(() => compare(fixture({ retainedEntries: [retained], canonicalStatements: [firstReview] }, 1)),
    /Strict release requires two catalog inventory v2 captures/);

  input.observed.inventory.relations.push({ identity: "public.synthetic_catalog_drift", kind: "r", view: null });
  const drift = compare(input);
  assert.equal(drift.catalog.matches, false);
  assert.equal(drift.matchesStrictRelease, false);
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
    input.observed.ledger.migrations.push(retained.observed);
    assert.equal(run().status, 1);
    input.review.retainedEntries = [retained];
    const strictRetained = run();
    assert.equal(strictRetained.status, 0, strictRetained.stderr);
    assert.equal(JSON.parse(strictRetained.stdout).retainedEntries.length, 1);
    input.review.retainedEntries = [{ ...retained, reviewEvidence: "" }];
    assert.equal(run().status, 2);
    delete input.review.retainedEntries;
    input.observed.ledger.migrations.pop();
    input.observed.ledger.migrations.pop();
    assert.equal(run().status, 1);
    input.review.phase = { expandThrough: second.version };
    assert.equal(run().status, 2);
    input.review.phase = phase;
    input.observed.inventory.formatVersion = 1;
    const oldCatalog = run();
    assert.equal(oldCatalog.status, 2);
    assert.match(oldCatalog.stderr, /Strict release requires two catalog inventory v2 captures/);
    Object.assign(input, storageFixture());
    assert.equal(run().status, 0);
    delete input.observed.storageBuckets;
    const missingBuckets = run();
    assert.equal(missingBuckets.status, 1);
    assert.equal(JSON.parse(missingBuckets.stdout).storageBuckets.captureMissing, true);
    const bucketSql = spawnSync(process.execPath,
      [resolve(import.meta.dirname, "reconcile-migration-ledger.mjs"), "--sql-with-storage-buckets"], { encoding: "utf8" });
    assert.equal(bucketSql.status, 0, bucketSql.stderr);
    assert.equal(bucketSql.stdout, migrationObservationWithStorageBucketsSql);
    for (const [flag, query] of [
      ["--sql-with-statement-counts", migrationObservationWithStatementCountsSql],
      ["--sql-with-storage-buckets-and-statement-counts", migrationObservationWithStorageBucketsAndStatementCountsSql],
    ]) {
      const capture = spawnSync(process.execPath,
        [resolve(import.meta.dirname, "reconcile-migration-ledger.mjs"), flag], { encoding: "utf8" });
      assert.equal(capture.status, 0, capture.stderr);
      assert.equal(capture.stdout, query);
      assert.match(query, /'nonBlankStatementCount',case when statements is null then null/);
    }
    assert.doesNotMatch(migrationObservationSql, /'statementCount'/);
    assert.doesNotMatch(migrationObservationWithStorageBucketsSql, /'statementCount'/);
    Object.assign(input, storageAccessFixture());
    assert.equal(run().status, 0);
    delete input.observed.storageRelations;
    const missingRelations = run();
    assert.equal(missingRelations.status, 1);
    assert.equal(JSON.parse(missingRelations.stdout).storageRelations.captureMissing, true);
    const accessSql = spawnSync(process.execPath,
      [resolve(import.meta.dirname, "reconcile-migration-ledger.mjs"), "--sql-with-storage-access"], { encoding: "utf8" });
    assert.equal(accessSql.status, 0, accessSql.stderr);
    assert.equal(accessSql.stdout, migrationObservationWithStorageAccessSql);
    assert.match(accessSql.stdout, /^\s*begin read only;/);
    assert.match(accessSql.stdout, /r\.relname in \('buckets','objects'\)/);
    assert.match(accessSql.stdout, /'storageBuckets'/);
    assert.match(accessSql.stdout, /'nonBlankStatementCount'/);
    assert.doesNotMatch(migrationObservationWithStorageBucketsAndStatementCountsSql, /'storageRelations'/);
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
    assert.equal(observed.ledger.migrations.find(({ version }) => version === first.version).statementsSha256, null);
    const captureCounts = () => JSON.parse(psql(database, migrationObservationWithStatementCountsSql, { script: true }));
    const counts = captureCounts();
    const row = (capture, version) => capture.ledger.migrations.find((entry) => entry.version === version);
    assert.deepEqual(row(counts, first.version), { ...exact(first), statementCount: null, nonBlankStatementCount: null });
    assert.deepEqual(row(counts, alias.observed.version), { ...synthetic, statementCount: 1, nonBlankStatementCount: 1 });
    assert.doesNotMatch(JSON.stringify(counts), /synthetic history/);
    assert.deepEqual(counts.inventory, observed.inventory);
    psql(database, `update supabase_migrations.schema_migrations set statements='{}'::text[] where version='${first.version}'`);
    const empty = row(captureCounts(), first.version);
    assert.deepEqual(empty, { ...exact(first), statementsSha256: emptyStatementsSha256, statementCount: 0, nonBlankStatementCount: 0 });
    psql(database, `update supabase_migrations.schema_migrations set statements=array[null::text, '', ' '||chr(9)||chr(10)] where version='${first.version}'`);
    const blank = row(captureCounts(), first.version);
    assert.match(blank.statementsSha256, /^[a-f0-9]{64}$/);
    assert.equal(blank.statementCount, 3);
    assert.equal(blank.nonBlankStatementCount, 0);
    const captureStorageAccess = () => JSON.parse(psql(database, migrationObservationWithStorageAccessSql, { script: true }));
    const access = captureStorageAccess();
    assert.deepEqual(access.storageRelations.map(({ identity }) => identity), [bucketRelation.identity, objectRelation.identity]);
    const objects = access.storageRelations[1];
    assert.equal(objects.rowLevelSecurity, true);
    assert.equal(objects.grants.anon.includes("SELECT"), false);
    const storageReview = { ...review, storageRelations: access.storageRelations };
    assert.equal(reconcileMigrationLedger(storageReview, expected, access).storageRelations.matches, true);
    const force = objects.forceRowLevelSecurity ? "no force" : "force";
    const restoreForce = objects.forceRowLevelSecurity ? "force" : "no force";
    try {
      psql(database, `alter table storage.objects ${force} row level security; grant select on storage.objects to anon`);
      const drift = captureStorageAccess();
      assert.deepEqual(drift.inventory, access.inventory);
      assert.deepEqual(drift.storageBuckets, access.storageBuckets);
      const reported = reconcileMigrationLedger(storageReview, expected, drift);
      assert.equal(reported.matchesStage, true);
      assert.equal(reported.storageRelations.matches, false);
      assert.deepEqual(reported.storageRelations.changed, [{ identity: objects.identity, fields: ["forceRowLevelSecurity", "grants.anon"] }]);
    } finally {
      psql(database, `alter table storage.objects ${restoreForce} row level security; revoke select on storage.objects from anon`);
    }
    assert.deepEqual(captureStorageAccess().storageRelations, access.storageRelations);
    psql(database, "create table public.synthetic_catalog_drift(id integer)");
    assert.equal(reconcileMigrationLedger(review, expected, capture()).matchesStage, false);
    console.log(JSON.stringify({ postgres, expand: staged.selected.length, contracts: 0, sha256: migrations.sha256, aliases: result.aliases.length }));
  });
});
