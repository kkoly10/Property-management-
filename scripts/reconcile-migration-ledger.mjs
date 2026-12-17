import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { isCliEntrypoint } from "./is-cli-entrypoint.mjs";
import { compareInventories, currentInventoryFormatVersion, inventoryQuery } from "./schema-inventory.mjs";
import { reviewedMigrationPhase, schemaMigrationPlan } from "./schema-migration-plan.mjs";

const versionPattern = /^\d{14}$/;
const namePattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,180}$/;
const sha256Pattern = /^[a-f0-9]{64}$/;
const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
const validIdentity = (row) => matches(versionPattern, row?.version) && matches(namePattern, row?.name);
const validStatementsDigest = (value) => value === null || matches(sha256Pattern, value);
// PostgreSQL renders an empty statements array as the two JSON bytes `[]`.
const emptyStatementsDigest = createHash("sha256").update("[]").digest("hex");
const hasStatementCounts = (row) => Object.hasOwn(row, "statementCount") || Object.hasOwn(row, "nonBlankStatementCount");
const hasRecordedStatements = (row) => row && row.statementsSha256 !== null
  && row.statementsSha256 !== emptyStatementsDigest && row.nonBlankStatementCount !== 0;
const hasReviewEvidence = (entry) => typeof entry.reviewEvidence === "string" && !!entry.reviewEvidence.trim();
const identity = ({ version, name }) => `${version}_${name}`;
const storageBucketMigrations = new Map([
  ["private-documents", "20260720113426"],
  ["private-rental-evidence", "20261123055139"],
]);
const storageRelationNames = ["buckets", "objects"];
const storageRelationIdentities = storageRelationNames.map((name) => `storage.${name}`);
const storageApiRoles = ["anon", "authenticated", "service_role"];
const storageGrantRoles = [...storageApiRoles, "PUBLIC"];
const storageTablePrivileges = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER", "MAINTAIN"];
const storageRelationFields = ["owner", "rowLevelSecurity", "forceRowLevelSecurity"];

const storageBucketSettingsQuery = `select coalesce(jsonb_agg(jsonb_build_object(
    'id',id,'public',public,'fileSizeLimit',file_size_limit,'allowedMimeTypes',allowed_mime_types
  ) order by id collate "C"),'[]'::jsonb)
  from storage.buckets where id in (${[...storageBucketMigrations.keys()].map((id) => `'${id}'`).join(",")})`;

const storageObservationFields = `,\n  'storageBuckets',(${storageBucketSettingsQuery})`;
const storageRelationAccessQuery = `select coalesce(jsonb_agg(jsonb_build_object(
    'identity',n.nspname || '.' || r.relname,
    'owner',pg_get_userbyid(r.relowner),
    'rowLevelSecurity',r.relrowsecurity,
    'forceRowLevelSecurity',r.relforcerowsecurity,
    'grants',(select jsonb_object_agg(api.role,(select coalesce(jsonb_agg(allowed.privilege order by allowed.privilege collate "C"),'[]'::jsonb)
      from unnest(array[${storageTablePrivileges.map((privilege) => `'${privilege}'`).join(",")}]) as allowed(privilege)
      where has_table_privilege(api.role,r.oid,allowed.privilege)))
      from (values ${storageApiRoles.map((role) => `('${role}')`).join(",")}) as api(role))
    || jsonb_build_object('PUBLIC',(select coalesce(jsonb_agg(privilege_type order by privilege_type collate "C"),'[]'::jsonb)
      from (select distinct acl.privilege_type from aclexplode(coalesce(r.relacl,acldefault('r',r.relowner))) acl
        where acl.grantee=0) as public_grants))
  ) order by r.relname collate "C"),'[]'::jsonb)
  from pg_class r join pg_namespace n on n.oid=r.relnamespace
  where n.nspname='storage' and r.relkind in ('r','p') and r.relname in (${storageRelationNames.map((name) => `'${name}'`).join(",")})`;
const storageAccessFields = `,\n  'storageRelations',(${storageRelationAccessQuery})`;
const statementCountFields = `,
    'statementCount',cardinality(statements),
    'nonBlankStatementCount',case when statements is null then null else (
      select count(*) from unnest(statements) as recorded(statement) where statement ~ '[^[:space:]]'
    ) end`;

