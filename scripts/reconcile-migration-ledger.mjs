import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { compareInventories, currentInventoryFormatVersion, inventoryQuery } from "./schema-inventory.mjs";
import { reviewedMigrationPhase, schemaMigrationPlan } from "./schema-migration-plan.mjs";

const versionPattern = /^\d{14}$/;
const namePattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,180}$/;
const sha256Pattern = /^[a-f0-9]{64}$/;
const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
const validIdentity = (row) => matches(versionPattern, row?.version) && matches(namePattern, row?.name);
const validStatementsDigest = (value) => value === null || matches(sha256Pattern, value);
const hasReviewEvidence = (entry) => typeof entry.reviewEvidence === "string" && !!entry.reviewEvidence.trim();
const identity = ({ version, name }) => `${version}_${name}`;

// One read-only statement keeps ledger rows and catalog definitions in the same MVCC snapshot.
// Recorded SQL stays in the database. Compare its text[] digest to a reviewed observation only.
export const migrationObservationSql = `
begin read only;
set local search_path = pg_catalog;
select jsonb_build_object(
  'capturedAt',statement_timestamp(),
  'ledger',(select jsonb_build_object('formatVersion',1,'migrations',coalesce(jsonb_agg(jsonb_build_object(
    'version',version,'name',name,
    'statementsSha256',encode(sha256(convert_to(to_jsonb(statements)::text,'UTF8')),'hex')
  ) order by version collate "C",name collate "C"),'[]'::jsonb)) from supabase_migrations.schema_migrations),
  'inventory',(${inventoryQuery})
) as observation;
rollback;
`;

function indexReviewedAliases(aliases, selectedByVersion, checkoutByVersion) {
  if (!Array.isArray(aliases)) throw new Error("Review plan needs an explicit aliases array.");
  const aliasesByObserved = new Map();
  const observedVersions = new Set();
  const targets = new Set();
  for (const entry of aliases) {
    if (!validIdentity(entry?.canonical) || !validIdentity(entry?.observed)
      || !validStatementsDigest(entry.observed.statementsSha256)
      || !matches(sha256Pattern, entry.canonical.sqlSha256)
      || !hasReviewEvidence(entry)) {
      throw new Error("Each alias needs exact identities, reviewed digests, and a reviewEvidence reference.");
    }
    const { canonical, observed } = entry;
    const local = selectedByVersion.get(canonical.version);
    const recorded = identity(observed);
    if (!local || local.name !== canonical.name || local.sqlSha256 !== canonical.sqlSha256) {
      throw new Error(`Alias target is outside the phase or its canonical file changed: ${identity(canonical)}.`);
    }
    const canonicalWithObservedVersion = checkoutByVersion.get(observed.version);
    if (recorded === identity(canonical) || (canonicalWithObservedVersion && canonicalWithObservedVersion !== local)) {
      throw new Error(`Alias uses an exact or conflicting canonical identity: ${recorded}.`);
    }
    if (observedVersions.has(observed.version) || targets.has(canonical.version)) {
      throw new Error(`Duplicate alias source or canonical target: ${recorded}.`);
    }
    aliasesByObserved.set(recorded, entry);
    observedVersions.add(observed.version);
    targets.add(canonical.version);
  }
  return aliasesByObserved;
}

function checkStatementIntegrity(reviews, selectedByVersion, exactRows, usedAliases, aliasesByObserved) {
  if (!Array.isArray(reviews)) throw new Error("canonicalStatements must be an array of reviewed evidence.");
  const expected = new Map();
  for (const entry of reviews) {
    if (!validIdentity(entry) || !matches(sha256Pattern, entry.sqlSha256)
      || !matches(sha256Pattern, entry.statementsSha256) || !hasReviewEvidence(entry)) {
      throw new Error("Each canonical statement review needs an exact identity, both digests, and a reviewEvidence reference.");
    }
    const recorded = identity(entry);
    const local = selectedByVersion.get(entry.version);
    if (!local || local.name !== entry.name || local.sqlSha256 !== entry.sqlSha256) {
      throw new Error(`Canonical statement review is outside the phase or its SQL file changed: ${recorded}.`);
    }
    if (expected.has(recorded)) throw new Error(`Duplicate canonical statement review: ${recorded}.`);
    expected.set(recorded, entry.statementsSha256);
  }

  const missingCanonicalStatements = [];
  const unreviewedCanonicalStatements = [];
  const changedCanonicalStatements = [];
  let verifiedCanonicalCount = 0;
  for (const row of exactRows) {
    const recorded = identity(row);
    const reviewedDigest = expected.get(recorded);
    expected.delete(recorded);
    if (row.statementsSha256 === null) {
      missingCanonicalStatements.push(recorded);
    } else if (reviewedDigest === undefined) {
      unreviewedCanonicalStatements.push(recorded);
    } else if (row.statementsSha256 !== reviewedDigest) {
      changedCanonicalStatements.push(recorded);
    } else {
      verifiedCanonicalCount += 1;
    }
  }
  const aliasesWithoutStatements = [...usedAliases].filter((recorded) =>
    aliasesByObserved.get(recorded).observed.statementsSha256 === null);
  const unusedCanonicalReviews = [...expected.keys()].sort();
  const differences = { missingCanonicalStatements, unreviewedCanonicalStatements, changedCanonicalStatements,
    aliasesWithoutStatements, unusedCanonicalReviews };
  return {
    matches: Object.values(differences).every((items) => items.length === 0),
    verifiedCanonicalCount,
    verifiedAliasDigestCount: usedAliases.size - aliasesWithoutStatements.length,
    differences,
  };
}

