import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { quote } from "./maintenance-postgres-fixture.mjs";
import { prepareRentalEvidencePostgresWorkspace, rentalEvidenceFixtureChecksum as checksum } from "./rental-evidence-postgres-fixture.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const key = () => quote(randomUUID());

await withLocalPostgres(async ({ psql, postgres }) => {
  const database = "crecy_workspace_evidence_scan_readiness";
  psql("postgres", `create database ${database}`);
  const { selected } = schemaMigrationPlan();
  const index = selected.findIndex(({ version }) => version === "20261204022230");
  assert.ok(index > 0, "The restricted evidence readiness migration is missing.");
  const priorVersion = selected[index - 1].version;
  const baseline = replayCurrentSchema(psql, database, { phase: { expandThrough: priorVersion } });
  const run = (statement) => psql(database, statement, { script: true });
  const worker = (call) => JSON.parse(run(`set role service_role; select to_jsonb(public.${call});`));

  const first = prepareRentalEvidencePostgresWorkspace(run, worker, "first");
  const other = prepareRentalEvidencePostgresWorkspace(run, worker, "other");
  const review = (action, reviewed = null) => first.asOwner(`record_workspace_closure_action(${first.org},
    ${reviewed ? quote(reviewed.caseId) : "null"},${reviewed?.caseVersion ?? 0},${quote(action)},${key()})`);
  const snapshot = () => first.asOwner(`get_workspace_closure_review(${first.org})`).case.reviewedReadiness;
  review("review", review("request"));
  const priorSnapshot = snapshot();
  assert.ok(priorSnapshot);
  assert.equal("queuedOrClaimedRentalEvidenceScans" in priorSnapshot.readiness.counts, false);
  assert.equal("rentalEvidenceScansRequiringReview" in priorSnapshot.readiness.counts, false);

  run(selected[index].sql);
  const assertCounts = (workspace, pending, rejected) => {
    const { counts } = workspace.readiness();
    assert.equal(counts.queuedOrClaimedRentalEvidenceScans, pending);
    assert.equal(counts.rentalEvidenceScansRequiringReview, rejected);
    assert.equal(counts.queuedOrClaimedScans, 0);
    assert.equal(counts.scansRequiringReview, 0);
  };
  assert.deepEqual(snapshot(), priorSnapshot);
  assertCounts(first, 0, 0);

  const draft = first.seedPacket();
  const changes = first.seedPacket("changes_requested");
  const terminal = first.seedPacket();
  const claim = key();
  const firstFile = draft.file("quarantined");
  const terminalFile = terminal.file("quarantined");
  const changeFile = changes.file("quarantined");
  draft.file("rejected");
  changes.file("rejected");
  terminal.file("quarantined");
  terminal.file("rejected");
  for (const status of ["awaiting_upload", "clean", "removed", "purged"]) draft.file(status);
  const unrelated = other.seedPacket();
  unrelated.file("quarantined");
  unrelated.file("rejected");
  assertCounts(first, 4, 3);
  assertCounts(other, 1, 1);
  assert.throws(() => first.asOwner(`get_organization_closure_readiness(${other.org})`), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => first.asOwner(`get_organization_closure_readiness(${first.org})`, "aal1"), /MFA_REQUIRED/);
  const projection = JSON.stringify(first.readiness());
  assert.doesNotMatch(projection, /private-fixture-|application\/pdf|a{16}/);
  assert.equal(projection.includes(firstFile.slice(1, -1)), false);
  assert.throws(() => first.asOwner(`claim_rental_evidence_scan_batch(${claim},1,${firstFile})`), /permission denied/);

  const claimExact = (id, runId = claim) => worker(`claim_rental_evidence_scan_batch(${runId},1,${id})`);
  const settle = (id, verdict, runId = claim) => worker(`settle_rental_evidence_scan(${runId},${id},${quote(verdict)},${quote(checksum)})`);
  assert.equal(claimExact(firstFile)[0].id, firstFile.slice(1, -1));
  assert.equal(claimExact(terminalFile)[0].id, terminalFile.slice(1, -1));
  assertCounts(first, 4, 3);
  assert.equal(settle(firstFile, "clean", key()), false);
  assert.equal(settle(firstFile, "clean"), true);
  assertCounts(first, 3, 3);
  terminal.close();
  // One live lease remains on the terminal packet. Its other retained files need no scan or review.
  assertCounts(first, 2, 2);
  assert.equal(settle(terminalFile, "clean"), false);
  run(`update private.rental_application_evidence_files set claim_until=now()-interval '1 minute' where id=${terminalFile};`);
  assertCounts(first, 1, 2);

  assert.equal(claimExact(changeFile)[0].id, changeFile.slice(1, -1));
  run(`update public.organizations set status='closing' where id=${first.org};`);
  assert.equal(settle(changeFile, "invalid"), false);
  run(`update private.rental_application_evidence_files set claim_until=now()-interval '1 minute' where id=${changeFile};`);
  assert.deepEqual(claimExact(changeFile), []);
  assertCounts(first, 1, 2);
  run(`update public.organizations set status='active' where id=${first.org};`);
  assert.equal(claimExact(changeFile)[0].id, changeFile.slice(1, -1));
  assert.equal(settle(changeFile, "invalid"), true);
  assertCounts(first, 0, 3);
  assertCounts(other, 1, 1);
  assert.deepEqual(snapshot(), priorSnapshot);

  console.log(JSON.stringify({ postgres, baseline, additiveMigration: selected[index].file,
    exactWorkspace: true, activeAndExpiredClaims: true, pausedClaimsAndSettlementsPreserved: true,
    terminalRetentionExcluded: true, olderReceiptsUnchanged: true }));
});