// One read-only statement keeps ledger rows and catalog definitions in the same MVCC snapshot.
// Recorded SQL stays in the database. Compare its text[] digest to a reviewed observation only.
function observationSql(extraFields = "", extraLedgerFields = "") {
  return `
begin read only;
set local search_path = pg_catalog;
select jsonb_build_object(
  'capturedAt',statement_timestamp(),
  'ledger',(select jsonb_build_object('formatVersion',1,'migrations',coalesce(jsonb_agg(jsonb_build_object(
    'version',version,'name',name,
    'statementsSha256',encode(sha256(convert_to(to_jsonb(statements)::text,'UTF8')),'hex')${extraLedgerFields}
  ) order by version collate "C",name collate "C"),'[]'::jsonb)) from supabase_migrations.schema_migrations),
  'inventory',(${inventoryQuery})${extraFields}
) as observation;
rollback;
`;
}

export const migrationObservationSql = observationSql();
export const migrationObservationWithStorageBucketsSql = observationSql(storageObservationFields);
export const migrationObservationWithStatementCountsSql = observationSql("", statementCountFields);
export const migrationObservationWithStorageBucketsAndStatementCountsSql = observationSql(storageObservationFields, statementCountFields);
export const migrationObservationWithStorageAccessSql = observationSql(storageObservationFields + storageAccessFields, statementCountFields);

function validStatementCounts({ statementsSha256, statementCount, nonBlankStatementCount }) {
  if (statementsSha256 === null) return statementCount === null && nonBlankStatementCount === null;
  return Number.isSafeInteger(statementCount) && statementCount >= 0
    && Number.isSafeInteger(nonBlankStatementCount) && nonBlankStatementCount >= 0
    && nonBlankStatementCount <= statementCount
    && (statementCount === 0) === (statementsSha256 === emptyStatementsDigest);
}

function indexStorageBuckets(rows, label) {
  if (!Array.isArray(rows)) throw new Error(`${label} storageBuckets must be an array.`);
  const buckets = new Map();
  for (const row of rows) {
    if (!storageBucketMigrations.has(row?.id)) throw new Error(`${label} storage bucket is outside the reviewed scope.`);
    if (buckets.has(row.id)) throw new Error(`${label} storage bucket is duplicated: ${row.id}.`);
    buckets.set(row.id, row);
  }
  return buckets;
}

function compareStorageBuckets(reviewed, captured, selectedByVersion) {
  const expectedIds = [...storageBucketMigrations].filter(([, version]) => selectedByVersion.has(version)).map(([id]) => id);
  const expected = indexStorageBuckets(reviewed, "Reviewed");
  if (expected.size !== expectedIds.length || expectedIds.some((id) => !expected.has(id))) {
    throw new Error("Reviewed storageBuckets must cover exactly the buckets established in the migration phase.");
  }
  for (const { id, public: visibility, fileSizeLimit, allowedMimeTypes } of expected.values()) {
    if (visibility !== false || !Number.isSafeInteger(fileSizeLimit) || fileSizeLimit <= 0
      || !Array.isArray(allowedMimeTypes) || allowedMimeTypes.length === 0
      || allowedMimeTypes.some((mime) => typeof mime !== "string" || !mime || mime !== mime.trim())
      || new Set(allowedMimeTypes).size !== allowedMimeTypes.length) {
      throw new Error(`Reviewed storage bucket ${id} needs private visibility, a byte limit, and a unique MIME allowlist.`);
    }
  }

  const captureMissing = captured == null;
  const observed = indexStorageBuckets(captureMissing ? [] : captured, "Observed");
  const missing = expectedIds.filter((id) => !observed.has(id));
  const unexpected = [...observed.keys()].filter((id) => !expected.has(id)).sort();
  const changed = expectedIds.flatMap((id) => {
    if (!observed.has(id)) return [];
    const actual = observed.get(id);
    const desired = expected.get(id);
    const fields = [];
    if (actual.public !== desired.public) fields.push("public");
    if (actual.fileSizeLimit !== desired.fileSizeLimit) fields.push("fileSizeLimit");
    if (!Array.isArray(actual.allowedMimeTypes) || actual.allowedMimeTypes.some((mime) => typeof mime !== "string")
      || !isDeepStrictEqual([...actual.allowedMimeTypes].sort(), [...desired.allowedMimeTypes].sort())) {
      fields.push("allowedMimeTypes");
    }
    return fields.length ? [{ id, fields }] : [];
  });
  const matches = !captureMissing && !missing.length && !unexpected.length && !changed.length;
  return { matches, captureMissing, missing, unexpected, changed };
}

