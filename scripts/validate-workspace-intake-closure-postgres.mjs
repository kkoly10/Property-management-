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
  const [owner, renter, org, entity, book, source, sourceVersion] = Array.from({ length: 7 }, key);
  const auth = `set role authenticated; set request.jwt.claim.sub=${owner}; set request.jwt.claim.aal='aal2';`;
  const asOwner = (call) => JSON.parse(run(auth + "select public." + call + ";"));
  const changeStatus = (status) => `update public.organizations set status=${quote(status)} where id=${org};`;
  const denied = /WORKSPACE_NEW_WORK_UNAVAILABLE/;
  const page = () => run(`select count(*) from public.tenancies where organization_id=${org};`);

  run(`insert into auth.users(id,email,email_confirmed_at)
      values (${owner},'intake-owner@example.invalid',now()),(${renter},'intake-renter@example.invalid',now());
    insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,created_by)
      values(${org},'Workspace intake fixture',${org},'US','en-US','UTC','property_manager',${owner});
    insert into public.organization_memberships(organization_id,user_id,role_code,status) values(${org},${owner},'org_owner','active');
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
  const today = run("select (now() at time zone 'America/New_York')::date::text;");
  const household = { displayName: "Fixture resident", members: [{
    firstName: "Fixture", lastName: "Renter", primaryContact: true, financiallyResponsible: true,
    email: "intake-renter@example.invalid",
  }] };
  const activate = (unitId, document, version, operation = key()) => `activate_existing_lease(${org},${property},${unitId},${json(household)},
    ${json({ source: "operator_supplied", startDate: today, rentAmountMinor: 110000, currencyCode: "USD", rentFrequency: "monthly",
      signedDocumentId: document.slice(1, -1), signedDocumentVersionId: version.slice(1, -1) })},0,${quote(today)},${operation})`;
  const leaseCall = activate(closeoutUnit, signed, signedVersion);
  const existingTenancy = asOwner(leaseCall);
  assert.equal(existingTenancy.possessionStatus, "active");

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
    admitted.send(`select private.lock_workspace_open_for_new_work(${org});\n\\echo MARKER_SHARED`);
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
  assert.equal(validate(readyPortfolio).status, "ready");
  run(`update public.units set operational_status='retired',archived_at=now() where id=${offlineUnit};
    update public.import_jobs set status='canceled' where id=${readyJobs.at(-1)[1]};`);

  run(changeStatus("active"));
  const success = asOwner(`commit_portfolio_import(${readyPortfolio},${quote(validate(readyPortfolio).validationHash)})`);
  assert.equal(success.status, "completed");
  const firstClose = watch(connect(db)), lateWrite = watch(connect(db));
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
    firstClose.send("commit;\n\\echo CLOSED_COMMITTED");
    await firstClose.until("CLOSED_COMMITTED");
    await lateWrite.until("LATE_REPLIED");
    assert.match(lateWrite.errors, /LATE_WRITE_DENIED/);
  } finally {
    firstClose.stop();
    lateWrite.stop();
  }
  assert.equal(run(`select count(*) from public.units where organization_id=${org} and unit_code='Late write';`), "0");
  assert.throws(() => asOwner(importCall("combined")), denied);
  assert.equal(run(`select count(*) from audit.audit_events where organization_id=${org} and action_code='import.failed';`), "0");
  assert.equal(run(`select count(*) from public.organizations where id=${org} and status='closed';`), "1");
  console.log(JSON.stringify({ postgres, migrations, fkWhileClosureWaited: true, closureFirstRejected: true,
    inventoryAndLeaseIntake: true, fiveImportCommitsFenced: true, importValidationRetained: true,
    agreementVoidRetained: true, historicalReplay: true, importCompatibleWithFkKeyShare: true,
    markerBeforeSubscription: true, resumedImport: true }));
});
