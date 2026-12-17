import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const sql = (value) => "'" + String(value).replaceAll("'", "''") + "'";

function watch(process) {
  let output = "";
  let errors = "";
  let ended = false;
  process.stdout.on("data", (chunk) => { output += chunk; });
  process.stderr.on("data", (chunk) => { errors += chunk; });
  process.on("exit", () => { ended = true; });
  const send = (text) => { process.stdin.write(text + "\n"); };
  const until = async (marker) => {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (output.includes(marker)) return;
      if (ended) break;
      await sleep(25);
    }
    throw new Error(`Disposable transaction did not reach ${marker}. ${errors.slice(-400)}`);
  };

  return {
    send, until,
    get errors() { return errors; },
    async start() {
      send("begin; set local statement_timeout='6s'; select 'session:' || pg_backend_pid();");
      await until("session:");
      return Number(output.match(/session:(\d+)/)[1]);
    },
    stop() { if (!ended) { process.stdin.write("rollback;\n\\q\n"); process.stdin.end(); } },
  };
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  const database = "crecy_workspace_admission";
  psql("postgres", "create database " + database);
  const migrations = replayCurrentSchema(psql, database);
  const run = (query) => psql(database, query, { script: true });
  const asOwner = (fixture, query) =>
    run(`set role authenticated; set request.jwt.claim.sub=${fixture.owner}; set request.jwt.claim.aal='aal2'; ${query}`);
  const asService = (query) => run(`set role service_role; ${query}`);
  const fixture = () => {
    const [owner, organization, entity, book, property, unit, listing, publicId, photo, version] =
      Array.from({ length: 10 }, () => sql(randomUUID()));
    run(`insert into auth.users(id) values (${owner});
      insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,created_by)
        values(${organization},'Workspace admission fixture',${organization},'US','en-US','UTC','self_managing',${owner});
      insert into public.organization_memberships(organization_id,user_id,role_code,status)
        values(${organization},${owner},'org_owner','active');
      insert into public.organization_subscriptions(organization_id,plan_code,country_price_book,status)
        values(${organization},'growth','US','active');
      insert into public.operating_entities(id,organization_id,legal_name,display_name,country_code,entity_type,created_by)
        values(${entity},${organization},'Fixture LLC','Fixture LLC','US','company',${owner});
      insert into public.accounting_books(id,organization_id,operating_entity_id,name,functional_currency_code)
        values(${book},${organization},${entity},'Fixture books','USD');
      insert into public.properties(id,organization_id,operating_entity_id,accounting_book_id,country_profile_id,name,property_type,country_code,address_line1,time_zone,status)
        values(${property},${organization},${entity},${book},(select id from public.country_profiles where code='US_NATIONAL'),
          'Fixture property','single_family','US','Test street','UTC','active');
      insert into public.units(id,organization_id,property_id,unit_code) values(${unit},${organization},${property},'A');
      insert into public.rental_listings(id,public_id,organization_id,property_id,unit_id,title,summary,rent_amount_minor,currency_code,available_on,country_code)
        values(${listing},${publicId},${organization},${property},${unit},'Fixture rental','Synthetic listing for the readiness race.',10000,'USD',current_date,'US');
      insert into public.documents(id,organization_id,property_id,unit_id,document_type,title)
        values(${photo},${organization},${property},${unit},'rental_listing_photo','Synthetic photo');
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
          size_bytes,sha256_hex,original_filename,upload_status)
        values(${version},${organization},${photo},1,'private-documents',${version},'image/png',5,repeat('a',64),'fixture.png','clean');
      insert into public.rental_listing_photos(organization_id,listing_id,document_version_id,sort_order)
        values(${organization},${listing},${version},0);`);
    const created = { owner, organization, property, listing, publicId };
    const published = JSON.parse(asOwner(created,
      `select public.set_rental_listing_status(${organization},${listing},1,'published',${sql(randomUUID())});`));
    assert.equal(published.status, "published");
    return created;
  };

  const inquiry = (item) => `select public.submit_public_rental_inquiry(${item.publicId},'Synthetic','Prospect',
    ${sql(randomUUID() + "@example.invalid")},'Is this property still available?',${sql("a".repeat(64))},'en-US',${sql(randomUUID())});`;
  const assertWaiting = async (waiting, holding) => {
    for (let attempt = 0; attempt < 90; attempt += 1) {
      if (run(`select ${holding}=any(pg_blocking_pids(${waiting}));`) === "t") return;
      await sleep(20);
    }
    throw new Error("Expected a concurrent workspace status change or admission to wait on its row lock.");
  };
  const stopIntake = (item) => `update public.organizations set status='closing' where id=${item.organization};`;
  const catchSubmission = (item) => `do $$begin
    ${inquiry(item).replace(/^select /, "perform ")}
    raise exception 'UNEXPECTED_ADMISSION';
    exception when no_data_found then
      if sqlerrm<>'LISTING_NOT_AVAILABLE' then raise; end if;
      raise notice 'ADMISSION_REJECTED';
    end$$;`;

  const existing = fixture();
  const afterClosure = fixture();
  const legacyOwnerLock = watch(connect(database)), independentAdmission = watch(connect(database));
  try {
    await legacyOwnerLock.start();
    legacyOwnerLock.send(`select 1 from public.organizations where id=${existing.organization} for update;\n\\echo ORG_LOCKED`);
    await legacyOwnerLock.until("ORG_LOCKED");
    await independentAdmission.start();
    independentAdmission.send(`select private.lock_workspace_open_for_new_work(${existing.organization});\n\\echo ADMISSION_INDEPENDENT`);
    await independentAdmission.until("ADMISSION_INDEPENDENT");
    legacyOwnerLock.send("rollback;\n\\echo ORG_RELEASED");
    await legacyOwnerLock.until("ORG_RELEASED");
  } finally {
    independentAdmission.stop();
    legacyOwnerLock.stop();
  }
  assert.equal(asService(`select public.get_public_rental_listing(${existing.publicId}) is not null;`), "t");
  const admitted = watch(connect(database)), closing = watch(connect(database));
  try {
    const admittedPid = await admitted.start();
    admitted.send(`set local role service_role; ${inquiry(existing)}\n\\echo READY_ADMISSION`);
    await admitted.until("READY_ADMISSION");
    const closingPid = await closing.start();
    closing.send(`${stopIntake(existing)}\n\\echo READY_CLOSE`);
    await assertWaiting(closingPid, admittedPid);
    admitted.send("commit;\n\\echo ADMISSION_COMMITTED");
    await admitted.until("ADMISSION_COMMITTED");
    await closing.until("READY_CLOSE");
    closing.send("commit;\n\\echo CLOSE_COMMITTED");
    await closing.until("CLOSE_COMMITTED");
  } finally {
    admitted.stop();
    closing.stop();
  }

  assert.equal(run(`select count(*) from public.rental_inquiries where organization_id=${existing.organization};`), "1");
  const token = run(`select j.payload->>'verificationToken' from private.notification_jobs j
    join public.rental_inquiries i on j.idempotency_key='rental-inquiry-verification:'||i.id::text
    where i.organization_id=${existing.organization};`);
  assert.ok(token);
  assert.equal(asService(`select public.get_public_rental_listing(${existing.publicId}) is null;`), "t");
  assert.throws(() => asService(`select public.verify_public_rental_inquiry(${sql(token)});`), /LISTING_NOT_AVAILABLE/);
  assert.equal(run(`select count(*) from public.rental_inquiries where organization_id=${existing.organization} and verified_at is null;`), "1");
  assert.equal(asOwner(existing, `select count(*) from public.rental_listings where id=${existing.listing};`), "1");
  assert.throws(() => asOwner(existing, `select public.rotate_rental_listing_link(${existing.organization},${existing.listing},2,${sql(randomUUID())});`), /RENTAL_LISTING_PUBLIC_UNAVAILABLE/);
  const paused = JSON.parse(asOwner(existing, `select public.set_rental_listing_status(${existing.organization},${existing.listing},2,'paused',${sql(randomUUID())});`));
  assert.equal(paused.status, "paused");

  const firstClose = watch(connect(database)), lateIntake = watch(connect(database));
  try {
    const closingPid = await firstClose.start();
    firstClose.send(`${stopIntake(afterClosure)}\n\\echo CLOSING_FENCED`);
    await firstClose.until("CLOSING_FENCED");
    const intakePid = await lateIntake.start();
    lateIntake.send(`set local role service_role; ${catchSubmission(afterClosure)}\n\\echo INTAKE_REPLIED`);
    await assertWaiting(intakePid, closingPid);
    firstClose.send("commit;\n\\echo FIRST_CLOSED");
    await firstClose.until("FIRST_CLOSED");
    await lateIntake.until("INTAKE_REPLIED");
    assert.match(lateIntake.errors, /ADMISSION_REJECTED/);
    lateIntake.send("commit;\n\\echo INTAKE_COMMITTED");
    await lateIntake.until("INTAKE_COMMITTED");
  } finally {
    firstClose.stop();
    lateIntake.stop();
  }

  assert.equal(run(`select count(*) from public.rental_inquiries where organization_id=${afterClosure.organization};`), "0");
  const staleRead = fixture();
  const repeatable = watch(connect(database));
  try {
    repeatable.send(`begin isolation level repeatable read;
      select status from public.organizations where id=${staleRead.organization};\n\\echo SNAPSHOT_PINNED`);
    await repeatable.until("SNAPSHOT_PINNED");
    run(stopIntake(staleRead));
    repeatable.send(`do $$begin
      perform private.lock_workspace_open_for_new_work(${staleRead.organization});
      raise exception 'STALE_ADMISSION_WAS_ALLOWED';
      exception when serialization_failure then raise notice 'STALE_ADMISSION_REJECTED';
    end$$;\n\\echo SNAPSHOT_REPLY`);
    await repeatable.until("SNAPSHOT_REPLY");
    assert.match(repeatable.errors, /STALE_ADMISSION_REJECTED/);
  } finally {
    repeatable.stop();
  }
  const review = (item) => {
    const first = JSON.parse(asOwner(item, `select public.record_workspace_closure_action(${item.organization},null,0,
      'request',${sql(randomUUID())});`));
    return JSON.parse(asOwner(item, `select public.record_workspace_closure_action(${item.organization},${sql(first.caseId)},
      1,'review',${sql(randomUUID())});`));
  };
  const pauseCall = (item, reviewed, operation, version = 0, confirmed = true) =>
    `public.record_workspace_intake_action(${item.organization},${version},${sql(reviewed.caseId)},${reviewed.caseVersion},
      'pause',${sql(operation)},${confirmed})`;
  const hold = fixture();
  const document = sql(randomUUID()), deliveryVersion = sql(randomUUID());
  run(`insert into public.documents(id,organization_id,property_id,document_type,title)
      values(${document},${hold.organization},${hold.property},'notice','Synthetic closure notice');
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
      size_bytes,sha256_hex,original_filename,upload_status)
      values(${deliveryVersion},${hold.organization},${document},1,'private-documents',${deliveryVersion},'application/pdf',
        32,repeat('b',64),'notice.pdf','clean');`);
  const signatureDelivery = (signature) => `insert into public.document_deliveries(organization_id,document_version_id,
      recipient_user_id,delivery_channel,status,signature_requested_at)
    values(${hold.organization},${deliveryVersion},${hold.owner},'portal','delivered',${signature ? "now()" : "null"});`;
  const reviewed = review(hold);
  const operation = randomUUID();
  const pause = pauseCall(hold, reviewed, operation);
  const readIntake = () => JSON.parse(asOwner(hold, `select public.get_workspace_intake_control(${hold.organization});`));
  assert.deepEqual(readIntake(), { organizationId: hold.organization.slice(1, -1), version: 0,
    action: null, recordedAt: null, activeRentSchedules: 0 });
  assert.throws(() => asOwner(existing, `select ${pause};`), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => run(`set role authenticated; set request.jwt.claim.sub=${hold.owner};
    set request.jwt.claim.aal='aal1'; select ${pause};`), /MFA_REQUIRED/);
  assert.throws(() => asOwner(hold, `select ${pauseCall(hold, reviewed, operation, 0, false)};`), /INVALID_WORKSPACE_INTAKE_ACTION/);
  assert.throws(() => asOwner(hold, `select ${pauseCall(hold, { ...reviewed, caseVersion: 1 }, operation)};`), /CLOSURE_VERSION_CONFLICT/);
  assert.throws(() => run(`begin isolation level repeatable read; set local role authenticated;
    set local request.jwt.claim.sub=${hold.owner}; set local request.jwt.claim.aal='aal2'; select ${pause};`),
  /WORKSPACE_INTAKE_REFRESH_REQUIRED/);

  const pendingDocument = watch(connect(database)), pauseWriter = watch(connect(database));
  try {
    const pendingId = await pendingDocument.start();
    pendingDocument.send(`${signatureDelivery(true)}\n\\echo PENDING_SIGNATURE`);
    await pendingDocument.until("PENDING_SIGNATURE");
    const pauseId = await pauseWriter.start();
    pauseWriter.send(`set local role authenticated; set local request.jwt.claim.sub=${hold.owner}; set local request.jwt.claim.aal='aal2';
      do $$begin
        perform ${pause};
        raise exception 'SIGNATURE_COULD_NOT_BLOCK_PAUSE';
      exception when check_violation then
        if sqlerrm<>'WORKSPACE_INTAKE_OCCUPANCY_BLOCKED' then raise; end if;
        raise notice 'SIGNATURE_BLOCKED_PAUSE';
      end$$;\n\\echo PAUSE_REPLY`);
    await assertWaiting(pauseId, pendingId);
    pendingDocument.send("commit;\n\\echo SIGNATURE_COMMITTED");
    await pendingDocument.until("SIGNATURE_COMMITTED");
    await pauseWriter.until("PAUSE_REPLY");
    assert.match(pauseWriter.errors, /SIGNATURE_BLOCKED_PAUSE/);
    pauseWriter.send("rollback;\n\\echo PAUSE_ROLLED_BACK");
    await pauseWriter.until("PAUSE_ROLLED_BACK");
  } finally {
    pendingDocument.stop();
    pauseWriter.stop();
  }
  assert.equal(run(`select status from public.organizations where id=${hold.organization};`), "trial");
  run(`update public.document_deliveries set status='revoked' where organization_id=${hold.organization};`);
  const started = JSON.parse(asOwner(hold, `select ${pause};`));
  assert.equal(started.organizationStatus, "closing");
  assert.equal(started.version, 1);
  assert.equal(started.replayed, false);
  assert.deepEqual(readIntake(), { organizationId: started.organizationId, version: 1,
    action: "pause", recordedAt: started.recordedAt, activeRentSchedules: 0 });
  assert.deepEqual(JSON.parse(asOwner(hold, `select ${pause};`)), { ...started, replayed: true });
  assert.equal(asService(`select public.get_public_rental_listing(${hold.publicId}) is null;`), "t");
  assert.equal(asOwner(hold, `select count(*) from public.rental_listings where id=${hold.listing};`), "1");
  assert.throws(() => run(signatureDelivery(true)), /WORKSPACE_NEW_WORK_UNAVAILABLE/);
  run(signatureDelivery(false));
  assert.equal(run(`select count(*) from public.document_deliveries where organization_id=${hold.organization};`), "2");
  assert.throws(() => asOwner(hold, `select public.record_workspace_intake_action(${hold.organization},1,null,null,
    'resume',${sql(operation)},true);`), /IDEMPOTENCY_CONFLICT/);
  asOwner(hold, `select public.record_workspace_closure_action(${hold.organization},${sql(reviewed.caseId)},
    ${reviewed.caseVersion},'cancel',${sql(randomUUID())});`);
  const resume = `select public.record_workspace_intake_action(${hold.organization},1,null,null,'resume',${sql(randomUUID())},true);`;
  const resumed = JSON.parse(asOwner(hold, resume));
  assert.equal(resumed.organizationStatus, "trial");
  assert.equal(resumed.version, 2);
  assert.deepEqual(readIntake(), { organizationId: resumed.organizationId, version: 2,
    action: "resume", recordedAt: resumed.recordedAt, activeRentSchedules: 0 });
  assert.deepEqual(JSON.parse(asOwner(hold, resume)), { ...resumed, replayed: true });
  assert.equal(asService(`select public.get_public_rental_listing(${hold.publicId}) is not null;`), "t");
  assert.equal(run(`select count(*) from audit.audit_events where organization_id=${hold.organization}
    and action_code in ('workspace_intake.pause','workspace_intake.resume');`), "2");
  assert.equal(run(`select count(*) from private.outbox_events where organization_id=${hold.organization}
    and event_type in ('workspace_intake.pause','workspace_intake.resume');`), "2");
  console.log(JSON.stringify({ postgres, migrations, intakeFirst: true, closureFirst: true, verificationDenied: true,
    closedListingHidden: true, liveRotationDenied: true, historicalListingAndPause: true,
    noParentRowLock: true, staleSnapshotDenied: true, ownerPauseAndResume: true,
    signedDeliveryBlockerObservedAfterLock: true, historicalDeliveryAndCaseCancellationPreserved: true }));
});
