import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const json = (value) => quote(JSON.stringify(value)) + "::jsonb";
const database = "crecy_handback_fixture";
const disclosure = "esign_consent@1.0.0#260463bcf84a7827";
const binding = "operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef";
const postalAddress = {
  kind: "new", accountingBookId: null, legalName: "Fixture Landlord", entityType: "individual", name: "Handback Fixture Rental",
  addressLine1: "14 Fixture Street", addressLine2: "", locality: "Richmond", subdivisionCode: "VA",
  postalCode: "23220", countryCode: "US", timeZone: "America/New_York",
};
const rentalSpace = {
  name: "Suite", type: "basement", bedrooms: 1, bathrooms: 1, entrance: "private",
  kitchen: "private", bathroom: "private", laundry: "shared", utilitiesNotes: "", parkingNotes: "",
};

function handbackSession(child, owner) {
  let output = "", errors = "", ended = false;
  child.stdout.on("data", (chunk) => { output += chunk.toString(); });
  child.stderr.on("data", (chunk) => { errors += chunk.toString(); });
  child.on("close", () => { ended = true; });
  child.on("error", (error) => { errors += error.message; ended = true; });
  child.stdin.on("error", (error) => { errors += error.message; });
  const send = (command) => child.stdin.write(`${command}\n`);
  send(`\\set ON_ERROR_STOP off\nbegin; set local statement_timeout='10s'; set local role authenticated;
    set local request.jwt.claim.sub=${quote(owner)}; set local request.jwt.claim.aal='aal2';
    select 'backend:'||pg_backend_pid();\n\\echo READY`);
  return {
    send,
    async until(marker, stream = "stdout") {
      for (let attempt = 0; attempt < 200 && !ended; attempt += 1) {
        const result = stream === "stderr" ? errors : output;
        if (result.includes(marker)) return result.split(marker)[0].trim();
        await pause(20);
      }
      throw new Error(`Handback session did not reach ${marker}. ${errors.slice(-500)}`);
    },
    get errors() { return errors; },
    close() { if (!ended) child.stdin.end("rollback;\n\\q\n"); },
  };
}

