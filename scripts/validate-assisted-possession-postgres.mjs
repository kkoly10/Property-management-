import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { recordSyntheticRentSettlement } from "./validate-professional-first-cycle-accounting.mjs";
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
  return {
    send(sql) { process.stdin.write(sql + "\n"); },
    get errors() { return errors; },
    async until(marker) {
      for (let attempt = 0; attempt < 120 && !ended; attempt++) {
        if (output.includes(marker)) return;
        await sleep(25);
      }
      if (!output.includes(marker)) throw new Error(`Disposable session failed to reach ${marker}. ${errors}`);
    },
    stop() { if (!ended) process.stdin.end("rollback;\n\\q\n"); },
  };
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  const db = "crecy_assisted_possession";
  psql("postgres", "create database " + db);
  const migrations = replayCurrentSchema(psql, db);
  const run = (sql) => psql(db, sql, { script: true });
  const [owner, stranger, org, caseId, entity, book, csv, csvVersion] = Array.from({ length: 8 }, key);
  const auth = (user, aal = "aal2") => `set role authenticated; set request.jwt.claim.sub=${user}; set request.jwt.claim.aal=${quote(aal)};`;
  const asOwner = (call, aal) => JSON.parse(run(auth(owner, aal) + "select public." + call + ";"));
  const asService = (call) => JSON.parse(run("set role service_role; select public." + call + ";"));
  const worker = "start_due_homeowner_tenancies(now()+interval '15 days',100)";
  const email = quote(randomUUID() + "@example.invalid");
  run(`insert into auth.users(id,email,email_confirmed_at) values (${owner},${email},now()),(${stranger},'stranger@example.invalid',now());
    insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,created_by)
      values(${org},'Scheduled import fixture',${org},'US','en-US','UTC','property_manager',${owner});
    insert into public.organization_memberships(organization_id,user_id,role_code,status) values(${org},${owner},'org_owner','active');
    insert into public.organization_subscriptions(organization_id,plan_code,country_price_book,status) values(${org},'growth','US','active');
    insert into public.operating_entities(id,organization_id,legal_name,display_name,country_code,entity_type,status,created_by)
      values(${entity},${org},'Scheduled import entity','Scheduled import entity','US','company','active',${owner});
    insert into public.accounting_books(id,organization_id,operating_entity_id,name,functional_currency_code) values(${book},${org},${entity},'Opening book','USD');
    insert into private.enterprise_assessments(id,operation_key,request_hash,company_name,contact_name,contact_email,regions,
      unit_range,property_range,current_system,needs,status,accepted_at,validation_handoff_at)
    values(${caseId},gen_random_uuid(),'fixture','Fixture company','Fixture contact',${email},array['US'],
      '500_to_999','10_to_49','property_software',array['migration'],'validation_handoff',now(),now());
    insert into public.documents(id,organization_id,document_type,title) values(${csv},${org},'portfolio_import','Synthetic combined import');
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,upload_status)
      values(${csvVersion},${org},${csv},1,'private-documents',${csvVersion},'text/csv',512,repeat('a',64),'portfolio.csv','clean');`);
  asOwner(`claim_assisted_workspace(${org},${caseId},${key()})`);
  const propertyZone = "Pacific/Honolulu";
  const payerZone = "Pacific/Kiritimati";
  // These two calendars are exactly one day apart at the same instant.
  const calendar = JSON.parse(run(`select jsonb_build_object(
    'propertyToday',(now() at time zone ${quote(propertyZone)})::date,
    'propertyNext',(now() at time zone ${quote(propertyZone)})::date+1,
    'payerToday',(now() at time zone ${quote(payerZone)})::date);`));
  assert.equal(calendar.payerToday, calendar.propertyNext);
  const start = calendar.propertyNext;
  const sample = { Property: "Held property", Type: "multifamily", Address: "590 Fixture Avenue", City: "Honolulu", State: "HI",
    Postal: "96813", Country: "US", TZ: propertyZone, Unit: "1A", First: "Fixture", Last: "Resident",
    Start: start, Rent: "135000", Freq: "monthly", Currency: "USD", Opening: "90000" };
  const laterStart = run("select (current_date+90)::text;");
  const additional = Array.from({ length: 26 }, (_, index) => ({
    ...sample, Property: "Additional property", Address: `${610 + index} Fixture Avenue`, Start: laterStart, Opening: "0",
  }));
  const rows = [sample, { ...sample, Unit: "2A", First: "Second", Opening: "0" },
    { ...sample, Property: "Ordinary property", Address: "591 Fixture Avenue", Opening: "0" },
    { ...sample, Property: "Second held property", Address: "592 Fixture Avenue", Opening: "0" }, ...additional];
  const mapping = { propertyName: "Property", propertyType: "Type", addressLine1: "Address", locality: "City", subdivisionCode: "State",
    postalCode: "Postal", countryCode: "Country", timeZone: "TZ", unitCode: "Unit", primaryFirstName: "First",
    primaryLastName: "Last", leaseStartDate: "Start", rentAmountMinor: "Rent", rentFrequency: "Freq", currencyCode: "Currency",
    openingBalanceMinor: "Opening" };
  const createReady = (input) => {
    const created = asOwner(`create_import_job(${org},'combined',${csv},${csvVersion},${json(Object.keys(sample))},${json(input)},${key()})`);
    const job = quote(created.importJobId);
    const validated = asOwner(`validate_combined_import(${job},${json(mapping)},${json({ dedupeMode: "strict", dateLocale: "en-US" })})`);
    assert.equal(validated.status, "ready", JSON.stringify(validated));
    return { job, hash: quote(validated.validationHash) };
  };
  const { job, hash } = createReady(rows);
  const receipt = asOwner(`record_assisted_import_validation(${org},${caseId},0,${job},${hash},${key()})`);
  const committed = asOwner(`commit_combined_import(${job},${hash})`);
  assert.equal(committed.status, "completed", JSON.stringify(committed));
  assert.equal(committed.committed.openingBalances, 1);

  const readReview = () => asOwner(`get_assisted_cutover_review(${org})`);
  const { sourceDocumentId, ...publicProof } = readReview().proof;
  assert.equal(quote(sourceDocumentId), csv);
  assert.equal(quote(publicProof.sourceVersionId), csvVersion);
  assert.equal(publicProof.sourceSha256, "a".repeat(64));
  assert.equal(quote(publicProof.validationHash), hash);
  assert.equal(publicProof.reportDocumentId, committed.reportDocumentId);
  assert.deepEqual(publicProof, JSON.parse(run(`select private.assisted_cutover_proof(${org},${caseId});`)));
  assert.equal(publicProof.openingBalances, 1);
  assert.equal(publicProof.reversedOpeningBalances, 0);
  const readOpeningEntries = () => JSON.parse(run(`select jsonb_agg(jsonb_build_object('journalId',j.id,'id',e.id,
    'sourceId',j.source_id,'tenancyId',e.tenancy_id,'account',a.account_code,'debit',e.debit_minor,'credit',e.credit_minor)
    order by a.account_code) from public.journal_transactions j
    join public.journal_entries e on e.organization_id=j.organization_id and e.journal_transaction_id=j.id
    join public.ledger_accounts a on a.organization_id=e.organization_id and a.id=e.ledger_account_id
    where j.organization_id=${org} and j.transaction_type='opening_balance' and j.metadata->>'importJobId'=${job};`));
  const openingEntries = readOpeningEntries();
  const review = () => {
    const { proof } = readReview();
    assert.ok(proof);
    const saved = asOwner(`record_assisted_cutover_review(${org},${caseId},${quote(receipt.receiptId)},${quote(proof.proofHash)},true,${key()})`);
    return { id: quote(saved.reviewId), hash: quote(proof.proofHash) };
  };
  const readStages = () => asOwner(`get_assisted_possession_stages(${org},${job})`);
  const stages = readStages();
  const held = quote(stages.find((stage) => stage.propertyName === "Held property").propertyId);
  const ordinary = quote(stages.find((stage) => stage.propertyName === "Ordinary property").propertyId);
  const sibling = quote(stages.find((stage) => stage.propertyName === "Second held property").propertyId);
  const stagedPropertyPage = (after = "null", selected = "null", importJob = job, validationReceipt = quote(receipt.receiptId)) =>
    `get_assisted_possession_property_page(${org},${importJob},${validationReceipt},${after},${selected},25)`;
  const firstProperties = asOwner(stagedPropertyPage("null", held));
  assert.deepEqual(firstProperties, {
    organizationId: org.slice(1, -1), importJobId: job.slice(1, -1),
    validationReceiptId: receipt.receiptId, invalidCursor: false, items: stages.slice(0, 25),
    selected: stages.find(({ propertyId }) => quote(propertyId) === held), nextId: stages[24].propertyId,
  });
  assert.equal(firstProperties.items.some(({ propertyId }) => quote(propertyId) === held), false);
  const remaining = asOwner(stagedPropertyPage(quote(firstProperties.nextId)));
  assert.deepEqual(remaining.items, stages.slice(25));
  assert.deepEqual([firstProperties.items[24].propertyName, remaining.items[0].propertyName], ["Additional property", "Additional property"]);
  assert.deepEqual([remaining.nextId, remaining.selected], [null, null]);
  const invalid = asOwner(stagedPropertyPage(key(), held));
  assert.deepEqual([invalid.invalidCursor, invalid.items, invalid.selected, invalid.nextId], [true, [], null, null]);
  assert.equal(asOwner(stagedPropertyPage("null", key())).selected, null);
  assert.equal(run(auth(owner) + `select public.${stagedPropertyPage("null", held, key())} is null;`), "t");
  assert.equal(run(auth(owner) + `select public.${stagedPropertyPage("null", held, job, key())} is null;`), "t");
  assert.throws(() => asOwner(stagedPropertyPage(), "aal1"), /MFA_REQUIRED/);
  assert.throws(() => run(auth(stranger) + `select public.${stagedPropertyPage()};`), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => run(auth(owner) + `set crecy.active_organization_id=${key()}; select public.${stagedPropertyPage()};`), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => run(`set role anon; select public.${stagedPropertyPage()};`), /permission denied/);
  const detail = (property = held, after = "null", limit = 25, importJob = job) =>
    `get_assisted_possession_property_detail(${org},${importJob},${property},${after},${limit})`;
  const firstPage = asOwner(detail(held, "null", 1));
  assert.equal(quote(firstPage.organizationId), org);
  assert.equal(quote(firstPage.importJobId), job);
  assert.equal(quote(firstPage.propertyId), held);
  assert.deepEqual(firstPage.items, [{ tenancyId: firstPage.nextId, unitCode: "1A", status: "scheduled", startsOn: start,
    stage: null, cleanAgreement: false, handover: "unplanned" }]);
  const secondPage = asOwner(detail(held, quote(firstPage.nextId), 1));
  assert.equal(secondPage.items.length, 1);
  assert.equal(secondPage.items[0].unitCode, "2A");
  assert.equal(secondPage.nextId, null);
  const otherProperty = asOwner(detail(ordinary));
  assert.equal(otherProperty.items.length, 1);
  assert.throws(() => asOwner(detail(held, quote(otherProperty.items[0].tenancyId))), /ASSISTED_POSSESSION_CURSOR_UNAVAILABLE/);
  assert.equal(run(auth(owner) + `select public.${detail(key())} is null;`), "t");
  assert.equal(run(auth(owner) + `select public.${detail(held, "null", 1, key())} is null;`), "t");
  assert.throws(() => run(auth(owner) + `set crecy.active_organization_id=${key()}; select public.${detail()};`), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => asOwner(detail(), "aal1"), /MFA_REQUIRED/);
  assert.throws(() => run(auth(stranger) + `select public.${detail()};`), /ORGANIZATION_SCOPE_DENIED/);
  assert.deepEqual(openingEntries.map(({ sourceId, tenancyId, account, debit, credit }) => ({ sourceId, tenancyId, account, debit, credit })), [
    { sourceId: firstPage.nextId, tenancyId: firstPage.nextId, account: "1100", debit: 90000, credit: 0 },
    { sourceId: firstPage.nextId, tenancyId: firstPage.nextId, account: "3900", debit: 0, credit: 90000 },
  ]);
  assert.equal(openingEntries[0].journalId, openingEntries[1].journalId);
  const callStage = (property, saved, version, state, operation = key(), confirmed = true) =>
    `record_assisted_possession_stage(${org},${job},${property},${saved.id},${saved.hash},${version},${quote(state)},${confirmed},${operation})`;
  const first = review();
  assert.equal(stages.length, 3 + additional.length);
  assert.equal(stages.find((stage) => stage.propertyName === "Held property").scheduled, 2);
  assert.throws(() => asOwner(callStage(held, first, 0, "held"), "aal1"), /MFA_REQUIRED/);
  assert.throws(() => run(auth(stranger) + `select public.get_assisted_possession_stages(${org},${job});`), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => asOwner(callStage(held, first, 0, "held", key(), false)), /ASSISTED_POSSESSION_CONFIRMATION_REQUIRED/);
  const editingUnit = watch(connect(db));
  try {
    editingUnit.send(`begin; set local statement_timeout='8s'; select id from public.units where property_id=${held} order by id limit 1 for update;
      \\echo UNIT_EDIT_PENDING`);
    await editingUnit.until("UNIT_EDIT_PENDING");
    assert.throws(() => asOwner(callStage(held, first, 0, "held")), /could not obtain lock on row/);
    editingUnit.send("rollback;\n\\echo UNIT_EDIT_RELEASED");
    await editingUnit.until("UNIT_EDIT_RELEASED");
  } finally {
    editingUnit.stop();
  }
  const operation = key();
  const hold = callStage(held, first, 0, "held", operation);
  const firstHold = asOwner(hold);
  assert.ok(asOwner(detail()).items.every((item) => item.stage === "held" && item.status === "scheduled" && !item.cleanAgreement));
  const plannedHandover = run(auth(owner) + `begin;
    select public.record_tenancy_move_in(${org},${quote(firstPage.nextId)},0,${key()},'plan',${quote(start)},null,null,false);
    select public.${detail(held, "null", 1)}->'items'->0->>'handover'; rollback;`);
  assert.equal(plannedHandover.split("\n").at(-1), "planned");
  assert.equal(asOwner(detail()).items[0].handover, "unplanned");
  assert.deepEqual(asOwner(hold), firstHold);
  const heldExact = asOwner(stagedPropertyPage("null", held)).selected;
  assert.deepEqual(heldExact, readStages().find(({ propertyId }) => quote(propertyId) === held));
  assert.equal(heldExact.state, "held");
  assert.throws(() => asOwner(callStage(ordinary, first, 0, "held", operation)), /IDEMPOTENCY_CONFLICT/);
  assert.throws(() => asOwner(callStage(held, first, 0, "held")), /ASSISTED_POSSESSION_VERSION_CONFLICT/);
  assert.throws(() => asOwner(callStage(held, first, 1, "released")), /ASSISTED_POSSESSION_CLEAN_AGREEMENTS_REQUIRED/);
  const another = createReady([{ ...sample, Property: "Another fixture", Address: "599 Fixture Avenue", Opening: "0" }]);
  assert.throws(() => asOwner(`record_assisted_import_validation(${org},${caseId},1,${another.job},${another.hash},${key()})`), /ASSISTED_VALIDATION_HAS_HELD_POSSESSION/);

  const tenancies = JSON.parse(run(`select jsonb_agg(jsonb_build_object('id',id,'property',property_id,'unit',unit_id) order by id)
    from public.tenancies where organization_id=${org};`));
  const heldTenancies = tenancies.filter((tenancy) => quote(tenancy.property) === held);
  const ordinaryTenancy = tenancies.find((tenancy) => quote(tenancy.property) === ordinary);
  const siblingTenancy = tenancies.find((tenancy) => quote(tenancy.property) === sibling);
  const holdSibling = callStage(sibling, review(), 0, "held");
  const siblingHold = asOwner(holdSibling);
  assert.equal(siblingHold.state, "held");
  function attach(tenancy) {
    const doc = key(), ver = key();
    run(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title)
      values(${doc},${org},${quote(tenancy.property)},${quote(tenancy.unit)},'signed_lease','Synthetic signed agreement');
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,upload_status)
      values(${ver},${org},${doc},1,'private-documents',${ver},'application/pdf',128,repeat('b',64),'fixture.pdf','clean');`);
    const attached = asOwner(`attach_imported_tenancy_agreement(${org},${quote(tenancy.id)},${ver},true)`);
    assert.equal(attached.tenancyId, tenancy.id);
    return ver;
  }
  const versions = heldTenancies.map(attach);
  attach(ordinaryTenancy);
  attach(siblingTenancy);
  assert.ok(asOwner(detail()).items.every((item) => item.stage === "held" && item.cleanAgreement));
  assert.equal(readReview().latestReview.current, false);
  assert.throws(() => asOwner(callStage(held, first, 1, "released")), /ASSISTED_POSSESSION_REVIEW_CHANGED/);
  assert.throws(() => run(`update public.tenancies set status='active' where id=${quote(heldTenancies[0].id)};`), /ASSISTED_POSSESSION_HELD/);
  assert.equal(asService(worker).started, 1);
  assert.equal(run(`select status from public.tenancies where id=${quote(ordinaryTenancy.id)};`), "active");
  assert.equal(run(`select count(*) from public.tenancies where property_id=${held} and status='scheduled';`), "2");
  assert.equal(run(`select count(*) from public.journal_transactions where organization_id=${org} and transaction_type='opening_balance';`), "1");
  assert.equal(run(`select count(*) from public.charges where organization_id=${org};`), "0");

  const second = review();
  assert.throws(() => asOwner(callStage(ordinary, second, 0, "held")), /ASSISTED_POSSESSION_NOT_ALL_SCHEDULED/);
  const release = callStage(held, second, 1, "released");
  assert.equal(asOwner(release).state, "released");
  assert.ok(asOwner(detail()).items.every((item) => item.stage === "released" && item.status === "scheduled"));
  const stale = watch(connect(db));
  try {
    stale.send(`begin isolation level repeatable read; set local statement_timeout='8s';
      select count(*) from public.tenancies where assisted_possession_stage='released';
      \\echo SNAPSHOT_PINNED`);
    await stale.until("SNAPSHOT_PINNED");
    assert.equal(asOwner(callStage(held, second, 2, "held")).version, 3);
    stale.send(`do $$begin
      perform public.${worker};
      raise exception 'STALE_WORKER_STARTED';
      exception when serialization_failure then raise notice 'STALE_WORKER_DENIED';
    end$$;
    \\echo STALE_REPLIED`);
    await stale.until("STALE_REPLIED");
    assert.match(stale.errors, /STALE_WORKER_DENIED/);
  } finally {
    stale.stop();
  }
  assert.equal(asService(worker).started, 0);

  const releaseForCycle = callStage(held, second, 3, "released");
  const releasing = watch(connect(db));
  try {
    releasing.send(`begin; set local statement_timeout='8s'; ${auth(owner)}
      select public.${releaseForCycle};
      \\echo RELEASE_READY`);
    await releasing.until("RELEASE_READY");
    assert.equal(asService(worker).started, 0);
    releasing.send("commit;\n\\echo RELEASE_COMMITTED");
    await releasing.until("RELEASE_COMMITTED");
  } finally {
    releasing.stop();
  }
  run(`update public.organizations set status='closing' where id=${org};`);
  assert.equal(asService(worker).started, 0);
  run(`update public.organizations set status='active' where id=${org};`);
  const changingSource = watch(connect(db));
  try {
    changingSource.send(`begin; set local statement_timeout='8s';
      update public.document_versions set upload_status='quarantined' where id=${versions[0]};
      \\echo QUARANTINE_PENDING`);
    await changingSource.until("QUARANTINE_PENDING");
    assert.equal(asService(worker).started, 1);
    changingSource.send("commit;\n\\echo QUARANTINE_COMMITTED");
    await changingSource.until("QUARANTINE_COMMITTED");
  } finally {
    changingSource.stop();
  }
  assert.equal(asService(worker).started, 0);
  run(`update public.document_versions set upload_status='clean' where id=${versions[0]};`);
  assert.equal(asService(worker).started, 1);
  assert.equal(asService(worker).started, 0);
  assert.equal(run(`select count(*) from public.tenancies where organization_id=${org} and status='active';`), "3");
  assert.ok(asOwner(detail()).items.every((item) => item.status === "active"));
  const released = asOwner(releaseForCycle);
  assert.equal(released.state, "released");
  assert.equal(released.version, 4);
  assert.deepEqual(asOwner(detail(sibling)).items, [{ tenancyId: siblingTenancy.id, unitCode: "1A", status: "scheduled",
    startsOn: start, stage: "held", cleanAgreement: true, handover: "unplanned" }]);

  // Use the normal property-local batch selector, so a held schedule would be visible if it leaked.
  const quoteDate = quote(start);
  const due = () => asService(`list_due_charge_schedule_batches((${quoteDate}::date + time '12:00') at time zone ${quote(propertyZone)},100)`);
  const selected = due();
  assert.deepEqual(selected.blockedSchedules, []);
  assert.equal(selected.batches.length, 1);
  const [batch] = selected.batches;
  assert.equal(batch.timeZone, sample.TZ);
  assert.equal(batch.localDate, start);
  const eligibleSchedules = run(`select id from public.charge_schedules where organization_id=${org}
    and tenancy_id in (${[...heldTenancies, ordinaryTenancy].map((tenancy) => quote(tenancy.id)).join(",")}) order by id;`);
  assert.deepEqual(batch.scheduleIds, eligibleSchedules.split("\n"));
  const postRent = `generate_recurring_charges(${quote(batch.localDate)},array[${batch.scheduleIds.map(quote).join(",")}]::uuid[],${quote(batch.workerRunId)})`;
  const rent = asService(postRent);
  assert.equal(rent.generatedCount, 3);
  assert.deepEqual(asService(postRent), { ...rent, replayed: true });
  assert.deepEqual(due().batches, []);
  const rentMinor = Number(sample.Rent);
  const cycleTenancy = heldTenancies.find(({ id }) => id === firstPage.nextId);
  const charges = JSON.parse(run(`select jsonb_agg(jsonb_build_object('id',c.id,'tenancyId',c.tenancy_id,'amountMinor',c.amount_minor,'status',c.status)
    order by c.id) from public.charges c where c.organization_id=${org} and c.charge_type='rent' and c.due_date=${quoteDate};`));
  assert.deepEqual(charges.map(({ id }) => id), [...rent.chargeIds].sort());
  assert.deepEqual(charges.map(({ tenancyId }) => tenancyId).sort(), [...heldTenancies, ordinaryTenancy].map(({ id }) => id).sort());
  assert.ok(charges.every(({ amountMinor, status }) => amountMinor === rentMinor && status === "open"));
  const charge = charges.find(({ tenancyId }) => tenancyId === cycleTenancy.id);

  // The fixture advances only the worker clock. Record an external prepayment received on the real clock.
  const receiptTime = run("select statement_timestamp()::text;");
  const receiptDate = run(`select (${quote(receiptTime)}::timestamptz at time zone ${quote(propertyZone)})::date;`);
  assert.ok(receiptDate <= start);
  const paymentEvidence = key();
  run(`insert into public.documents(id,organization_id,property_id,unit_id,tenancy_id,document_type,title)
    values(${paymentEvidence},${org},${held},${quote(cycleTenancy.unit)},${quote(cycleTenancy.id)},'payment_evidence','Synthetic check');
    insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,upload_status)
    values(${org},${paymentEvidence},1,'private-documents',${paymentEvidence},'application/pdf',128,repeat('c',64),'check.pdf','clean');`);
  const payment = `record_manual_payment(${org},${quote(cycleTenancy.id)},'check',${rentMinor},'USD',${quote(receiptTime)},
    'Recorded synthetic external check',${paymentEvidence},${json([{ chargeId: charge.id, amountMinor: rentMinor }])},'T24-cycle-check',${key()})`;
  const paid = asOwner(payment);
  assert.deepEqual(asOwner(payment), paid);
  assert.equal(paid.reconciliationStatus, "unreconciled");
  const readManualCheck = () => JSON.parse(run(`select jsonb_build_object('paymentId',p.id,'receiptDocumentId',p.receipt_document_id,
    'source',p.payment_source,'status',p.status,'reconciliation',p.reconciliation_status,'chargeStatus',c.status,'allocated',pa.amount_minor)
    from public.payments p join public.payment_allocations pa on pa.organization_id=p.organization_id and pa.payment_id=p.id
    join public.charges c on c.organization_id=pa.organization_id and c.id=pa.charge_id
    where p.organization_id=${org} and c.id=${quote(charge.id)} and pa.reversed_at is null;`));
  const settled = readManualCheck();
  assert.deepEqual(settled, { paymentId: paid.paymentId, receiptDocumentId: paid.receiptDocumentId, source: "check",
    status: "succeeded", reconciliation: "unreconciled", chargeStatus: "paid", allocated: rentMinor });

  const readCycleEffects = () => JSON.parse(run(`select jsonb_build_object(
    'paymentAttempts',(select count(*) from public.payment_attempts where organization_id=${org}),
    'providerConnections',(select count(*) from public.provider_connections where organization_id=${org}),
    'providerEvents',(select count(*) from private.provider_webhook_events),
    'providerSettlements',(select count(*) from public.settlement_batches where organization_id=${org}),
    'notificationJobs',(select count(*) from private.notification_jobs where organization_id=${org}),
    'notificationDeliveries',(select count(*) from private.notification_deliveries),
    'listings',(select count(*) from public.rental_listings where organization_id=${org}));`));
  const beforeSyntheticProvider = readCycleEffects();
  assert.deepEqual(beforeSyntheticProvider, { paymentAttempts: 0, providerConnections: 0, providerEvents: 0,
    providerSettlements: 0, notificationJobs: 0, notificationDeliveries: 0, listings: 0 });

  const secondTenancy = heldTenancies.find(({ id }) => id !== cycleTenancy.id);
  const secondCharge = charges.find(({ tenancyId }) => tenancyId === secondTenancy.id);
  assert.equal(secondTenancy.property, cycleTenancy.property);
  const payer = JSON.parse(run(`select jsonb_build_object('personId',hm.person_id,'memberSince',hm.starts_on)
    from public.tenancies t
    join public.household_members hm on hm.organization_id=t.organization_id and hm.household_id=t.household_id
    where t.organization_id=${org} and t.id=${quote(secondTenancy.id)} and t.assisted_possession_stage='released'
      and t.status='active' and hm.is_primary_contact and hm.is_financially_responsible;`));
  assert.match(payer.personId, /^[a-f0-9-]{36}$/);
  assert.equal(payer.memberSince, start);
  const payerCalendar = `set time zone ${quote(payerZone)};`;
  const payerToday = run(payerCalendar + "select current_date::text;");
  assert.ok(payerToday >= payer.memberSince);
  assert.throws(() => run(payerCalendar + auth(stranger, "aal1") + `select public.prepare_resident_payment_session(
    ${quote(secondTenancy.id)},${rentMinor},'USD',${json([{ chargeId: secondCharge.id, amountMinor: rentMinor }])},'card',
    'https://crecyliving.com/payments/new?payment=returned','assisted-first-cycle-outside');`), /TENANCY_SCOPE_DENIED/);
  assert.deepEqual(readCycleEffects(), beforeSyntheticProvider);
  const feeMinor = 1250;
  const synthetic = recordSyntheticRentSettlement({
    execute: run,
    asUser: (userId, statement) => run(payerCalendar + auth(quote(userId)) + statement),
    asService: (statement) => run(payerCalendar + "set role service_role; " + statement),
    admin: owner.slice(1, -1), organizationId: org.slice(1, -1), operatingEntityId: entity.slice(1, -1),
    charge: { id: secondCharge.id, tenancy_id: secondTenancy.id, person_id: payer.personId, amount: rentMinor },
    localDay: start, namespace: "AssistedFirstCycle", residentEmail: "assisted-first-cycle@example.invalid",
    feeMinor, checkoutOperationKey: "assisted-first-cycle-checkout",
  });
  assert.deepEqual(readManualCheck(), settled);
  const reconciliation = JSON.parse(run(`select jsonb_build_object(
    'propertyId',t.property_id,'tenancyId',p.tenancy_id,'chargeId',c.id,'chargeStatus',c.status,
    'paymentId',p.id,'paymentSource',p.payment_source,'paymentStatus',p.status,'paymentReconciliation',p.reconciliation_status,
    'paymentJournalId',p.journal_transaction_id,'receiptDocumentId',p.receipt_document_id,'allocated',pa.amount_minor,
    'attemptId',a.id,'settlementId',s.id,'settlementReconciliation',s.reconciliation_status,
    'settlementJournalId',s.journal_transaction_id,'grossMinor',i.gross_minor,'feeMinor',i.fee_minor,'netMinor',i.net_minor,
    'settlementItems',(select count(*) from public.settlement_items x where x.organization_id=s.organization_id and x.settlement_batch_id=s.id))
    from public.payments p
    join public.tenancies t on t.organization_id=p.organization_id and t.id=p.tenancy_id
    join public.payment_attempts a on a.organization_id=p.organization_id and a.payment_id=p.id
    join public.payment_allocations pa on pa.organization_id=p.organization_id and pa.payment_id=p.id and pa.reversed_at is null
    join public.charges c on c.organization_id=pa.organization_id and c.id=pa.charge_id and c.tenancy_id=p.tenancy_id
    join public.settlement_items i on i.organization_id=p.organization_id and i.payment_id=p.id
    join public.settlement_batches s on s.organization_id=i.organization_id and s.id=i.settlement_batch_id
    where p.organization_id=${org} and p.id=${quote(synthetic.paymentId)};`));
  assert.deepEqual(reconciliation, { propertyId: secondTenancy.property, tenancyId: secondTenancy.id, chargeId: secondCharge.id,
    chargeStatus: "paid", paymentId: synthetic.paymentId, paymentSource: "provider", paymentStatus: "succeeded",
    paymentReconciliation: "reconciled", paymentJournalId: synthetic.paymentJournalId, receiptDocumentId: synthetic.receiptDocumentId,
    allocated: rentMinor, attemptId: synthetic.attemptId, settlementId: synthetic.settlementId, settlementReconciliation: "reconciled",
    settlementJournalId: synthetic.settlementJournalId, grossMinor: rentMinor, feeMinor, netMinor: rentMinor - feeMinor,
    settlementItems: 1 });

  const { ownerEntityId } = asOwner(`create_owner_entity(${org},'Synthetic tranche owner','person',null,null,${key()})`);
  asOwner(`create_ownership_interest(${org},${held},${quote(ownerEntityId)},1,${quote(receiptDate)},null,${key()})`);
  const statementScope = `${org},${book},${quote(ownerEntityId)},${held},${quote(receiptDate)},${quoteDate}`;
  const statementDraft = asOwner(`get_owner_statement_draft(${statementScope})`);
  assert.equal(statementDraft.incomeMinor, heldTenancies.length * rentMinor);
  assert.equal(statementDraft.netOwnerPositionMinor, statementDraft.incomeMinor);
  const finalizeStatement = `finalize_owner_statement(${statementScope},${quote(statementDraft.sha256Hex)},${key()})`;
  const statement = asOwner(finalizeStatement);
  assert.deepEqual(asOwner(finalizeStatement), statement);
  const statementDetail = `get_owner_statement_detail(${quote(statement.statementSnapshotId)})`;
  const storedStatement = asOwner(statementDetail);
  assert.equal(storedStatement.sha256Hex, statementDraft.sha256Hex);
  assert.equal(storedStatement.snapshot.propertyId, cycleTenancy.property);
  assert.equal(storedStatement.snapshot.ownerEntityId, ownerEntityId);
  assert.equal(storedStatement.snapshot.incomeMinor, statementDraft.incomeMinor);
  assert.equal(storedStatement.versionNumber, 1);
  assert.throws(() => run(auth(stranger) + `select public.${statementDetail};`), /OWNER_STATEMENT_NOT_FOUND/);
  assert.equal(run(`select count(*) from reporting.owner_statement_snapshots where organization_id=${org};`), "1");
  assert.equal(run(`select count(*) from public.payments where organization_id=${org};`), "2");
  assert.equal(run(`select count(*) from (select journal_transaction_id from public.journal_entries where organization_id=${org}
    group by journal_transaction_id having sum(debit_minor)<>sum(credit_minor)) imbalanced;`), "0");
  assert.deepEqual(asOwner(holdSibling), siblingHold);
  assert.deepEqual(asOwner(releaseForCycle), released);
  const siblingEffects = JSON.parse(run(`select jsonb_build_object(
    'charges',(select count(*) from public.charges where organization_id=${org} and tenancy_id=${quote(siblingTenancy.id)}),
    'payments',(select count(*) from public.payments where organization_id=${org} and tenancy_id=${quote(siblingTenancy.id)}),
    'attempts',(select count(*) from public.payment_attempts a join public.payments p on p.organization_id=a.organization_id and p.id=a.payment_id
      where p.organization_id=${org} and p.tenancy_id=${quote(siblingTenancy.id)}));`));
  assert.deepEqual(siblingEffects, { charges: 0, payments: 0, attempts: 0 });
  assert.deepEqual(readOpeningEntries(), openingEntries);
  assert.equal(run(`select count(*) from private.assisted_possession_actions where organization_id=${org};`), "5");
  assert.equal(run(`select count(*) from audit.audit_events where organization_id=${org} and action_code='tenancy.started';`), "3");
  const savedReceipt = (property = held, importJob = job) => `get_assisted_possession_receipt(${org},${importJob},${property})`;
  const exactReceipt = {
    organizationId: org.slice(1, -1), importJobId: job.slice(1, -1), propertyId: held.slice(1, -1),
    ...released, reviewId: second.id.slice(1, -1), proofHash: second.hash.slice(1, -1), tenancies: heldTenancies.length,
  };
  assert.deepEqual(asOwner(savedReceipt()), exactReceipt);
  assert.equal(run(auth(owner) + `select public.${savedReceipt(ordinary)} is null;`), "t");
  assert.equal(run(auth(owner) + `select public.${savedReceipt(held, another.job)} is null;`), "t");
  assert.throws(() => asOwner(savedReceipt(), "aal1"), /MFA_REQUIRED/);
  assert.throws(() => run(auth(stranger) + `select public.${savedReceipt()};`), /ORGANIZATION_SCOPE_DENIED/);
  assert.equal(run(`select count(*) from private.assisted_possession_actions where organization_id=${org};`), "5");
  const localEffects = readCycleEffects();
  assert.deepEqual(localEffects, { paymentAttempts: 1, providerConnections: 1, providerEvents: 2,
    providerSettlements: 1, notificationJobs: 0, notificationDeliveries: 0, listings: 0 });
  console.log(JSON.stringify({ postgres, migrations, actualCombinedCommit: true, exactOwnerProof: true,
    scopedRecoveryPages: true, propertyPageSizes: [firstProperties.items.length, remaining.items.length],
    exactOffPageProperty: true, stalePropertyCursorRejected: true, unchangedOpeningEntries: true, staleWorkerDenied: true,
    uncommittedReleaseHidden: true, propertyIsolation: true, closureDenied: true, sourceQuarantineRace: true,
    occupiedUnitLockRetried: true, exactReplay: true, retainedPossessionReceipt: true, heldSiblingCharges: siblingEffects.charges,
    firstCycle: { releasedTenancies: heldTenancies.length, generatedCharges: rent.generatedCount, recordedCheckMinor: rentMinor,
      reconciliationStatus: paid.reconciliationStatus, statementIncomeMinor: statement.incomeMinor, statementVersion: statement.versionNumber,
      statementId: statement.statementSnapshotId, statementSha256: storedStatement.sha256Hex, syntheticReconciliation: reconciliation,
      residentCalendar: { propertyZone, payerZone, ...calendar, memberSince: payer.memberSince, payerToday },
      heldSiblingEffects: siblingEffects, localEffects, providerCalls: 0 } }));
});
