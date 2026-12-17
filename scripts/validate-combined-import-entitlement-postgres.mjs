import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as pause } from "node:timers/promises";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const json = (value) => quote(JSON.stringify(value)) + "::jsonb";
const key = () => quote(randomUUID());

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  const db = "crecy_combined_import_entitlement";
  psql("postgres", `create database ${db}`);
  const migrations = replayCurrentSchema(psql, db);
  const run = (sql) => psql(db, sql, { script: true });
  const [owner, org, assessment, entity, book, property, unit, doc, version] = Array.from({ length: 9 }, key);
  const auth = `set role authenticated; set request.jwt.claim.sub=${owner}; set request.jwt.claim.aal='aal2';`;
  const asOwner = (call) => JSON.parse(run(`${auth} select public.${call};`));
  const email = quote(`${randomUUID()}@example.invalid`);
  run(`insert into auth.users(id,email,email_confirmed_at) values (${owner},${email},now());
    insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,created_by)
      values(${org},'Import entitlement fixture',${org},'US','en-US','UTC','property_manager',${owner});
    insert into public.organization_memberships(organization_id,user_id,role_code,status)
      values(${org},${owner},'org_owner','active');
    insert into public.organization_subscriptions(organization_id,plan_code,country_price_book,status,trial_ends_at)
      values(${org},'growth','US','trialing',now()+interval '7 days');
    insert into public.operating_entities(id,organization_id,legal_name,display_name,country_code,entity_type,status,created_by)
      values(${entity},${org},'Fixture operating entity','Fixture operating entity','US','company','active',${owner});
    insert into public.accounting_books(id,organization_id,operating_entity_id,name,functional_currency_code)
      values(${book},${org},${entity},'Fixture book','USD');
    insert into public.properties(id,organization_id,operating_entity_id,accounting_book_id,country_profile_id,name,property_type,
      country_code,locality,address_line1,time_zone,status)
      select ${property},${org},${entity},${book},id,'Fixture rentals','multifamily','US','Richmond','591 Fixture Avenue',
        'America/New_York','active' from public.country_profiles where code='US_NATIONAL' and version=1;
    insert into public.units(id,organization_id,property_id,unit_code) values(${unit},${org},${property},'1A');
    insert into private.enterprise_assessments(id,operation_key,request_hash,company_name,contact_name,contact_email,regions,
      unit_range,property_range,current_system,needs,status,accepted_at,validation_handoff_at)
      values(${assessment},gen_random_uuid(),'fixture','Fixture company','Fixture contact',${email},array['US'],
        '500_to_999','10_to_49','property_software',array['migration'],'validation_handoff',now(),now());
    insert into public.documents(id,organization_id,document_type,title) values(${doc},${org},'portfolio_import','Fixture CSV');
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,upload_status)
      values(${version},${org},${doc},1,'private-documents',${version},'text/csv',512,repeat('a',64),'fixture.csv','clean');`);

  asOwner(`claim_assisted_workspace(${org},${assessment},${key()})`);
  const mapping = { propertyName: "Property", propertyType: "Type", addressLine1: "Address", locality: "City",
    countryCode: "Country", timeZone: "TZ", unitCode: "Unit", primaryFirstName: "First", primaryLastName: "Last",
    leaseStartDate: "Start", rentAmountMinor: "Rent", rentFrequency: "Frequency", currencyCode: "Currency",
    openingBalanceMinor: "Opening" };
  const start = run("select current_date+10;");
  const row = { Property: "Fixture rentals", Type: "multifamily", Address: "591 Fixture Avenue", City: "Richmond",
    Country: "US", TZ: "America/New_York", Unit: "1A", First: "Fixture", Last: "Resident", Start: start,
    Rent: "135000", Frequency: "monthly", Currency: "USD", Opening: "90000" };
  const job = quote(asOwner(`create_import_job(${org},'combined',${doc},${version},${json(Object.keys(row))},${json([row])},${key()})`).importJobId);
  const validated = asOwner(`validate_combined_import(${job},${json(mapping)},${json({ dedupeMode: "strict", dateLocale: "en-US" })})`);
  assert.equal(validated.status, "ready", JSON.stringify(validated));
  assert.equal(validated.totals.newUnits, 0);
  const hash = quote(validated.validationHash);
  const linked = asOwner(`record_assisted_import_validation(${org},${assessment},0,${job},${hash},${key()})`);
  const stage = () => asOwner(`get_assisted_import_stage(${org},${job})`);
  const proof = stage().proof;
  assert.equal(proof.validationReceiptId, linked.receiptId);
  assert.equal(proof.sourceVersionId, version.slice(1, -1));
  const stageAction = (status, expectedVersion) => asOwner(`record_assisted_import_stage(${org},${assessment},${job},${expectedVersion},
    ${quote(proof.proofHash)},${quote(status)},true,${key()})`);
  assert.equal(stageAction("held", 0).state, "held");
  const approval = stageAction("approved", 1);
  const ready = stage();
  assert.equal(ready.latest.actionId, approval.actionId);
  assert.equal(ready.latest.current, true);

  const commit = () => asOwner(`commit_combined_import(${job},${hash})`);
  const footprint = () => JSON.parse(run(`select jsonb_build_object(
    'properties',(select count(*) from public.properties where organization_id=${org}),
    'units',(select count(*) from public.units where organization_id=${org}),
    'tenancies',(select count(*) from public.tenancies where organization_id=${org}),
    'leases',(select count(*) from public.leases where organization_id=${org}),
    'schedules',(select count(*) from public.charge_schedules where organization_id=${org}),
    'journals',(select count(*) from public.journal_transactions where organization_id=${org}),
    'commitAudit',(select count(*) from audit.audit_events where resource_id=${job} and action_code in ('import.failed','import.committed')),
    'commitOutbox',(select count(*) from private.outbox_events where aggregate_id=${job} and event_type in ('import.failed','import.committed')));`));
  const baseline = { properties: 1, units: 1, tenancies: 0, leases: 0, schedules: 0, journals: 0, commitAudit: 0, commitOutbox: 0 };
  const remainsReady = () => {
    assert.deepEqual(stage(), ready);
    assert.equal(run(`select status||':'||validation_hash||':'||source_document_version_id from public.import_jobs where id=${job};`),
      `ready:${validated.validationHash}:${version.slice(1, -1)}`);
    assert.deepEqual(footprint(), baseline);
  };
  const free = JSON.parse(run(`set role service_role; select public.choose_platform_free_plan(${owner},'aal2',${org});`));
  assert.deepEqual(free, { status: "free", replayed: false });
  assert.throws(commit, /IMPORT_PLAN_UNAVAILABLE/);
  remainsReady();

  // Simulate normalized local billing states without a provider or checkout.
  run(`update public.organization_subscriptions set plan_code='growth',status='restricted' where organization_id=${org};`);
  assert.throws(commit, /IMPORT_PLAN_UNAVAILABLE/);
  remainsReady();
  run(`update public.organization_subscriptions set status='trialing',trial_ends_at=now()-interval '1 second' where organization_id=${org};`);
  assert.throws(commit, /IMPORT_PLAN_UNAVAILABLE/);
  remainsReady();
  run(`update public.organization_subscriptions set status='active' where organization_id=${org};`);

  const unitWriter = connect(db);
  const writerExited = once(unitWriter, "exit");
  unitWriter.stdin.on("error", () => {});
  let output = "", errors = "";
  unitWriter.stdout.on("data", (chunk) => { output += chunk; });
  unitWriter.stderr.on("data", (chunk) => { errors += chunk; });
  try {
    unitWriter.stdin.write(`begin; select 1 from public.units where id=${unit} for update;\n\\echo UNIT_LOCKED\n`);
    for (let attempt = 0; attempt < 100 && !output.includes("UNIT_LOCKED") && unitWriter.exitCode === null; attempt++) await pause(25);
    assert.ok(output.includes("UNIT_LOCKED"), errors);
    assert.throws(commit, /IMPORT_COMMIT_BUSY/);
    remainsReady();
  } finally {
    unitWriter.stdin.end("rollback;\n\\q\n");
    await writerExited;
  }

  const committed = commit();
  assert.equal(committed.status, "completed", JSON.stringify(committed));
  assert.deepEqual(committed.committed, { properties: 0, units: 0, tenancies: 1, openingBalances: 1 });
  assert.equal(run(`select unit_id from public.tenancies where organization_id=${org};`), unit.slice(1, -1));
  run(`update public.organization_subscriptions set status='restricted' where organization_id=${org};`);
  assert.deepEqual(commit(), committed);
  assert.deepEqual(footprint(), { properties: 1, units: 1, tenancies: 1, leases: 1, schedules: 1, journals: 1, commitAudit: 1, commitOutbox: 1 });
  console.log(JSON.stringify({ postgres, migrations, freePlanDenied: true, restrictedPlanDenied: true, expiredTrialDenied: true,
    unitLockRetry: true, retainedApproval: true, reusedInventory: true, exactCommitAfterPlanRestored: true, completedReceiptAfterPlanLoss: true }));
});
