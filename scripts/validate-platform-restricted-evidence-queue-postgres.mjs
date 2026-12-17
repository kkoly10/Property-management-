import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { quote } from "./maintenance-postgres-fixture.mjs";
import { prepareRentalEvidencePostgresWorkspace, rentalEvidenceFixtureChecksum } from "./rental-evidence-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

await withLocalPostgres(async ({ psql, postgres }) => {
  const database = "crecy_platform_restricted_evidence_queue";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const run = (sql) => psql(database, sql, { script: true });
  const worker = (call) => JSON.parse(run(`set role service_role; select to_jsonb(public.${call});`));
  const administrator = quote(randomUUID());
  run(`insert into auth.users(id,email,email_confirmed_at) values(${administrator},'fixture-admin@example.invalid',now());
    insert into private.platform_actors(user_id,platform_role,status,display_name)
    values(${administrator},'platform_admin','active','Fixture platform administrator');`);
  const overview = (aal = "aal2") => JSON.parse(run(`set role authenticated; set request.jwt.claim.sub=${administrator};
    set request.jwt.claim.aal=${quote(aal)}; select public.platform_business_overview_with_runtime();`));
  const snapshot = () => overview().operations.runtime;
  assert.deepEqual(snapshot().restrictedEvidenceScans, { readyCount: 0, oldestReadyAt: null });
  assert.throws(() => overview("aal1"), /MFA_STEP_UP_REQUIRED/);

  const active = prepareRentalEvidencePostgresWorkspace(run, worker, "runtime-active");
  const other = prepareRentalEvidencePostgresWorkspace(run, worker, "runtime-other");
  const paused = prepareRentalEvidencePostgresWorkspace(run, worker, "runtime-paused");
  const disabled = prepareRentalEvidencePostgresWorkspace(run, worker, "runtime-disabled");
  assert.throws(() => active.asOwner("platform_business_overview_with_runtime()"), /NOT_PLATFORM_ADMIN/);

  const due = (file, offset, attempts = 0) => JSON.parse(run(`update private.rental_application_evidence_files
    set next_scan_at=now()+${quote(offset)}::interval,attempts=${attempts} where id=${file}
    returning to_jsonb(next_scan_at);`));
  const claim = (file, claimId) => worker(`claim_rental_evidence_scan_batch(${claimId},1,${file})`);
  const editable = active.seedPacket();
  const changes = active.seedPacket("changes_requested");
  const expired = changes.file("quarantined");
  const heldClaim = editable.file("quarantined");
  due(expired, "-3 hours");
  due(heldClaim, "-2 hours");
  assert.equal(claim(expired, quote(randomUUID()))[0].id, expired.slice(1, -1));
  assert.equal(claim(heldClaim, quote(randomUUID()))[0].id, heldClaim.slice(1, -1));
  const expiredAt = JSON.parse(run(`update private.rental_application_evidence_files
    set claim_until=now()-interval '30 minutes' where id=${expired} returning to_jsonb(claim_until);`));
  assert.deepEqual(snapshot().restrictedEvidenceScans, { readyCount: 1, oldestReadyAt: expiredAt });

  const oldest = editable.file("quarantined");
  const oldestAt = due(oldest, "-55 minutes");
  const exhausted = other.seedPacket().file("quarantined");
  const exhaustedAt = due(exhausted, "-40 minutes", 4);
  due(editable.file("quarantined"), "1 hour");
  editable.file("rejected");
  const terminal = active.seedPacket();
  due(terminal.file("quarantined"), "-4 hours");
  terminal.close();
  due(paused.seedPacket().file("quarantined"), "-4 hours");
  due(disabled.seedPacket().file("quarantined"), "-4 hours");
  run(`update public.organizations set status='closing' where id=${paused.org};
    update private.rental_application_evidence_policies set enabled=false where organization_id=${disabled.org};`);

  const runtime = snapshot();
  assert.equal(runtime.oldestDueScanAt, null);
  assert.deepEqual(runtime.restrictedEvidenceScans, { readyCount: 3, oldestReadyAt: oldestAt });
  assert.doesNotMatch(JSON.stringify(runtime), /private-fixture-|application\/pdf/);
  assert.equal(JSON.stringify(runtime).includes(oldest.slice(1, -1)), false);

  const oldestClaim = quote(randomUUID());
  assert.equal(claim(oldest, oldestClaim)[0].id, oldest.slice(1, -1));
  assert.deepEqual(snapshot().restrictedEvidenceScans, { readyCount: 2, oldestReadyAt: exhaustedAt });
  assert.equal(worker(`settle_rental_evidence_scan(${oldestClaim},${oldest},'clean',${quote(rentalEvidenceFixtureChecksum)})`), true);
  assert.deepEqual(snapshot().restrictedEvidenceScans, { readyCount: 2, oldestReadyAt: exhaustedAt });

  console.log(JSON.stringify({ postgres, migrations, mfaAndPlatformRole: true, aggregateOnly: true,
    activeWorkspaces: 2, oldestReadyByActualClaimState: true, dueExhaustedWorkVisible: true,
    liveLeaseBackoffAndInactiveWorkExcluded: true, claimedAndSettledWorkLeaveQueue: true }));
});
