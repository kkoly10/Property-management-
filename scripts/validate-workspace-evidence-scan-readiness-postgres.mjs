import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { quote } from "./maintenance-postgres-fixture.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const key = () => quote(randomUUID());
const checksum = "a".repeat(64);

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

  function seedWorkspace(label) {
    const [owner, applicant, policy, listing] = Array.from({ length: 4 }, key);
    const slug = `closure-scan-${label}`;
    const email = quote(`${slug}-applicant@example.invalid`);
    run(`insert into auth.users(id,email,email_confirmed_at) values
      (${owner},${quote(`${slug}-owner@example.invalid`)},now()),(${applicant},${email},now());`);
    const { organizationId } = worker(`create_organization_as_actor(${owner},'Synthetic evidence scan workspace',${quote(slug)},
      'self_managing','US','en-US','America/New_York',
      'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${key()})`);
    const org = quote(organizationId);
    const asOwner = (call, aal = "aal2") => JSON.parse(run(`set role authenticated; set request.jwt.claim.sub=${owner};
      set request.jwt.claim.aal=${quote(aal)}; select public.${call};`));
    const { operatingEntityId, accountingBookId } = asOwner(`create_operating_entity_and_book(${org},'Scan Fixture LLC',
      'Scan Fixture','US','company','USD','Scan Fixture book',${key()})`);
    const { propertyId } = asOwner(`create_property(${org},${quote(operatingEntityId)},${quote(accountingBookId)},'US_NATIONAL',
      'Restricted evidence readiness property','multifamily','20 Fixture Street',null,'Richmond','VA','23220','US','America/New_York',${key()})`);
    const property = quote(propertyId);
    const { unitId } = asOwner(`create_unit(${org},${property},null,'A','Apartment',2,1,800,${key()})`);
    const unit = quote(unitId);
    run(`insert into public.rental_listings(id,organization_id,property_id,unit_id,title,rent_amount_minor,currency_code,
      available_on,country_code,status) values(${listing},${org},${property},${unit},'Synthetic listing',100000,'USD',current_date,'US','draft');
      insert into private.rental_application_evidence_policies(id,organization_id,property_id,reviewer_user_id,notice_version,
        notice_text,allowed_document_types,allow_self_reported_score,terminal_retention_days,approved_at,approval_reference,enabled)
      values(${policy},${org},${property},${owner},'fixture-1','Synthetic restricted evidence notice.',array['identity'],false,7,
        now(),'disposable local fixture',true);`);

    function seedPacket(status = "draft") {
      const application = key();
      run(`insert into public.rental_applications(id,public_reference,organization_id,listing_id,property_id,unit_id,
        first_name,last_name,email,desired_move_in_on,listing_title_snapshot,listing_rent_amount_minor,currency_code,
        listing_available_on,status,verified_at) values(${application},'APPLICATION-'||${application}::text,${org},${listing},
        ${property},${unit},'Synthetic','Applicant',${email},current_date+10,'Synthetic listing',100000,'USD',current_date,'submitted',now());
        insert into private.rental_application_evidence_packets(application_id,organization_id,property_id,policy_id,
          reviewer_user_id,applicant_user_id,requirements,status)
        values(${application},${org},${property},${policy},${owner},${applicant},'{"marker":"private-fixture-packet"}',${quote(status)});`);
      return {
        file(fileStatus) {
          const id = key();
          run(`insert into private.rental_application_evidence_files(id,organization_id,application_id,uploader_user_id,
            document_type,object_key,content_type,size_bytes,sha256,status)
            values(${id},${org},${application},${applicant},'identity',format('private-fixture-object/%s',${id}::uuid),
            'application/pdf',32,${fileStatus === "purged" ? "null" : quote(checksum)},${quote(fileStatus)});`);
          return id;
        },
        close() {
          assert.equal(asOwner(`close_rental_application(${org},${application},1,${key()})`).status, "closed");
          assert.equal(run(`select status from private.rental_application_evidence_packets where application_id=${application};`), "closed");
        },
      };
    }

    return { org, asOwner, seedPacket, readiness: () => asOwner(`get_organization_closure_readiness(${org})`) };
  }

  const first = seedWorkspace("first");
  const other = seedWorkspace("other");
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
