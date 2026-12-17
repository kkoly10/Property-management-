import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const json = (value) => quote(JSON.stringify(value)) + "::jsonb";
const key = () => quote(randomUUID());

function watch(process) {
  let output = "";
  let errors = "";
  let ended = false;
  process.stdout.on("data", (chunk) => { output += chunk; });
  process.stderr.on("data", (chunk) => { errors += chunk; });
  process.on("exit", () => { ended = true; });
  const send = (sql) => process.stdin.write(sql + "\n");
  const until = async (marker) => {
    for (let attempt = 0; attempt < 120 && !ended; attempt++) {
      if (output.includes(marker)) return;
      await sleep(25);
    }
    if (!output.includes(marker)) throw new Error(`Disposable session did not reach ${marker}. ${errors}`);
  };
  return {
    send, until,
    get errors() { return errors; },
    async start() {
      send("begin; set local statement_timeout='8s'; select 'session:' || pg_backend_pid();");
      await until("session:");
      return Number(output.match(/session:(\d+)/)[1]);
    },
    stop() { if (!ended) process.stdin.end("rollback;\n\\q\n"); },
  };
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  const db = "crecy_workspace_intake_closure";
  psql("postgres", "create database " + db);
  const migrations = replayCurrentSchema(psql, db);
  const run = (sql) => psql(db, sql, { script: true });
  const [owner, renter, reviewer, org, entity, book, source, sourceVersion] = Array.from({ length: 8 }, key);
  const auth = `set role authenticated; set request.jwt.claim.sub=${owner}; set request.jwt.claim.aal='aal2';`;
  const asOwner = (call) => JSON.parse(run(auth + "select public." + call + ";"));
  const changeStatus = (status) => `update public.organizations set status=${quote(status)} where id=${org};`;
  const denied = /WORKSPACE_NEW_WORK_UNAVAILABLE/;
  const page = () => run(`select count(*) from public.tenancies where organization_id=${org};`);

  run(`insert into auth.users(id,email,email_confirmed_at)
      values (${owner},'intake-owner@example.invalid',now()),(${renter},'intake-renter@example.invalid',now()),
        (${reviewer},'intake-reviewer@example.invalid',now());
    insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,created_by)
      values(${org},'Workspace intake fixture',${org},'US','en-US','UTC','property_manager',${owner});
    insert into public.organization_memberships(organization_id,user_id,role_code,status) values(${org},${owner},'org_owner','active'),(${org},${reviewer},'org_admin','active');
    insert into public.organization_subscriptions(organization_id,plan_code,country_price_book,status) values(${org},'growth','US','active');
    insert into public.operating_entities(id,organization_id,legal_name,display_name,country_code,entity_type,status,created_by)
      values(${entity},${org},'Fixture entity','Fixture entity','US','company','active',${owner});
    insert into public.accounting_books(id,organization_id,operating_entity_id,name,functional_currency_code)
      values(${book},${org},${entity},'Intake book','USD');
    insert into public.documents(id,organization_id,document_type,title) values(${source},${org},'portfolio_import','Synthetic import');
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,upload_status)
      values(${sourceVersion},${org},${source},1,'private-documents',${sourceVersion},'text/csv',512,repeat('a',64),'portfolio.csv','clean');`);

  const createProperty = (operation = key()) => `create_property(${org},${entity},${book},'US_NATIONAL',
    'Intake fixture property','multifamily','99 Fixture Lane',null,'Richmond','VA','23220','US','America/New_York',${operation})`;
  const propertyCall = createProperty();
  const propertyReceipt = asOwner(propertyCall);
  const property = quote(propertyReceipt.propertyId);
  const createUnit = (code, operation = key()) => `create_unit(${org},${property},null,${quote(code)},'Apartment',2,1,900,${operation})`;
  const unit = quote(asOwner(createUnit("A")).unitId);
  const offlineUnit = quote(asOwner(createUnit("B")).unitId);
  const closeoutUnit = quote(asOwner(createUnit("C")).unitId);
  run(`update public.units set operational_status='offline' where id=${offlineUnit};`);
  const addPdf = (type, unitId) => {
    const [doc, version] = [key(), key()];
    run(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
        values(${doc},${org},${property},${unitId},${quote(type)},'Synthetic agreement',${owner});
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,upload_status)
      values(${version},${org},${doc},1,'private-documents',${version},'application/pdf',128,repeat('b',64),'fixture.pdf','clean');`);
    return [doc, version];
  };
  const [, unsignedVersion] = addPdf("rental_agreement_source", unit);
  const agreement = key();
  const issue = (id) => `issue_rental_agreement(${org},${id},${unit},${unsignedVersion},
    array['intake-renter@example.invalid'],7,true)`;
  assert.equal(asOwner(issue(agreement)).status, "open");

  const [signed, signedVersion] = addPdf("signed_lease", closeoutUnit);
  const [secondSigned, secondVersion] = addPdf("signed_lease", unit);
  const [renewalDocument, renewalVersion] = addPdf("signed_lease", closeoutUnit);
  const today = run("select (now() at time zone 'America/New_York')::date::text;");
  const initialEnd = run(`select (${quote(today)}::date+20)::text;`);
  const renewalEnd = run(`select (${quote(today)}::date+90)::text;`);
  const household = { displayName: "Fixture resident", members: [{
    firstName: "Fixture", lastName: "Renter", primaryContact: true, financiallyResponsible: true,
    email: "intake-renter@example.invalid",
  }] };
  const activate = (unitId, document, version, operation = key()) => `activate_existing_lease(${org},${property},${unitId},${json(household)},
    ${json({ source: "operator_supplied", startDate: today, endDate: initialEnd, rentAmountMinor: 110000, currencyCode: "USD", rentFrequency: "monthly",
      signedDocumentId: document.slice(1, -1), signedDocumentVersionId: version.slice(1, -1) })},0,${quote(today)},${operation})`;
  const leaseCall = activate(closeoutUnit, signed, signedVersion);
  const existingTenancy = asOwner(leaseCall);
  assert.equal(existingTenancy.possessionStatus, "active");
  const tenancy = quote(existingTenancy.tenancyId);
  const terms = asOwner(`get_tenancy_renewal(${org},${tenancy})`);
  assert.equal(terms.canSchedule, true);
  const scheduleRenewal = (operation = key()) => `transition_tenancy_renewal(${org},${tenancy},'schedule',${operation},null,
    ${quote(existingTenancy.leaseId)},${quote(renewalEnd)},${quote(terms.firstContinuingChargeOn)},${renewalVersion},true)`;
  const renewalCall = scheduleRenewal();
  const renewalCount = () => asOwner(`get_organization_closure_readiness(${org})`).counts.scheduledRenewals;
  assert.equal(renewalCount(), 0);

  const [listing, application, lateApplication, tour, lateTour] = Array.from({ length: 5 }, key);
  const tourSession = quote("b".repeat(64));
  const tourReference = (id) => quote("TOUR-" + id.slice(1, -1).replaceAll("-", "").slice(0, 12).toUpperCase());
  run(`insert into public.rental_listings(id,organization_id,property_id,unit_id,title,summary,rent_amount_minor,currency_code,available_on,country_code,status,published_at)
    values(${listing},${org},${property},${unit},'Fixture rental','Synthetic leasing work for closure testing.',110000,'USD',current_date,'US','published',now());
    insert into public.rental_applications(id,public_reference,organization_id,listing_id,property_id,unit_id,first_name,last_name,email,
      desired_move_in_on,listing_title_snapshot,listing_rent_amount_minor,currency_code,listing_available_on,status,verified_at)
    select id,'APPLICATION-'||id::text,${org},${listing},${property},${unit},'Fixture','Applicant','fixture@example.invalid',
      current_date+10,'Fixture rental',110000,'USD',current_date,'submitted',now()
    from unnest(array[${application},${lateApplication}]::uuid[]) rows(id);
    insert into public.rental_tour_requests(id,public_reference,organization_id,listing_id,property_id,unit_id,first_name,last_name,email,
      property_time_zone,status,verified_at) values
      (${tour},${tourReference(tour)},${org},${listing},${property},${unit},'Fixture','Visitor','fixture@example.invalid','America/New_York','requested',now()),
      (${lateTour},${tourReference(lateTour)},${org},${listing},${property},${unit},'Fixture','Visitor','late@example.invalid','America/New_York','requested',now());
    insert into public.rental_tour_preferences(organization_id,tour_request_id,position,local_start,starts_at,ends_at)
    select ${org},id,position,starts at time zone 'America/New_York',starts,starts+interval '30 minutes'
    from (values (${tour}::uuid,0,now()+interval '2 days'),(${tour}::uuid,1,now()+interval '3 days'),
      (${lateTour}::uuid,0,now()+interval '4 days')) slots(id,position,starts);
    insert into private.rental_prospect_access(organization_id,case_kind,case_id,challenge_hash,challenge_expires_at,session_hash,session_expires_at)
    values(${org},'tour',${lateTour},repeat('1',64),now()+interval '1 hour',encode(sha256(convert_to(${tourSession},'UTF8')),'hex'),now()+interval '1 hour');`);
  const prepare = (id, operation = key()) => `prepare_rental_application_lease(${org},${id},1,${operation})`;
  const preparation = prepare(application);
  const confirmTour = (id, version = 1, preference = 0, operation = key()) =>
    `confirm_rental_tour(${org},${id},${version},${preference},'Fixture meeting point',${operation})`;
  const firstTour = confirmTour(tour);

  const sample = { Property: "Imported garden", Type: "multifamily", Address: "200 Fixture Lane", City: "Richmond",
    Country: "US", TZ: "America/New_York", Unit: "101" };
  const importCall = (type, operation = key()) => `create_import_job(${org},${quote(type)},${source},${sourceVersion},
    ${json(Object.keys(sample))},${json([sample])},${operation})`;
  const mapping = { propertyName: "Property", propertyType: "Type", addressLine1: "Address", locality: "City",
    countryCode: "Country", timeZone: "TZ", unitCode: "Unit" };
  const validate = (id) => asOwner(`validate_portfolio_import(${id},${json(mapping)},${json({ dedupeMode: "strict", dateLocale: "en-US" })})`);
  const priorImport = importCall("portfolio");
  const priorCreated = asOwner(priorImport);
  const portfolioId = quote(priorCreated.importJobId);
  const firstValidation = validate(portfolioId);
  assert.equal(firstValidation.status, "ready");
  const repeatCommit = `commit_portfolio_import(${portfolioId},${quote(firstValidation.validationHash)})`;
  let priorCommit;
  const fkReader = watch(connect(db));
  try {
    await fkReader.start();
    fkReader.send(`select id from public.organizations where id=${org} for key share;\n\\echo FK_KEY_SHARE_HELD`);
    await fkReader.until("FK_KEY_SHARE_HELD");
    priorCommit = JSON.parse(run(auth + `set statement_timeout='2s'; select public.${repeatCommit};`));
  } finally {
    fkReader.stop();
  }
  assert.equal(priorCommit.status, "completed");
  const openCreated = asOwner(importCall("portfolio"));
  const readyPortfolio = quote(openCreated.importJobId);
  const readyJobs = [["commit_portfolio_import", readyPortfolio, quote(validate(readyPortfolio).validationHash)]];
  for (const [type, command] of [["leases", "commit_occupied_import"], ["combined", "commit_combined_import"],
    ["residents", "commit_resident_import"], ["opening_balances", "commit_opening_balance_import"]]) {
    const id = quote(asOwner(importCall(type)).importJobId);
    const hash = quote("a".repeat(64));
    // Only the portfolio lookups proceed to domain posting in this fixture.
    run(`update public.import_jobs set status='ready',validation_hash=${hash} where id=${id};`);
    readyJobs.push([command, id, hash]);
  }
  const readCancellation = (id) => asOwner(`get_import_job_cancellation(${org},${id})`);
  const cancelImport = (id, revision, operation = key(), confirmed = true) =>
    `cancel_import_job(${org},${id},${quote(revision)},${confirmed},${operation})`;

  async function waitForBlock(waiting, holding) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (run(`select ${holding}=any(pg_blocking_pids(${waiting}));`) === "t") return;
      await sleep(20);
    }
    throw new Error("Expected workspace row lock contention");
  }

  const admitted = watch(connect(db)), closing = watch(connect(db));
  try {
    const firstPid = await admitted.start();
    admitted.send(auth + ` select public.${renewalCall}; select public.${preparation}; select public.${firstTour};\n\\echo MARKER_SHARED`);
    await admitted.until("MARKER_SHARED");
    const secondPid = await closing.start();
    closing.send(`select id from public.organizations where id=${org} for no key update;\n\\echo ORG_LOCKED`);
    await closing.until("ORG_LOCKED");
    closing.send(changeStatus("closing") + "\n\\echo CLOSING_MARKER");
    await waitForBlock(secondPid, firstPid);
    // The normal unit insert takes the parent FK KEY SHARE while closure
    // owns NO KEY UPDATE and is waiting for the admitted shared marker.
    admitted.send(auth + ` select public.${createUnit("Admitted before closure")};\n\\echo FK_COMMITTED_WORK`);
    await admitted.until("FK_COMMITTED_WORK");
    admitted.send("commit;\n\\echo ADMISSION_COMMITTED");
    await admitted.until("ADMISSION_COMMITTED");
    await closing.until("CLOSING_MARKER");
    closing.send("commit;\n\\echo CLOSURE_COMMITTED");
    await closing.until("CLOSURE_COMMITTED");
  } finally {
    admitted.stop();
    closing.stop();
  }
  assert.equal(run(`select count(*) from public.units where organization_id=${org} and unit_code='Admitted before closure';`), "1");

  assert.throws(() => asOwner(createProperty()), denied);
  assert.throws(() => asOwner(createUnit("Denied")), denied);
  assert.throws(() => run(`insert into public.buildings(organization_id,property_id,code) values(${org},${property},'Denied building');`), denied);
  assert.throws(() => run(`update public.units set operational_status='active' where id=${offlineUnit};`), denied);
  assert.throws(() => asOwner(issue(key())), denied);
  assert.throws(() => asOwner(activate(unit, secondSigned, secondVersion)), denied);
  assert.throws(() => asOwner(importCall("portfolio")), denied);
  assert.throws(() => run(`update public.import_jobs set status='committing' where id=${readyPortfolio};`), denied);
  for (const [command, id, hash] of readyJobs) {
    assert.throws(() => asOwner(`${command}(${id},${hash})`), denied);
    const job = asOwner(`get_import_job_detail(${id})`);
    assert.equal(job.status, "ready", command);
    assert.equal(job.errorMessage, null, command);
  }
  assert.equal(page(), "1");
  assert.deepEqual(asOwner(propertyCall), propertyReceipt);
  assert.deepEqual(asOwner(priorImport), priorCreated);
  assert.deepEqual(asOwner(repeatCommit), priorCommit);
  assert.equal(asOwner(issue(agreement)).replayed, true);
  assert.equal(asOwner(leaseCall).tenancyId, existingTenancy.tenancyId);
  assert.equal(asOwner(`close_pending_rental_agreement(${agreement},'void',${org})`).status, "void");
  assert.equal(asOwner(preparation).status, "lease_preparation");
  assert.equal(asOwner(firstTour).version, 2);
  assert.equal(renewalCount(), 1);
  const planned = asOwner(renewalCall);
  assert.equal(planned.state, "scheduled");
  const blockedRenewal = quote(planned.renewalId);
  const renewalBlockers = (after = "null", limit = 25) =>
    `get_workspace_closure_scheduled_renewal_blockers(${org},${after},${limit})`;
  const renewalEvidence = () => run(`select jsonb_build_array(r.document_id,r.document_version_id,v.sha256_hex,r.prior_lease_id)
    from private.tenancy_renewals r join public.document_versions v on v.organization_id=r.organization_id and v.id=r.document_version_id
    where r.organization_id=${org} and r.id=${blockedRenewal};`);
  const evidence = renewalEvidence();
  assert.deepEqual(JSON.parse(evidence), [renewalDocument.slice(1, -1), renewalVersion.slice(1, -1), "b".repeat(64), existingTenancy.leaseId]);
  const renewalsTrace = () => run(`select jsonb_build_array(
    (select count(*) from audit.audit_events where organization_id=${org}),
    (select count(*) from private.outbox_events where organization_id=${org}),
    (select count(*) from private.tenancy_renewals where organization_id=${org}),
    (select count(*) from public.journal_transactions where organization_id=${org}));`);
  const beforeReads = renewalsTrace();
  assert.deepEqual(asOwner(renewalBlockers()), { organizationId: org.slice(1, -1), total: 1, nextId: null, items: [{
    renewalId: planned.renewalId, tenancyId: existingTenancy.tenancyId, propertyName: "Intake fixture property", unitCode: "C",
    startOn: planned.startOn, endOn: planned.endOn,
  }] });
  const [exactRenewal] = asOwner(`get_tenancy_renewal(${org},${tenancy})`).renewals;
  assert.equal(exactRenewal.id, planned.renewalId);
  assert.deepEqual(exactRenewal.signedDocument, { documentId: renewalDocument.slice(1, -1), versionId: renewalVersion.slice(1, -1) });
  assert.deepEqual(asOwner(renewalBlockers(blockedRenewal, 1)), { organizationId: org.slice(1, -1), total: 1, nextId: null, items: [] });
  assert.throws(() => run(auth + `set request.jwt.claim.aal='aal1'; select public.${renewalBlockers()};`), /MFA_REQUIRED/);
  assert.throws(() => run(auth + `set request.jwt.claim.sub=${reviewer}; select public.${renewalBlockers()};`), /WORKSPACE_OWNER_REQUIRED/);
  assert.throws(() => run(auth + `set crecy.active_organization_id=${key()}; select public.${renewalBlockers()};`), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => asOwner(renewalBlockers(key())), /CLOSURE_RENEWAL_CURSOR_UNAVAILABLE/);
  assert.throws(() => asOwner(renewalBlockers("null", 26)), /INVALID_CLOSURE_RENEWAL_PAGE/);
  assert.equal(renewalsTrace(), beforeReads);
  assert.equal(renewalEvidence(), evidence);
  assert.equal(asOwner(`transition_tenancy_renewal(${org},${tenancy},'cancel',${key()},${blockedRenewal},null,null,null,null,false)`).state, "canceled");
  assert.equal(renewalCount(), 0);
  const afterCancel = renewalsTrace();
  assert.deepEqual(asOwner(renewalBlockers()), { organizationId: org.slice(1, -1), total: 0, nextId: null, items: [] });
  assert.throws(() => asOwner(renewalBlockers(blockedRenewal)), /CLOSURE_RENEWAL_CURSOR_UNAVAILABLE/);
  assert.deepEqual(asOwner(`get_tenancy_renewal(${org},${tenancy})`).renewals, [{ ...exactRenewal, state: "canceled" }]);
  assert.equal(renewalsTrace(), afterCancel);
  assert.equal(renewalEvidence(), evidence);
  assert.throws(() => run(`update private.tenancy_renewals set state='scheduled',canceled_at=null where id=${quote(planned.renewalId)};`), denied);
  assert.throws(() => asOwner(scheduleRenewal()), denied);
  assert.equal(run(`select possession_end::text from public.tenancies where id=${tenancy};`), initialEnd);
  assert.throws(() => asOwner(confirmTour(lateTour)), denied);
  assert.throws(() => asOwner(confirmTour(tour, 2, 1)), denied);
  const renterTime = run(`select to_char(now() at time zone 'America/New_York'+interval '5 days','YYYY-MM-DD"T"HH24:MI');`);
  const renterReschedule = `manage_rental_prospect_tour(${tourSession},${tourReference(lateTour)},'reschedule',1,${key()},${json([renterTime])})`;
  const tourPreferences = () => run(`select jsonb_agg(starts_at order by position) from public.rental_tour_preferences where tour_request_id=${lateTour};`);
  const preferencesBefore = tourPreferences();
  assert.throws(() => run(`set role service_role; select public.${renterReschedule};`), denied);
  assert.equal(tourPreferences(), preferencesBefore);
  assert.equal(asOwner(`cancel_rental_tour(${org},${tour},2,${key()})`).status, "cancelled");
  assert.equal(asOwner(`close_rental_application(${org},${application},2,${key()})`).status, "closed");
  assert.throws(() => asOwner(prepare(lateApplication)), denied);
  assert.equal(run(`select status from public.rental_applications where id=${lateApplication};`), "submitted");
  assert.equal(run(`select count(*) from private.homeowner_lease_setups where source_rental_application_id=${lateApplication};`), "0");
  assert.equal(validate(readyPortfolio).status, "ready");
  run(`update public.units set operational_status='retired',archived_at=now() where id=${offlineUnit};`);
  const canceledId = readyJobs.at(-1)[1];
  const oldDetail = asOwner(`get_import_job_detail(${canceledId})`);
  const oldCount = asOwner(`get_organization_closure_readiness(${org})`).counts.unfinishedImportJobs;
  const reviewed = readCancellation(canceledId);
  const cancellationKey = key();
  const cancellation = cancelImport(canceledId, reviewed.revision, cancellationKey);
  assert.throws(() => run(auth.replace("'aal2'", "'aal1'") + `select public.${cancellation};`), /MFA_REQUIRED/);
  assert.throws(() => run(auth.replace(owner, renter) + `select public.${cancellation};`), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => asOwner(cancelImport(canceledId, reviewed.revision, key(), false)), /IMPORT_CANCELLATION_CONFIRMATION_REQUIRED/);
  const canceledReceipt = asOwner(cancellation);
  assert.equal(canceledReceipt.status, "canceled");
  assert.deepEqual(asOwner(cancellation), canceledReceipt);
  assert.throws(() => asOwner(cancelImport(readyPortfolio, reviewed.revision, cancellationKey)), /IDEMPOTENCY_CONFLICT/);
  assert.deepEqual(asOwner(`get_import_job_detail(${canceledId})`), { ...oldDetail, status: "canceled" });
  assert.equal(asOwner(`get_organization_closure_readiness(${org})`).counts.unfinishedImportJobs, oldCount - 1);
  assert.equal(readCancellation(canceledId).canceledAt, canceledReceipt.canceledAt);
  assert.equal(readCancellation(portfolioId).revision, null);
  assert.throws(() => asOwner(cancelImport(portfolioId, reviewed.revision)), /IMPORT_CANCELLATION_UNAVAILABLE/);
  const priorRevision = readCancellation(readyPortfolio).revision;
  assert.equal(validate(readyPortfolio).validationHash, readyJobs[0][2].slice(1, -1));
  assert.notEqual(readCancellation(readyPortfolio).revision, priorRevision);
  assert.throws(() => asOwner(cancelImport(readyPortfolio, priorRevision)), /IMPORT_CANCELLATION_REVISION_CHANGED/);

  run(changeStatus("active"));
  const success = asOwner(`commit_portfolio_import(${readyPortfolio},${quote(validate(readyPortfolio).validationHash)})`);
  assert.equal(success.status, "completed");
  async function raceImport(cancelFirst) {
    const id = quote(asOwner(importCall("portfolio")).importJobId);
    const hash = quote(validate(id).validationHash);
    const commit = `commit_portfolio_import(${id},${hash})`;
    const cancel = cancelImport(id, readCancellation(id).revision);
    const [first, second] = [watch(connect(db)), watch(connect(db))];
    try {
      const firstPid = await first.start();
      first.send(auth + `select public.${cancelFirst ? cancel : commit};\n\\echo IMPORT_WINNER_READY`);
      await first.until("IMPORT_WINNER_READY");
      const secondPid = await second.start();
      const expected = quote(cancelFirst ? "IMPORT_NOT_READY" : "IMPORT_CANCELLATION_UNAVAILABLE");
      second.send(auth + `do $$ begin
        perform public.${cancelFirst ? commit : cancel};
        raise exception 'COMPETING_IMPORT_COMMAND_SUCCEEDED';
        exception when others then
          if sqlerrm<>${expected} then raise; end if;
          raise notice 'COMPETING_IMPORT_DENIED';
      end $$;\n\\echo IMPORT_LOSER_REPLIED`);
      await waitForBlock(secondPid, firstPid);
      first.send("commit;\n\\echo IMPORT_WINNER_COMMITTED");
      await first.until("IMPORT_WINNER_COMMITTED");
      await second.until("IMPORT_LOSER_REPLIED");
      assert.match(second.errors, /COMPETING_IMPORT_DENIED/);
    } finally {
      first.stop();
      second.stop();
    }
    assert.equal(readCancellation(id).status, cancelFirst ? "canceled" : "completed");
  }
  await raceImport(false);
  await raceImport(true);
  const firstClose = watch(connect(db)), lateWrite = watch(connect(db)), lateLeasing = watch(connect(db));
  try {
    const holder = await firstClose.start();
    firstClose.send(changeStatus("closed") + "\n\\echo CLOSED_AHEAD");
    await firstClose.until("CLOSED_AHEAD");
    const waiting = await lateWrite.start();
    lateWrite.send(auth + ` do $$ begin
      perform public.${createUnit("Late write")};
      raise exception 'LATE_WRITE_SUCCEEDED';
      exception when object_not_in_prerequisite_state then
        if sqlerrm<>'WORKSPACE_NEW_WORK_UNAVAILABLE' then raise; end if;
        raise notice 'LATE_WRITE_DENIED';
    end $$;
    \\echo LATE_REPLIED`);
    await waitForBlock(waiting, holder);
    assert.equal(run(`select count(*) from (select id from public.organization_subscriptions where organization_id=${org} for update nowait) s;`), "1");
    const leasingPid = await lateLeasing.start();
    lateLeasing.send(auth + ` do $$ begin
      perform public.${scheduleRenewal()};
      raise exception 'LATE_RENEWAL_SUCCEEDED';
      exception when object_not_in_prerequisite_state then
        if sqlerrm<>'WORKSPACE_NEW_WORK_UNAVAILABLE' then raise; end if;
        raise notice 'LATE_RENEWAL_DENIED';
    end $$;
    \\echo RENEWAL_REPLIED`);
    await waitForBlock(leasingPid, holder);
    assert.equal(run(`select possession_end::text from public.tenancies where id=${tenancy};`), initialEnd);
    firstClose.send("commit;\n\\echo CLOSED_COMMITTED");
    await firstClose.until("CLOSED_COMMITTED");
    await lateWrite.until("LATE_REPLIED");
    assert.match(lateWrite.errors, /LATE_WRITE_DENIED/);
    await lateLeasing.until("RENEWAL_REPLIED");
    assert.match(lateLeasing.errors, /LATE_RENEWAL_DENIED/);
  } finally {
    firstClose.stop();
    lateWrite.stop();
    lateLeasing.stop();
  }
  assert.equal(run(`select count(*) from public.units where organization_id=${org} and unit_code='Late write';`), "0");
  assert.equal(renewalCount(), 0);
  assert.throws(() => asOwner(importCall("combined")), denied);
  const closedPendingId = readyJobs[1][1];
  assert.equal(asOwner(cancelImport(closedPendingId, readCancellation(closedPendingId).revision)).status, "canceled");
  assert.deepEqual(asOwner(cancellation), canceledReceipt);
  assert.equal(run(`select count(*) from audit.audit_events where organization_id=${org} and resource_id=${canceledId} and action_code='import.canceled';`), "1");
  assert.equal(run(`select count(*) from private.outbox_events where organization_id=${org} and aggregate_id=${canceledId} and event_type='import.canceled';`), "1");
  assert.equal(run(`select count(*) from audit.audit_events where organization_id=${org} and action_code='import.failed';`), "0");
  assert.equal(run(`select count(*) from public.organizations where id=${org} and status='closed';`), "1");
  console.log(JSON.stringify({ postgres, migrations, fkWhileClosureWaited: true, closureFirstRejected: true,
    inventoryAndLeaseIntake: true, fiveImportCommitsFenced: true, importValidationRetained: true,
    agreementVoidRetained: true, historicalReplay: true, importCompatibleWithFkKeyShare: true,
    markerBeforeSubscription: true, resumedImport: true, newLeasePreparationDenied: true,
    signedRenewalCountAndCancellation: true, signedRenewalBlockersReadOnly: true, signedRenewalEvidenceRetained: true,
    tourAdmissionAndCancellation: true, renterRescheduleRollback: true,
    staleImportCancellationDenied: true, cancellationOrCommitWins: true, closedImportCancellationRetainsSource: true }));
});