function hasExactFields(value, fields) {
  return value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
}

function indexStorageRelations(rows, label) {
  if (!Array.isArray(rows)) throw new Error(`${label} storageRelations must be an array.`);
  const relations = new Map();
  for (const row of rows) {
    if (!storageRelationIdentities.includes(row?.identity)) throw new Error(`${label} Storage relation is outside the reviewed scope.`);
    if (relations.has(row.identity)) throw new Error(`${label} Storage relation is duplicated: ${row.identity}.`);
    if (!hasExactFields(row, ["identity", ...storageRelationFields, "grants"])
      || typeof row.owner !== "string" || row.owner.length === 0
      || typeof row.rowLevelSecurity !== "boolean" || typeof row.forceRowLevelSecurity !== "boolean"
      || !hasExactFields(row.grants, storageGrantRoles)
      || Object.values(row.grants).some((grants) => !Array.isArray(grants)
        || grants.some((privilege) => !storageTablePrivileges.includes(privilege))
        || new Set(grants).size !== grants.length)) {
      throw new Error(`${label} Storage relation ${row.identity} needs an owner, RLS flags and exact table grants for each API role and PUBLIC.`);
    }
    relations.set(row.identity, row);
  }
  return relations;
}

function compareStorageRelations(reviewed, captured) {
  const expected = indexStorageRelations(reviewed, "Reviewed");
  if (expected.size !== storageRelationIdentities.length) {
    throw new Error("Reviewed storageRelations must cover storage.buckets and storage.objects.");
  }
  const captureMissing = captured == null;
  const observed = indexStorageRelations(captureMissing ? [] : captured, "Observed");
  const missing = storageRelationIdentities.filter((name) => !observed.has(name));
  const changed = [...observed.keys()].sort().flatMap((identity) => {
    const actual = observed.get(identity);
    const desired = expected.get(identity);
    const fields = storageRelationFields.filter((field) => actual[field] !== desired[field]);
    for (const role of storageGrantRoles) {
      if (!isDeepStrictEqual([...actual.grants[role]].sort(), [...desired.grants[role]].sort())) fields.push(`grants.${role}`);
    }
    return fields.length ? [{ identity, fields }] : [];
  });
  const matches = !captureMissing && !missing.length && !changed.length;
  return { matches, captureMissing, missing, changed };
}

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

function indexCanonicalStatementReviews(reviews, selectedByVersion) {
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
  return expected;
}

function checkStatementIntegrity(expected, exactRows, usedAliases) {
  const unused = new Set(expected.keys());
  const missingCanonicalStatements = [];
  const unreviewedCanonicalStatements = [];
  const changedCanonicalStatements = [];
  let verifiedCanonicalCount = 0;
  for (const row of exactRows) {
    const recorded = identity(row);
    const reviewedDigest = expected.get(recorded);
    unused.delete(recorded);
    if (!hasRecordedStatements(row)) {
      missingCanonicalStatements.push(recorded);
    } else if (reviewedDigest === undefined) {
      unreviewedCanonicalStatements.push(recorded);
    } else if (row.statementsSha256 !== reviewedDigest) {
      changedCanonicalStatements.push(recorded);
    } else {
      verifiedCanonicalCount += 1;
    }
  }
  const aliasesWithoutStatements = [...usedAliases.values()].filter((row) => !hasRecordedStatements(row)).map(identity);
  const unusedCanonicalReviews = [...unused].sort();
  const differences = { missingCanonicalStatements, unreviewedCanonicalStatements, changedCanonicalStatements,
    aliasesWithoutStatements, unusedCanonicalReviews };
  return {
    matches: Object.values(differences).every((items) => items.length === 0),
    verifiedCanonicalCount,
    verifiedAliasDigestCount: usedAliases.size - aliasesWithoutStatements.length,
    differences,
  };
}

