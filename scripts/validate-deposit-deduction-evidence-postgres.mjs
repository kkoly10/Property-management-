import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_deposit_deduction_evidence";
const key = () => quote(randomUUID());
const json = (value) => quote(JSON.stringify(value)) + "::jsonb";

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, command, org, property, separateProperty, admin, predecessor, successor, resident, episode } =
    prepareMaintenancePostgresFixture(psql, database);
  const tenancy = quote(episode.tenancyId);
  const day = sql("select (clock_timestamp() at time zone 'America/New_York')::date;");
  const documentId = randomUUID();
  const foreignId = randomUUID();
  const original = randomUUID();
  const newer = randomUUID();
  const quarantine = randomUUID();
  const foreign = randomUUID();
  const actorId = quote(admin.id);

  sql(`insert into public.documents(id,organization_id,property_id,document_type,title,created_by) values
    (${quote(documentId)},${org},${property},'deposit_evidence','Original deposit photograph',${actorId}),
    (${quote(foreignId)},${org},${quote(separateProperty)},'deposit_evidence','Other property photo',${actorId});`);
  const seedVersion = (versionId, parentId, version, status, sha) => sql(`insert into public.document_versions(
    id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,sha256_hex,
    original_filename,uploaded_by,upload_status) values(${quote(versionId)},${org},${quote(parentId)},${version},
    'private-documents',${quote(`fixture/${versionId}.png`)},'image/png',128,repeat(${quote(sha)},64),
    'deposit-fixture.png',${actorId},${quote(status)});`);
  seedVersion(original, documentId, 1, "clean", "a");
  seedVersion(foreign, foreignId, 1, "clean", "f");

  const read = (who = admin) => command(who, `get_tenancy_deposit(${org},${tenancy})`, "aal1");
  const record = (version, entry) => command(admin, `record_tenancy_deposit_entry(
    ${org},${tenancy},${version},${key()},${json(entry)})`);
  const ledger = () => sql(`select jsonb_build_object(
    'journals',(select count(*) from public.journal_transactions where organization_id=${org}),
    'entries',(select count(*) from public.journal_entries where organization_id=${org}),
    'payments',(select count(*) from public.payments where organization_id=${org}),
    'charges',(select count(*) from public.charges where organization_id=${org}));`);
  const originalLedger = ledger();
  const entry = (kind, amountMinor) => ({ kind, amountMinor, effectiveOn: day });
  assert.deepEqual(read().evidenceOptions, [{ id: original, label: "Original deposit photograph · version 1", documentId: null }]);
  record(0, entry("obligation", 10000));
  const receipt = record(1, { ...entry("receipt", 10000), reference: "Synthetic receipt",
    custodian: "External fixture record", confirmed: true });
  const deduction = record(2, { ...entry("deduction", 2500), targetId: receipt.entryId, reference: "Synthetic deduction", confirmed: true,
    detail: "Exact fixture deduction", evidenceVersionId: original, noticeReference: "Synthetic notice", approvalReference: "Synthetic evidence" });
  const handback = command(admin, `transition_tenancy_closeout(${org},${tenancy},'record_return',0,${quote(day)},true,${key()})`);
  assert.equal(handback.state, "returned");
  seedVersion(newer, documentId, 2, "clean", "b");
  seedVersion(quarantine, documentId, 3, "quarantined", "c");

  const originalState = read();
  assert.equal(originalState.heldMinor, "7500");
  assert.equal(originalState.entries.find(({ id }) => id === deduction.entryId).evidenceVersionId, original);
  assert.deepEqual(originalState.evidenceOptions, [
    { id: newer, label: "Original deposit photograph · version 2", documentId: null },
    { id: original, label: "Original deposit photograph · version 1", documentId },
  ]);
  assert.equal(ledger(), originalLedger);
  const readOnly = read(predecessor);
  assert.equal(readOnly.canManage, false);
  assert.deepEqual(readOnly.entries, originalState.entries);
  assert.deepEqual(readOnly.evidenceOptions, []);
  assert.throws(() => read(successor), /TENANCY_DEPOSIT_NOT_FOUND/);
  assert.throws(() => read(resident), /TENANCY_DEPOSIT_NOT_FOUND/);

  const financialTrace = () => sql(`select jsonb_build_object(
    'register',(select jsonb_agg(to_jsonb(e) order by e.version) from private.tenancy_deposit_entries e
      where e.organization_id=${org} and e.tenancy_id=${tenancy}),
    'audit',(select count(*) from audit.audit_events where organization_id=${org}),
    'outbox',(select count(*) from private.outbox_events where organization_id=${org}));`);
  const beforeReads = financialTrace();
  sql(`update public.documents set status='archived' where organization_id=${org} and id=${quote(documentId)};`);
  const archived = read();
  assert.deepEqual(archived, { ...originalState, evidenceOptions: [] });
  assert.equal(financialTrace(), beforeReads);
  assert.equal(ledger(), originalLedger);

  console.log(JSON.stringify({ postgres, migrations, exactOriginalFound: true, newerAndQuarantinedExcluded: true,
    formerEpisode: true, financeReadRetainedHistoricalId: true, unauthorizedActorDenied: true,
    archivedEvidenceUnlinked: true, registerAndLedgerUnchanged: true, heldMinor: archived.heldMinor }));
});