async function contendHandback({ connect, sql, owner, record, contender, replay }) {
  const winner = handbackSession(connect(database), owner);
  const waiting = handbackSession(connect(database), owner);
  const receipt = (output) => {
    const line = output.split("\n").find((value) => value.startsWith("receipt:"));
    assert.ok(line, "PostgreSQL handback receipt was missing.");
    return line.slice("receipt:".length);
  };
  try {
    const [firstPid, waitingPid] = await Promise.all([winner.until("READY"), waiting.until("READY")]).then(
      (outputs) => outputs.map((output) => Number(output.match(/backend:(\d+)/)[1])),
    );
    winner.send(`select 'receipt:'||public.${record}::text;\n\\echo CALL_FINISHED :SQLSTATE`);
    const returned = receipt(await winner.until("CALL_FINISHED 00000"));
    assert.equal(winner.errors, "");
    waiting.send(`select 'receipt:'||public.${contender}::text;\n\\echo CALL_FINISHED :SQLSTATE`);
    let waited = false;
    for (let attempt = 0; attempt < 100 && !waited; attempt += 1) {
      waited = sql(`select ${firstPid}=any(pg_blocking_pids(${waitingPid}));`) === "t";
      if (!waited) await pause(20);
    }
    assert.ok(waited, "The second handback must block on the first PostgreSQL transaction.");
    winner.send("commit;\n\\echo COMMITTED");
    await winner.until("COMMITTED");
    assert.equal(winner.errors, "");
    if (replay) {
      const response = await waiting.until("CALL_FINISHED 00000");
      assert.equal(waiting.errors, "");
      assert.equal(receipt(response), returned);
      waiting.send("commit;\n\\echo COMMITTED");
      await waiting.until("COMMITTED");
      assert.equal(waiting.errors, "");
    } else {
      const response = await waiting.until("CALL_FINISHED 23505");
      await waiting.until("CLOSEOUT_VERSION_CONFLICT", "stderr");
      assert.doesNotMatch(response, /receipt:/);
      assert.match(waiting.errors, /ERROR:\s+CLOSEOUT_VERSION_CONFLICT\b/);
    }
    return JSON.parse(returned);
  } finally {
    waiting.close();
    winner.close();
  }
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const sql = (statement) => psql(database, statement, { script: true });
  const actor = (userId, statement, level = "aal1") => sql(
    `set role authenticated; set request.jwt.claim.sub=${quote(userId)}; set request.jwt.claim.aal=${quote(level)}; ${statement}`,
  );
  const service = (statement) => sql(`set role service_role; ${statement}`);
  const rpc = (run, call) => JSON.parse(run(`select public.${call};`) || "null");
  const owner = randomUUID();
  const householdActors = Array.from({ length: 3 }, (_, index) => ({
    id: randomUUID(), email: `tenant-${index + 1}@handback.example.invalid`, firstName: ["Ana", "Alma", "Rosa"][index],
  }));
  const users = [{ id: owner, email: "owner@handback.example.invalid" }, ...householdActors];
  sql(`insert into auth.users(id,email,email_confirmed_at) values ${users.map(({ id, email }) => `(${quote(id)},${quote(email)},now())`).join(",")};`);
  const operator = (statement) => actor(owner, statement, "aal2");
  const { organizationId } = rpc(service, `create_organization_as_actor(
    ${quote(owner)},'Handback Fixture','handback-fixture','self_managing','US','en-US','America/New_York',${quote(binding)},${quote(randomUUID())})`);
  const org = quote(organizationId);
  const { propertyId, unitId } = rpc(operator, `create_homeowner_rental(${org},${json({ property: postalAddress, space: rentalSpace })},${quote(randomUUID())})`);
  const property = quote(propertyId);
  const unit = quote(unitId);
  const { today, dates } = JSON.parse(sql(`select jsonb_build_object(
    'today', local_day, 'dates', jsonb_build_array(
      jsonb_build_object('start',local_day-62,'return',local_day-31),
      jsonb_build_object('start',local_day-28,'return',local_day-13),
      jsonb_build_object('start',local_day-10,'return',null)
    )
  ) from (select (now() at time zone 'America/New_York')::date local_day) fixture;`));

  // Only identities and clean file metadata are seeded. No storage upload or scan is certified here.
  function document(type, title, mime = "application/pdf", tenancyId = null, scope = { organizationId, propertyId, unitId }) {
    const documentId = randomUUID();
    const versionId = randomUUID();
    const digest = createHash("sha256").update(title).digest("hex");
    const filename = `${versionId}.${mime === "image/jpeg" ? "jpg" : "pdf"}`;
    sql(`insert into public.documents(id,organization_id,property_id,unit_id,tenancy_id,document_type,title,created_by)
        values (${quote(documentId)},${quote(scope.organizationId)},${quote(scope.propertyId)},${quote(scope.unitId)},
          ${tenancyId ? quote(tenancyId) : "null"},${quote(type)},${quote(title)},${quote(owner)});
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
        values (${quote(versionId)},${quote(scope.organizationId)},${quote(documentId)},1,'private-documents',
          ${quote(`organizations/${scope.organizationId}/unit/${scope.unitId}/${versionId}/${filename}`)},
          ${quote(mime)},128,${quote(digest)},${quote(filename)},${quote(owner)},'clean');`);
    return { documentId, versionId, digest };
  }

  const photo = document("rental_listing_photo", "Synthetic fixture photograph", "image/jpeg");
  const listingDraft = rpc(operator, `save_rental_listing(${org},${unit},0,${json({
    title: "Handback fixture suite", summary: "A synthetic suite listing for testing occupancy and return of possession.",
    rentAmountMinor: 120000, availableOn: today, visibility: "unlisted", photos: [{ documentVersionId: photo.versionId, altText: "Fixture photograph" }],
  })},${quote(randomUUID())})`);
  const listingId = quote(listingDraft.listingId);
  const publish = (version) => rpc(operator, `set_rental_listing_status(${org},${listingId},${version},'published',${quote(randomUUID())})`);
  const published = publish(listingDraft.version);
  const viewPublic = () => rpc(service, `get_public_rental_listing(${quote(published.publicId)})`);
  const listingRecord = () => JSON.parse(sql(`select jsonb_build_object('version',version,'status',status) from public.rental_listings where id=${listingId};`));
  assert.equal(viewPublic().publicId, published.publicId);

  function executeAgreement(resident, episodeNumber) {
    const agreementId = randomUUID();
    const source = document("rental_agreement_source", `Signed evidence for fixture episode ${episodeNumber}`);
    const issue = () => rpc(operator, `issue_rental_agreement(${org},${quote(agreementId)},${unit},${quote(source.versionId)},array[${quote(resident.email)}]::text[],14,true)`);
    const sign = (actorId, name) => rpc(service, `sign_rental_agreement(
      ${quote(actorId)},${quote(agreementId)},${quote(source.versionId)},${quote(source.digest)},${quote(name)},${quote(disclosure)},true,true)`);
    assert.equal(issue().status, "open");
    assert.equal(sign(owner, "Fixture Landlord").status, "open");
    assert.equal(sign(resident.id, `${resident.firstName} Fixture`).status, "executed");
    const file = () => rpc(operator, `file_executed_rental_agreement(${org},${quote(agreementId)})`);
    const filed = file();
    assert.equal(filed.documentId, source.documentId);
    assert.equal(filed.tenancyId, null);
    assert.deepEqual(file(), filed);
    return { agreementId, ...source };
  }

  function activate(resident, source, start, rentMinor, operationId) {
    const member = { firstName: resident.firstName, lastName: "Fixture", email: resident.email,
      primaryContact: true, financiallyResponsible: true };
    const household = json({ displayName: `${resident.firstName} household`, members: [member] });
    const lease = json({ source: "operator_supplied", startDate: start, endDate: "", rentAmountMinor: rentMinor,
      currencyCode: "USD", rentFrequency: "monthly", signedDocumentId: source.documentId });
    return rpc(operator, `activate_existing_lease(${org},${property},${unit},${household},${lease},0,${quote(start)},${quote(operationId)})`);
  }

  const assembled = [];
  for (const [index, resident] of householdActors.entries()) {
    const datesForEpisode = dates[index];
    const rentMinor = 120000 + index * 1000;
    const paidMinor = 5000 + index * 1000;
    const source = executeAgreement(resident, index + 1);
    if (index) {
      const returnedOn = dates[index - 1].return;
      assert.throws(() => activate(resident, source, returnedOn, rentMinor, randomUUID()), /TENANCY_HANDBACK_OVERLAP/);
    }
    const activationKey = randomUUID();
    const episode = activate(resident, source, datesForEpisode.start, rentMinor, activationKey);
    const tenancy = quote(episode.tenancyId);
    assert.equal(episode.possessionStatus, "active");
    assert.equal(activate(resident, source, datesForEpisode.start, rentMinor, activationKey).tenancyId, episode.tenancyId);
    const filing = rpc(operator, `get_rental_agreement_filing(${org},${quote(source.agreementId)})`);
    assert.equal(filing.tenancyId, episode.tenancyId);
    const statusDuringOccupancy = listingRecord();
    assert.equal(statusDuringOccupancy.status, "paused");
    assert.equal(viewPublic(), null);
    assert.throws(() => publish(statusDuringOccupancy.version), /LISTING_AVAILABILITY_CONFLICT/);

    const handoverKey = randomUUID();
    const handover = () => rpc(operator, `record_tenancy_move_in(${org},${tenancy},0,${quote(handoverKey)},'handover',
      ${quote(datesForEpisode.start)},2,${quote("Operator-recorded condition for fixture episode " + (index + 1))},true)`);
    const recordedHandover = handover();
    assert.equal(recordedHandover.state, "handed_over");
    assert.deepEqual(handover(), recordedHandover);
    const person = sql(`select person_id from public.household_members
      where organization_id=${org} and household_id=${quote(episode.householdId)};`);
    const tokenHash = createHash("sha256").update(randomUUID()).digest("hex");
    const invite = rpc(operator, `invite_relationship_user(${org},${quote(resident.id)},'resident_person',${quote(person)},
      ${quote(resident.email)},'en-US','crecy_living',${quote(tokenHash)},${quote(tokenHash.slice(0,10))},${quote(randomUUID())})`);
    assert.ok(invite.invitationId);
    rpc((statement) => actor(resident.id, statement), `accept_relationship_invitation(${quote(tokenHash)})`);

    const rent = rpc(service, `generate_recurring_charges(${quote(datesForEpisode.start)},array[${quote(episode.chargeScheduleId)}]::uuid[],${quote(`handback-rent-${index + 1}`)})`);
    assert.equal(rent.generatedCount, 1);
    const paymentEvidence = document("payment_evidence", `Synthetic remittance evidence for episode ${index + 1}`, "application/pdf", episode.tenancyId);
    assembled.push({ ...episode, resident, source, paidMinor, rentMinor, chargeId: rent.chargeIds[0], paymentEvidence, dates: datesForEpisode });

    if (datesForEpisode.return) {
      const operationId = randomUUID();
      const call = (date, key) => `transition_tenancy_closeout(${org},${tenancy},'record_return',0,${quote(date)},true,${quote(key)})`;
      const recordReturn = () => rpc(operator, call(datesForEpisode.return, operationId));
      const replay = index === 0;
      const competingDate = sql(`select ${quote(datesForEpisode.return)}::date-1;`);
      const journalsBefore = sql(`select count(*) from public.journal_transactions where organization_id=${org};`);
      const returned = await contendHandback({ connect, sql, owner, replay,
        record: call(datesForEpisode.return, operationId),
        contender: replay ? call(datesForEpisode.return, operationId) : call(competingDate, randomUUID()),
      });
      assert.equal(returned.state, "returned");
      assert.equal(returned.returnedOn, datesForEpisode.return);
      assert.equal(returned.version, 1);
      assert.deepEqual(recordReturn(), returned);
      assert.equal(sql(`select count(*) from public.journal_transactions where organization_id=${org};`), journalsBefore);
      const effects = JSON.parse(sql(`select jsonb_build_object(
        'receipts',(select count(*) from private.idempotency_records where organization_id=${org} and resource_id=${tenancy}
          and route='TransitionTenancyCloseout' and state='completed'),
        'audits',(select count(*) from audit.audit_events where organization_id=${org} and resource_id=${tenancy}
          and action_code='tenancy.possession_returned'),
        'events',(select count(*) from private.outbox_events where organization_id=${org} and aggregate_id=${tenancy}
          and event_type='tenancy.possession_returned')
      );`));
      assert.deepEqual(effects, { receipts: 1, audits: 1, events: 1 });
      const closed = rpc(operator, `get_tenancy_closeout(${org},${tenancy})`);
      assert.equal(closed.tenancyStatus, "closed");
      assert.equal(closed.accounting.balanceMinor, String(rentMinor));
      const nextMonth = sql(`select (${quote(datesForEpisode.return)}::date+interval '1 month')::date;`);
      const blockedRent = rpc(service, `generate_recurring_charges(${quote(nextMonth)},array[${quote(episode.chargeScheduleId)}]::uuid[],
        ${quote(`handback-ended-schedule-${index + 1}`)})`);
      assert.equal(blockedRent.generatedCount, 0);
      assert.equal(viewPublic(), null);
      publish(listingRecord().version);
      assert.equal(viewPublic().publicId, published.publicId);
    }
  }

  // Record synthetic receipts after both handbacks and after the third resident arrived.
  const receivedAt = quote(sql("select now();"));
  for (const item of assembled) {
    const allocations = json([{ chargeId: item.chargeId, amountMinor: item.paidMinor }]);
    const operationId = randomUUID();
    const post = () => rpc(operator, `record_manual_payment(${org},${quote(item.tenancyId)},'check',${item.paidMinor},'USD',
      ${receivedAt},'Synthetic payment after vacancy and reuse checks',${quote(item.paymentEvidence.documentId)},
      ${allocations},${quote(`T14-${item.tenancyId}`)},${quote(operationId)})`);
    item.payment = post();
    assert.deepEqual(post(), item.payment);
  }

  for (const entry of assembled) {
    const inspect = (statement) => actor(entry.resident.id, statement);
    const balance = rpc(inspect, "get_resident_balance_summary()").items;
    assert.equal(balance.length, 1);
    assert.equal(balance[0].tenancyId, entry.tenancyId);
    assert.equal(balance[0].balanceMinor, entry.rentMinor - entry.paidMinor);
    assert.equal(balance[0].tenancyStatus, entry.dates.return ? "closed" : "active");
    const history = rpc(inspect, "get_resident_payment_history()").items;
    assert.equal(history.length, 1);
    assert.equal(history[0].paymentId, entry.payment.paymentId);
    const receipt = rpc(inspect, `get_payment_receipt(${quote(entry.payment.receiptDocumentId)})`);
    assert.equal(receipt.amountMinor, entry.paidMinor);
    assert.equal(receipt.householdName, `${entry.resident.firstName} household`);
    const artifacts = rpc(inspect, `get_rental_agreement_artifacts(${quote(entry.source.agreementId)},null)`);
    assert.equal(artifacts.source.versionId, entry.source.versionId);
    const evidenceDigest = createHash("sha256").update(artifacts.evidenceText).digest("hex");
    assert.equal(artifacts.evidenceSha256, evidenceDigest);
    const deliveries = JSON.parse(inspect("select coalesce(jsonb_agg(document_version_id),'[]'::jsonb) from public.document_deliveries;"));
    assert.deepEqual(deliveries, [entry.source.versionId]);
    const checklist = rpc(inspect, "get_resident_move_in_checklist(null)").items;
    assert.deepEqual(checklist.map((record) => record.tenancyId), entry.dates.return ? [] : [entry.tenancyId]);
    for (const other of assembled.filter((item) => item.resident.id !== entry.resident.id)) {
      assert.throws(() => rpc(inspect, `get_payment_receipt(${quote(other.payment.receiptDocumentId)})`), /RECEIPT_NOT_FOUND/);
      assert.throws(() => rpc(inspect, `get_rental_agreement_artifacts(${quote(other.source.agreementId)},null)`), /AGREEMENT_FORBIDDEN/);
    }
  }

  const trace = JSON.parse(sql(`select jsonb_build_object(
    'episodes', (select jsonb_agg(jsonb_build_object('tenancyId',t.id,'state',t.status,'termStart',l.start_date,'termEnd',l.end_date,
      'signedVersion',l.signed_document_version_id,'schedule',s.status,'returnedOn',c.returned_on)
      order by t.possession_start) from public.tenancies t
      join public.leases l on l.id=t.lease_id join public.charge_schedules s on s.tenancy_id=t.id
      left join private.tenancy_closeouts c on c.tenancy_id=t.id where t.unit_id=${unit}),
    'overlaps', (select count(*) from public.tenancies a join public.tenancies b on a.unit_id=b.unit_id and a.id<b.id
      left join private.tenancy_closeouts ac on ac.tenancy_id=a.id
      left join private.tenancy_closeouts bc on bc.tenancy_id=b.id
      where a.unit_id=${unit}
        and daterange(a.possession_start,ac.returned_on,'[]') && daterange(b.possession_start,bc.returned_on,'[]')),
    'handoverAudits', (select count(*) from audit.audit_events where organization_id=${org} and action_code='tenancy.move_in_handover'),
    'handbackAudits', (select count(*) from audit.audit_events where organization_id=${org} and action_code='tenancy.possession_returned'),
    'handbackEvents', (select count(*) from private.outbox_events where organization_id=${org} and event_type='tenancy.possession_returned'),
    'unbalancedJournals', (select count(*) from (select journal_transaction_id from public.journal_entries
      where organization_id=${org} group by journal_transaction_id having sum(debit_minor)<>sum(credit_minor)) mismatches)
  );`));
  assert.deepEqual(trace.episodes, assembled.map((item) => ({
    tenancyId: item.tenancyId, state: item.dates.return ? "closed" : "active",
    termStart: item.dates.start, termEnd: null, signedVersion: item.source.versionId,
    schedule: item.dates.return ? "ended" : "active", returnedOn: item.dates.return,
  })));
  assert.equal(trace.overlaps, 0);
  assert.equal(trace.handoverAudits, 3);
  assert.equal(trace.handbackAudits, 2);
  assert.equal(trace.handbackEvents, 2);
  assert.equal(trace.unbalancedJournals, 0);
  for (const key of ["tenancyId", "leaseId", "householdId", "receivableAccountId", "chargeScheduleId"]) {
    assert.equal(new Set(assembled.map((item) => item[key])).size, 3);
  }

  // Pin both folds of the next future New York fall-back day without changing the database clock.
  const zone = "America/New_York";
  const tz = quote(zone);
  const boundary = JSON.parse(sql(`set time zone 'UTC';
    with november as (select make_date(extract(year from (now() at time zone ${tz}))::int+1,11,1) as first_day),
    transition as (select first_day+(7-extract(dow from first_day)::int)%7 as day from november),
    instants as (select day,day::timestamp at time zone ${tz} as midnight,
      (day+time '01:30' + interval '4 hours') at time zone 'UTC' as first_fold,
      (day+time '01:30' + interval '5 hours') at time zone 'UTC' as second_fold from transition)
    select jsonb_build_object('day',day,'expiredStart',day-3,'expiredEnd',day-2,
      'beforeMidnight',midnight-interval '1 second','midnight',midnight,
      'beforeLocalDay',((midnight-interval '1 second') at time zone ${tz})::date,'beforeUtcDay',(midnight-interval '1 second')::date,
      'firstFold',first_fold,'secondFold',second_fold,
      'firstLocal',to_char(first_fold at time zone ${tz},'YYYY-MM-DD HH24:MI:SS'),
      'secondLocal',to_char(second_fold at time zone ${tz},'YYYY-MM-DD HH24:MI:SS'),
      'afterEnd',(day+1)::timestamp at time zone ${tz}) from instants;`));
  assert.ok(boundary.expiredStart > today, "Both date probes must still be valid reservations at write time.");
  assert.ok(boundary.beforeLocalDay < boundary.day);
  assert.equal(boundary.beforeUtcDay, boundary.day);
  assert.equal(boundary.firstLocal, boundary.day + " 01:30:00");
  assert.equal(boundary.secondLocal, boundary.firstLocal);
  assert.equal(Date.parse(boundary.secondFold) - Date.parse(boundary.firstFold), 3_600_000);

  const { organizationId: schedulerOrgId } = rpc(service, `create_organization_as_actor(
    ${quote(owner)},'Scheduler date fixture','scheduler-date-fixture','property_manager','US','en-US','UTC',${quote(binding)},${quote(randomUUID())})`);
  const schedulerOrg = quote(schedulerOrgId);
  const book = rpc(operator, `create_operating_entity_and_book(${schedulerOrg},'Scheduler Date LLC','Scheduler dates','US','company',
    'USD','Scheduler fixture book',${quote(randomUUID())})`);
  const { propertyId: schedulerPropertyId } = rpc(operator, `create_property(${schedulerOrg},${quote(book.operatingEntityId)},
    ${quote(book.accountingBookId)},'US_NATIONAL','Scheduler date fixture property','multifamily','42 Fixture Lane',null,'Richmond','VA',
    '23220','US',${tz},${quote(randomUUID())})`);
  const schedulerProperty = quote(schedulerPropertyId);

  function scheduleForDateCheck(code, start, end) {
    const { unitId: schedulerUnitId } = rpc(operator, `create_unit(${schedulerOrg},${schedulerProperty},null,${quote(code)},
      'Fixture unit',1,1,700,${quote(randomUUID())})`);
    const source = document("signed_lease", `Synthetic scheduler lease ${code}`, "application/pdf", null,
      { organizationId: schedulerOrgId, propertyId: schedulerPropertyId, unitId: schedulerUnitId });
    const household = json({ displayName: `${code} fixture household`, members: [{ firstName: "Date", lastName: "Fixture",
      primaryContact: true, financiallyResponsible: true }] });
    const lease = json({ source: "operator_supplied", startDate: start, endDate: end, rentAmountMinor: 120000, currencyCode: "USD",
      rentFrequency: "monthly", signedDocumentId: source.documentId, signedDocumentVersionId: source.versionId });
    const scheduled = rpc(operator, `activate_existing_lease(${schedulerOrg},${schedulerProperty},${quote(schedulerUnitId)},
      ${household},${lease},0,${quote(start)},${quote(randomUUID())})`);
    assert.equal(scheduled.possessionStatus, "scheduled");
    assert.equal(scheduled.signedDocumentVersionId, source.versionId);
    return scheduled;
  }

  const inclusiveDay = scheduleForDateCheck("DST inclusive", boundary.day, boundary.day);
  const expired = scheduleForDateCheck("Already expired", boundary.expiredStart, boundary.expiredEnd);
  assert.notEqual(inclusiveDay.tenancyId, expired.tenancyId);

  function schedulerState(episode) {
    const id = quote(episode.tenancyId);
    return JSON.parse(sql(`select jsonb_build_object('status',t.status,'start',t.possession_start,'end',t.possession_end,
      'sourceVersionId',l.signed_document_version_id,
      'handoverRows',(select count(*) from private.tenancy_move_in m where m.organization_id=t.organization_id and m.tenancy_id=t.id),
      'startAudits',(select coalesce(jsonb_agg(a.after_data),'[]') from audit.audit_events a where a.organization_id=t.organization_id
        and a.resource_id=t.id and a.action_code='tenancy.started'),
      'startEvents',(select coalesce(jsonb_agg(e.payload),'[]') from private.outbox_events e where e.organization_id=t.organization_id
        and e.aggregate_id=t.id and e.event_type='tenancy.started'))
      from public.tenancies t join public.leases l on l.organization_id=t.organization_id and l.id=t.lease_id
      where t.organization_id=${schedulerOrg} and t.property_id=${schedulerProperty} and t.id=${id};`));
  }

  const expectedScheduled = (episode, start, end) => ({ status: "scheduled", start, end, sourceVersionId: episode.signedDocumentVersionId,
    handoverRows: 0, startAudits: [], startEvents: [] });
  const pending = expectedScheduled(inclusiveDay, boundary.day, boundary.day);
  const pastEnd = expectedScheduled(expired, boundary.expiredStart, boundary.expiredEnd);
  const worker = (at) => rpc((statement) => service(`set time zone 'UTC'; ${statement}`),
    `start_due_homeowner_tenancies(${quote(at)}::timestamptz,100)`).started;
  assert.equal(worker(boundary.beforeMidnight), 0, "The UTC date alone must not admit the property-local reservation.");
  assert.deepEqual(schedulerState(inclusiveDay), pending);
  assert.deepEqual(schedulerState(expired), pastEnd);
  assert.equal(worker(boundary.midnight), 1, "The scheduled one-day lease must start on its inclusive final day.");
  const started = { ...pending, status: "active",
    startAudits: [{ possessionStart: boundary.day, evaluatedAt: boundary.midnight, timeZone: zone }],
    startEvents: [{ tenancyId: inclusiveDay.tenancyId, possessionStart: boundary.day }] };
  assert.deepEqual(schedulerState(inclusiveDay), started);
  assert.deepEqual(schedulerState(expired), pastEnd);
  for (const at of [boundary.firstFold, boundary.secondFold, boundary.afterEnd]) {
    assert.equal(worker(at), 0);
    assert.deepEqual(schedulerState(inclusiveDay), started);
    assert.deepEqual(schedulerState(expired), pastEnd);
  }

  console.log(JSON.stringify({
    postgres, migrations, signedEpisodes: 3, recordedHandovers: trace.handoverAudits,
    recordedHandbacks: trace.handbackAudits, simultaneousPossession: trace.overlaps,
    concurrentHandbackReplay: true, concurrentCompetingDateDenied: true, observedHandbackLockWaits: 2,
    preservedContractTerms: true, listingPauses: 3, listingReopens: 2, formerResidentReceipts: 2,
    crossHouseholdReceiptsAndArtifactsDenied: true, unbalancedJournals: trace.unbalancedJournals,
    fixtureDates: "Retrospective recorded possession and early handback on signed open-ended terms",
    schedulerDateBoundary: { propertyTimeZone: zone, workerSessionTimeZone: "UTC", localDate: boundary.day,
      utcInstants: [boundary.beforeMidnight, boundary.midnight, boundary.firstFold, boundary.secondFold, boundary.afterEnd],
      repeatedLocalTime: boundary.firstLocal, startsPerEvaluation: [0, 1, 0, 0, 0], startAudits: 1, startEvents: 1,
      inclusiveFinalDay: true, expiredReservationStarts: 0, physicalHandoversCreated: 0 },
    excluded: ["real document bytes and scanning", "provider money movement", "public acquisition browser", "scheduler races"],
  }));
});