function indexReviewedRetainedEntries(entries, selectedByVersion, checkoutByVersion, aliasesByObserved, canonicalReviews) {
  if (!Array.isArray(entries)) throw new Error("retainedEntries must be an array of reviewed historical ledger entries.");
  if (entries.length && !canonicalReviews) throw new Error("Retained entries require strict canonical statement reviews.");

  const aliasVersions = new Set(Array.from(aliasesByObserved.values(), (entry) => entry.observed.version));
  const retained = new Map();
  const retainedVersions = new Set();
  for (const entry of entries) {
    if (!validIdentity(entry?.observed) || !validIdentity(entry?.canonical)
      || !matches(sha256Pattern, entry.observed.statementsSha256)
      || !matches(sha256Pattern, entry.canonical.sqlSha256) || !hasReviewEvidence(entry)) {
      throw new Error("Each retained entry needs exact identities, both digests, and a reviewEvidence reference.");
    }
    const { observed, canonical } = entry;
    const recorded = identity(observed);
    const local = selectedByVersion.get(canonical.version);
    if (!local || local.name !== canonical.name || local.sqlSha256 !== canonical.sqlSha256) {
      throw new Error(`Retained entry target is outside the phase or its canonical file changed: ${identity(canonical)}.`);
    }
    const matchesCanonicalName = observed.name === local.name || observed.name === identity(local);
    if (!matchesCanonicalName || checkoutByVersion.has(observed.version)) {
      throw new Error(`Retained entry needs the canonical name or exact filename stem at a distinct non-checkout version: ${recorded}.`);
    }
    if (aliasVersions.has(observed.version) || retainedVersions.has(observed.version)) {
      throw new Error(`Duplicate or alias-conflicting retained entry version: ${recorded}.`);
    }
    if (!canonicalReviews.has(identity(canonical))) {
      throw new Error(`Retained entry needs an independent canonical statement review: ${identity(canonical)}.`);
    }
    retainedVersions.add(observed.version);
    retained.set(recorded, entry);
  }
  return retained;
}