export function reconcileMigrationLedger(review, expectedCatalog, observed) {
  const phase = reviewedMigrationPhase(review);
  const { selected, pending, counts, sha256 } = schemaMigrationPlan(phase);
  if (selected.length === 0) throw new Error("Review plan must select at least one migration.");
  if (!isDeepStrictEqual(expectedCatalog?.migrations, { counts, sha256 })) {
    throw new Error("Expected native catalog does not match the reviewed migration phase and current checkout.");
  }
  if (review.canonicalStatements !== undefined
    && (expectedCatalog?.inventory?.formatVersion !== currentInventoryFormatVersion
      || observed?.inventory?.formatVersion !== currentInventoryFormatVersion)) {
    throw new Error(`Strict release requires two catalog inventory v${currentInventoryFormatVersion} captures for this phase.`);
  }
  const rows = observed?.ledger?.migrations;
  if (observed?.ledger?.formatVersion !== 1 || !Array.isArray(rows) || rows.some((row) =>
    !validIdentity(row) || !validStatementsDigest(row.statementsSha256))) {
    throw new Error("Observed ledger needs exact version/name pairs and captured statement digests or null.");
  }
  const selectedByVersion = new Map(selected.map((row) => [row.version, row]));
  const checkoutByVersion = new Map([...selected, ...pending].map((row) => [row.version, row]));
  const aliasesByObserved = indexReviewedAliases(review.aliases, selectedByVersion, checkoutByVersion);
  const catalog = compareInventories(expectedCatalog, observed);

  const seenVersions = new Set();
  const seenCanonical = new Set();
  const usedAliases = new Set();
  const aliases = [];
  const unexpected = [];
  const duplicates = [];
  const changedAliasStatements = [];
  const exactRows = [];
  for (const row of rows) {
    const recorded = identity(row);
    if (seenVersions.has(row.version)) {
      duplicates.push(recorded);
      continue;
    }
    seenVersions.add(row.version);
    const alias = aliasesByObserved.get(recorded);
    const local = selectedByVersion.get(row.version);
    if (alias && alias.observed.statementsSha256 !== row.statementsSha256) {
      changedAliasStatements.push(recorded);
      continue;
    }
    const target = alias?.canonical ?? (local?.name === row.name ? local : null);
    if (!target) {
      unexpected.push(recorded);
      continue;
    }
    if (seenCanonical.has(target.version)) {
      duplicates.push(recorded);
      continue;
    }
    seenCanonical.add(target.version);
    if (alias) {
      usedAliases.add(recorded);
      aliases.push({ observed: recorded, canonical: identity(target), reviewEvidence: alias.reviewEvidence });
    } else {
      exactRows.push(row);
    }
  }
  const missing = selected.filter((row) => !seenCanonical.has(row.version)).map(identity);
  const unusedAliases = [...aliasesByObserved.keys()].filter((recorded) => !usedAliases.has(recorded)).sort();
  const matchesStage = catalog.matches && [missing, unexpected, duplicates, changedAliasStatements, unusedAliases]
    .every((items) => items.length === 0);
  const statementIntegrity = review.canonicalStatements === undefined ? null
    : checkStatementIntegrity(review.canonicalStatements, selectedByVersion, exactRows, usedAliases, aliasesByObserved);
  return {
    matchesStage,
    phase,
    migrations: { counts, sha256, exactCount: exactRows.length, pendingInCheckout: pending.length },
    aliases,
    ledgerDifferences: { missing, unexpected, duplicates, changedAliasStatements, unusedAliases },
    catalog,
    ...(statementIntegrity && { matchesStrictRelease: matchesStage && statementIntegrity.matches, statementIntegrity }),
  };
}

function readJson(file, label) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error(`Could not read the ${label} JSON file.`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length === 1 && args[0] === "--sql") {
      process.stdout.write(migrationObservationSql);
    } else {
      if (args.length !== 3) throw new Error("Use node scripts/reconcile-migration-ledger.mjs <review-plan.json> <expected-catalog.json> <observed.json>, or use --sql.");
      const report = reconcileMigrationLedger(readJson(args[0], "review plan"), readJson(args[1], "expected catalog"), readJson(args[2], "observation"));
      console.log(JSON.stringify(report, null, 2));
      if (!(report.matchesStrictRelease ?? report.matchesStage)) process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
