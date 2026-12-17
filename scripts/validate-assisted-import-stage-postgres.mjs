import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as pause } from "node:timers/promises";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const json = (value) => quote(JSON.stringify(value)) + "::jsonb";
const key = () => quote(randomUUID());

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  const db = "crecy_assisted_import_stage";
  psql("postgres", `create database ${db}`);
  const migrations = replayCurrentSchema(psql, db);
  const run = (sql) => psql(db, sql, { script: true });
  const [owner, otherOwner, manager, org, otherOrg, assessment, entity, book, doc, version, replacement] =
    Array.from({ length: 11 }, key);
  const auth = (actor, aal = "aal2") => `set role authenticated; set request.jwt.claim.sub=${actor}; set request.jwt.claim.aal=${quote(aal)};`;
  const asOwner = (call) => JSON.parse(run(auth(owner) + `select public.${call};`) || "null");
  const email = quote(`${randomUUID()}@example.invalid`);
  run(`insert into auth.users(id,email,email_confirmed_at) values
      (${owner},${email},now()),(${otherOwner},'other@example.invalid',now()),(${manager},'manager@example.invalid',now());
    insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,created_by)
      values(${org},'Stage fixture',${org},'US','en-US','UTC','property_manager',${owner}),
        (${otherOrg},'Other workspace',${otherOrg},'US','en-US','UTC','property_manager',${otherOwner});
    insert into public.organization_memberships(organization_id,user_id,role_code,status) values
      (${org},${owner},'org_owner','active'),(${otherOrg},${owner},'org_owner','active'),
      (${otherOrg},${otherOwner},'org_owner','active'),(${org},${manager},'property_manager','active');
    insert into public.organization_subscriptions(organization_id,plan_code,country_price_book,status)
      values(${org},'growth','US','active');
    insert into public.operating_entities(id,organization_id,legal_name,display_name,country_code,entity_type,status,created_by)
      values(${entity},${org},'Stage fixture entity','Stage fixture entity','US','company','active',${owner});
    insert into public.accounting_books(id,organization_id,operating_entity_id,name,functional_currency_code)
      values(${book},${org},${entity},'Stage fixture book','USD');
    insert into private.enterprise_assessments(id,operation_key,request_hash,company_name,contact_name,contact_email,regions,
      unit_range,property_range,current_system,needs,status,accepted_at,validation_handoff_at)
      values(${assessment},gen_random_uuid(),'fixture','Stage fixture','Fixture contact',${email},array['US'],
        '500_to_999','10_to_49','property_software',array['migration'],'validation_handoff',now(),now());
    insert into public.documents(id,organization_id,document_type,title) values(${doc},${org},'portfolio_import','Fixture CSV');
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,upload_status) values
      (${version},${org},${doc},1,'private-documents',${version},'text/csv',512,repeat('a',64),'fixture.csv','clean'),
      (${replacement},${org},${doc},2,'private-documents',${replacement},'text/csv',512,repeat('b',64),'fixture-v2.csv','clean');`);
  asOwner(`claim_assisted_workspace(${org},${assessment},${key()})`);

  const mapping = { propertyName: "Property", propertyType: "Type", addressLine1: "Address", locality: "City",
    subdivisionCode: "State", postalCode: "Postal", countryCode: "Country", timeZone: "TZ", unitCode: "Unit" };
  function ready(label, address) {
    const row = { Property: label, Type: "multifamily", Address: address, City: "Richmond", State: "VA",
      Postal: "23220", Country: "US", TZ: "America/New_York", Unit: "A1" };
    const created = asOwner(`create_import_job(${org},'portfolio',${doc},${version},${json(Object.keys(row))},${json([row])},${key()})`);
    const job = quote(created.importJobId);
    const validated = asOwner(`validate_portfolio_import(${job},${json(mapping)},${json({ dedupeMode: "strict", dateLocale: "en-US" })})`);
    assert.equal(validated.status, "ready", JSON.stringify(validated));
    return { job, hash: quote(validated.validationHash) };
  }
  const attempt = (stageJob, state, expectedVersion, proofHash, op = key(), organization = org) =>
    `record_assisted_import_stage(${organization},${assessment},${stageJob.job},${expectedVersion},${quote(proofHash)},${quote(state)},true,${op})`;
  const validation = (stageJob, revision) =>
    asOwner(`record_assisted_import_validation(${org},${assessment},${revision},${stageJob.job},${stageJob.hash},${key()})`);
  const read = (stageJob) => asOwner(`get_assisted_import_stage(${org},${stageJob.job})`);
  const commit = ({ job, hash }) => `commit_portfolio_import(${job},${hash})`;
  const from = (actor, call, level) => () => run(auth(actor, level) + `select public.${call};`);
  const proofFixture = ready("Stage approval property", "620 Synthetic Avenue");

  const firstValidation = validation(proofFixture, 0);
  const first = read(proofFixture);
  assert.equal(first.proof.validationReceiptId, firstValidation.receiptId);
  assert.equal(first.proof.revision, 1);
  assert.equal(first.proof.sourceVersionId, version.slice(1, -1));
  assert.equal(first.proof.sourceSha256, "a".repeat(64));
  const hold = attempt(proofFixture, "held", 0, first.proof.proofHash);
  assert.throws(from(manager, hold), /WORKSPACE_OWNER_REQUIRED/);
  assert.throws(from(owner, hold, "aal1"), /MFA_REQUIRED/);
  assert.throws(from(otherOwner, hold), /ORGANIZATION_SCOPE_DENIED|WORKSPACE_OWNER_REQUIRED/);
  assert.throws(from(owner, attempt(proofFixture, "held", 0, first.proof.proofHash, key(), otherOrg)), /ASSISTED_IMPORT_STAGE_UNAVAILABLE/);
  assert.equal(asOwner(`get_assisted_import_stage(${otherOrg},${proofFixture.job})`), null);
  const ordinaryReview = asOwner(`get_import_job_cancellation(${org},${proofFixture.job})`);
  const ordinaryCancel = `cancel_import_job(${org},${proofFixture.job},${quote(ordinaryReview.revision)},true,${key()})`;
  const staleSession = connect(db);
  staleSession.stdin.on("error", () => {});
  const staleExit = once(staleSession, "exit");
  let staleOutput = "", staleErrors = "";
  staleSession.stdout.on("data", (chunk) => { staleOutput += chunk; });
  staleSession.stderr.on("data", (chunk) => { staleErrors += chunk; });
  const staleWait = async (marker) => {
    for (let i = 0; i < 100 && !staleOutput.includes(marker) && staleSession.exitCode === null; i++) await pause(25);
    assert.ok(staleOutput.includes(marker), staleErrors);
  };
  try {
    staleSession.stdin.write(`begin isolation level repeatable read; set local statement_timeout='8s'; ${auth(owner)}
      select public.get_import_job_cancellation(${org},${proofFixture.job});\n\\echo ORDINARY_REVIEW_PINNED\n`);
    await staleWait("ORDINARY_REVIEW_PINNED");
    assert.equal(asOwner(hold).state, "held");
    for (const [call, label] of [[ordinaryCancel, "CANCEL"], [commit(proofFixture), "COMMIT"]]) {
      staleSession.stdin.write(`do $$begin
        perform public.${call}; raise exception 'STALE_IMPORT_COMMAND_SUCCEEDED';
        exception when serialization_failure then raise notice 'STALE_IMPORT_${label}_DENIED';
      end$$;\n\\echo STALE_${label}_REPLIED\n`);
      await staleWait(`STALE_${label}_REPLIED`);
      assert.match(staleErrors, new RegExp(`STALE_IMPORT_${label}_DENIED`));
    }
  } finally {
    staleSession.stdin.end("rollback;\n\\q\n");
    await staleExit;
  }
  assert.deepEqual(asOwner(`get_import_job_cancellation(${org},${proofFixture.job})`), {
    status: "ready", assisted: true, canceledAt: null, revision: null,
  });
  assert.throws(from(owner, ordinaryCancel), /IMPORT_CANCELLATION_ASSISTED/);
  assert.equal(asOwner(hold).version, 1);
  assert.throws(from(owner, commit(proofFixture)), /ASSISTED_IMPORT_APPROVAL_REQUIRED/);

  const approvalKey = key();
  const approve = attempt(proofFixture, "approved", 1, first.proof.proofHash, approvalKey);
  const approval = asOwner(approve);
  assert.deepEqual(asOwner(approve), approval);
  assert.throws(from(owner, attempt(proofFixture, "canceled", 1, first.proof.proofHash, approvalKey)), /IDEMPOTENCY_CONFLICT/);
  assert.throws(from(owner, attempt(proofFixture, "approved", 1, first.proof.proofHash)), /ASSISTED_IMPORT_STAGE_VERSION_CHANGED/);
  assert.equal(read(proofFixture).importStatus, "ready");
  assert.equal(run(`select count(*) from public.properties where organization_id=${org};`), "0");

  run(`update public.import_jobs set source_document_version_id=${replacement} where id=${proofFixture.job};`);
  assert.equal(read(proofFixture).latest.current, false);
  assert.throws(from(owner, commit(proofFixture)), /ASSISTED_IMPORT_STAGE_PROOF_CHANGED/);
  assert.deepEqual(asOwner(approve), approval);
  run(`update public.import_jobs set source_document_version_id=${version} where id=${proofFixture.job};`);
  run(`update public.document_versions set sha256_hex=repeat('c',64) where id=${version};`);
  assert.throws(from(owner, commit(proofFixture)), /ASSISTED_IMPORT_STAGE_PROOF_CHANGED/);
  run(`update public.document_versions set sha256_hex=repeat('a',64) where id=${version};`);
  run(`update public.document_versions set upload_status='quarantined' where id=${version};`);
  assert.throws(from(owner, commit(proofFixture)), /ASSISTED_IMPORT_STAGE_PROOF_CHANGED/);
  run(`update public.document_versions set upload_status='clean' where id=${version};`);
  validation(proofFixture, 1);
  assert.throws(from(owner, commit(proofFixture)), /ASSISTED_IMPORT_STAGE_PROOF_CHANGED/);
  const refreshed = read(proofFixture).proof;
  assert.notEqual(refreshed.proofHash, first.proof.proofHash);
  assert.equal(asOwner(attempt(proofFixture, "held", 2, refreshed.proofHash)).version, 3);
  assert.equal(asOwner(attempt(proofFixture, "approved", 3, refreshed.proofHash)).version, 4);

  const writer = connect(db);
  writer.stdin.on("error", () => {});
  let caseLocked = false;
  writer.stdout.on("data", (chunk) => { if (String(chunk).includes("CASE_WRITER_READY")) caseLocked = true; });
  const ended = once(writer, "exit");
  try {
    writer.stdin.write(`begin; select 1 from private.assisted_workspace_claims where organization_id=${org} for update;\n\\echo CASE_WRITER_READY\n`);
    for (let attempt = 0; attempt < 60 && !caseLocked; attempt++) await pause(25);
    assert.equal(caseLocked, true);
    assert.throws(from(owner, commit(proofFixture)), /ASSISTED_IMPORT_STAGE_BUSY/);
    assert.equal(read(proofFixture).importStatus, "ready");
  } finally {
    writer.stdin.end("rollback;\n\\q\n");
    await ended;
  }

  const committed = asOwner(commit(proofFixture));
  assert.equal(committed.status, "completed", JSON.stringify(committed));
  assert.deepEqual(asOwner(commit(proofFixture)), committed);
  assert.throws(from(owner, attempt(proofFixture, "canceled", 4, refreshed.proofHash)), /ASSISTED_IMPORT_STAGE_UNAVAILABLE/);

  const ordinary = ready("Ordinary import property", "621 Synthetic Avenue");
  assert.equal(asOwner(commit(ordinary)).status, "completed");
  const canceled = ready("Canceled staged property", "622 Synthetic Avenue");
  validation(canceled, 2);
  const canceledProof = read(canceled).proof.proofHash;
  asOwner(attempt(canceled, "held", 0, canceledProof));
  run(`update private.enterprise_assessments set status='closed' where id=${assessment};`);
  assert.throws(from(owner, attempt(canceled, "approved", 1, canceledProof)), /ASSISTED_IMPORT_STAGE_PROOF_CHANGED/);
  const cancel = attempt(canceled, "canceled", 1, canceledProof);
  const cancellation = asOwner(cancel);
  assert.deepEqual(asOwner(cancel), cancellation);
  assert.equal(read(canceled).importStatus, "canceled");
  assert.throws(from(owner, commit(canceled)), /IMPORT_NOT_READY/);
  assert.throws(from(owner, `validate_portfolio_import(${canceled.job},${json(mapping)},${json({})})`), /IMPORT_STATE_CONFLICT/);

  assert.equal(run(`select count(*) from public.properties where organization_id=${org};`), "2");
  assert.equal(run(`select count(*) from public.tenancies where organization_id=${org};`), "0");
  assert.equal(run(`select count(*) from public.journal_transactions where organization_id=${org};`), "0");
  const stageEvents = run(`select count(*) from private.outbox_events where organization_id=${org}
    and event_type='assisted_implementation.import_stage_recorded';`);
  assert.equal(stageEvents, "6");
  console.log(JSON.stringify({ postgres, migrations, ownerMfa: true, exactWorkspace: true, approvalAndReplay: true,
    changedSourceOrChecksumDenied: true, quarantineDenied: true, staleRevisionDenied: true, caseLockRetry: true, stageEvents: Number(stageEvents),
    ordinaryCommit: true, cancellationAndReplay: true, staleOrdinaryCancelAndCommitDenied: true, noTenancyOrJournal: true }));
});