function checkRetainedEntries(reviews, observedRows, exactRows, canonicalReviews) {
  const exactByVersion = new Map(exactRows.map((row) => [row.version, row]));
  const retainedEntries = [];
  const retainedEntriesWithoutStatements = [];
  const changedRetainedStatements = [];
  const unusedRetainedEntries = [];
  const unverifiedRetainedCanonical = [];

  for (const [recorded, { observed, canonical, reviewEvidence }] of reviews) {
    const row = observedRows.get(recorded);
    const canonicalRow = exactByVersion.get(canonical.version);
    if (!row) {
      unusedRetainedEntries.push(recorded);
    } else if (row.statementsSha256 !== observed.statementsSha256) {
      changedRetainedStatements.push(recorded);
    } else if (!hasRecordedStatements(row)) {
      retainedEntriesWithoutStatements.push(recorded);
    } else if (!hasRecordedStatements(canonicalRow) || canonicalRow.statementsSha256 !== canonicalReviews.get(identity(canonical))) {
      unverifiedRetainedCanonical.push({ observed: recorded, canonical: identity(canonical) });
    } else {
      retainedEntries.push({ observed: recorded, canonical: identity(canonical), reviewEvidence });
    }
  }
  return {
    retainedEntries,
    differences: {
      changedRetainedStatements, unusedRetainedEntries, unverifiedRetainedCanonical,
      ...(retainedEntriesWithoutStatements.length > 0 && { retainedEntriesWithoutStatements }),
    },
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
  if (rows.some(hasStatementCounts) && !rows.every(validStatementCounts)) {
    throw new Error("Observed ledger statement counts must be present on every row and agree with the recorded digests.");
  }
  const selectedByVersion = new Map(selected.map((row) => [row.version, row]));
  const checkoutByVersion = new Map([...selected, ...pending].map((row) => [row.version, row]));
  const storageBuckets = review.storageBuckets === undefined ? null
    : compareStorageBuckets(review.storageBuckets, observed.storageBuckets, selectedByVersion);
  const storageRelations = review.storageRelations === undefined ? null
    : compareStorageRelations(review.storageRelations, observed.storageRelations);
  const canonicalReviews = review.canonicalStatements === undefined ? null
    : indexCanonicalStatementReviews(review.canonicalStatements, selectedByVersion);
  const aliasesByObserved = indexReviewedAliases(review.aliases, selectedByVersion, checkoutByVersion);
  const retainedByObserved = indexReviewedRetainedEntries(
    review.retainedEntries === undefined ? [] : review.retainedEntries,
    selectedByVersion, checkoutByVersion, aliasesByObserved, canonicalReviews,
  );
  const catalog = compareInventories(expectedCatalog, observed);

  const seenVersions = new Set();
  const seenCanonical = new Set();
  const usedAliases = new Map();
  const aliases = [];
  const unexpected = [];
  const duplicates = [];
  const changedAliasStatements = [];
  const exactRows = [];
  const observedRetained = new Map();
  for (const row of rows) {
    const recorded = identity(row);
    if (seenVersions.has(row.version)) {
      duplicates.push(recorded);
      continue;
    }
    seenVersions.add(row.version);
    if (retainedByObserved.has(recorded)) {
      observedRetained.set(recorded, row);
      continue;
    }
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
      usedAliases.set(recorded, row);
      aliases.push({ observed: recorded, canonical: identity(target), reviewEvidence: alias.reviewEvidence });
    } else {
      exactRows.push(row);
    }
  }
  const missing = selected.filter((row) => !seenCanonical.has(row.version)).map(identity);
  const unusedAliases = [...aliasesByObserved.keys()].filter((recorded) => !usedAliases.has(recorded)).sort();
  const retained = retainedByObserved.size
    ? checkRetainedEntries(retainedByObserved, observedRetained, exactRows, canonicalReviews) : null;
  const ledgerDifferences = { missing, unexpected, duplicates, changedAliasStatements, unusedAliases, ...retained?.differences };
  const matchesStage = catalog.matches && Object.values(ledgerDifferences).every((items) => items.length === 0);
  const statementIntegrity = canonicalReviews
    ? checkStatementIntegrity(canonicalReviews, exactRows, usedAliases) : null;
  return {
    matchesStage,
    phase,
    migrations: { counts, sha256, exactCount: exactRows.length, pendingInCheckout: pending.length },
    aliases,
    ledgerDifferences,
    catalog,
    ...(retained && { retainedEntries: retained.retainedEntries }),
    ...(statementIntegrity && {
      matchesStrictRelease: matchesStage && statementIntegrity.matches && (storageBuckets?.matches ?? true) && (storageRelations?.matches ?? true),
      statementIntegrity,
    }),
    ...(storageBuckets && { storageBuckets }),
    ...(storageRelations && { storageRelations }),
  };
}

function readJson(file, label) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error(`Could not read the ${label} JSON file.`);
  }
}

if (isCliEntrypoint(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const captureQueries = new Map([
      ["--sql", migrationObservationSql],
      ["--sql-with-storage-buckets", migrationObservationWithStorageBucketsSql],
      ["--sql-with-statement-counts", migrationObservationWithStatementCountsSql],
      ["--sql-with-storage-buckets-and-statement-counts", migrationObservationWithStorageBucketsAndStatementCountsSql],
      ["--sql-with-storage-access", migrationObservationWithStorageAccessSql],
    ]);
    if (args.length === 1 && captureQueries.has(args[0])) {
      process.stdout.write(captureQueries.get(args[0]));
    } else {
      if (args.length !== 3) throw new Error(`Use node scripts/reconcile-migration-ledger.mjs <review-plan.json> <expected-catalog.json> <observed.json>, or use one capture flag: ${[...captureQueries.keys()].join(", ")}.`);
      const report = reconcileMigrationLedger(readJson(args[0], "review plan"), readJson(args[1], "expected catalog"), readJson(args[2], "observation"));
      console.log(JSON.stringify(report, null, 2));
      if (!(report.matchesStrictRelease ?? report.matchesStage)
        || report.storageBuckets?.matches === false || report.storageRelations?.matches === false) process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
