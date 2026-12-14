import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";

const version = "20261214111200";
const migration = new URL(`../supabase/migrations/${version}_block_mixed_self_managing_inventory.sql`, import.meta.url);
const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const key = () => quote(randomUUID());
const json = (value) => quote(JSON.stringify(value)) + "::jsonb";
const binding = "operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef";
const blocker = /MIXED_HOME_INVENTORY_UNSUPPORTED/;

function session(child) {
  let output = "", errors = "", ended = false;
  child.stdout.on("data", (data) => { output += data; });
  child.stderr.on("data", (data) => { errors += data; });
  child.on("close", () => { ended = true; });
  child.stdin.on("error", () => {});
  return {
    send(sql) { child.stdin.write(sql + "\n"); },
    async until(marker) {
      for (let count = 0; count < 200 && !ended; count += 1) {
        if (output.includes(marker)) return output.split(marker)[0];
        await pause(20);
      }
      throw new Error(`Inventory session did not reach ${marker}. ${errors.slice(-400)}`);
    },
    get errors() { return errors; },
    close() { if (!ended) child.stdin.end("rollback;\n\\q\n"); },
  };
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  const database = "crecy_home_inventory_fixture";
  psql("postgres", `create database ${database}`);
  replayCurrentSchema(psql, database, { phase: { expandThrough: "20261214110900" } });
  const run = (statement) => psql(database, statement, { script: true });
  const owner = key();
  run(`insert into auth.users(id,email,email_confirmed_at) values (${owner},'fixture-owner@example.invalid',now());`);
  const authenticate = `set role authenticated; set request.jwt.claim.sub=${owner}; set request.jwt.claim.aal='aal2';`;
  const asOwner = (query) => run(`${authenticate} ${query}`);
  const asService = (query) => run(`set role service_role; ${query}`);
  const rpc = (execute, call) => JSON.parse(execute(`select to_jsonb(public.${call});`) || "null");
  const workspace = (label, path = "self_managing") => quote(rpc(asService, `create_organization_as_actor(
    ${owner},${quote(label)},${quote(label)},${quote(path)},'US','en-US','America/New_York',${quote(binding)},${key()})`).organizationId);
  const home = (organization, kind, name, propertyId = null) => rpc(asOwner, `create_homeowner_rental(${organization},${json({
    property: propertyId ? { kind: "existing", propertyId } : {
      kind: "new", accountingBookId: null, legalName: `Inventory fixture landlord for ${name}`, entityType: "individual",
      name, addressLine1: "44 Fixture Street", addressLine2: "", locality: "Richmond",
      subdivisionCode: "VA", postalCode: "23220", countryCode: "US", timeZone: "America/New_York",
    },
    space: { name, type: kind, bedrooms: 1, bathrooms: 1, entrance: "private", kitchen: "private",
      bathroom: "private", laundry: "shared", utilitiesNotes: "", parkingNotes: "" },
  })},${key()})`);
  const addUnit = (organization, propertyId, kind, label) =>
    `create_unit(${organization},${quote(propertyId)},null,${quote(label)},${quote(kind)},1,1,500,${key()})`;
  const [today, due, unaffectedDue] = run(`select day,day+1,day+2
    from (select (now() at time zone 'America/New_York')::date as day) f;`).split("|");

  // Only clean document metadata is seeded in this disposable schema. No scan
  // or provider behavior is part of these assertions.
  function evidence(organization, unit, type = "lease", mime = "application/pdf") {
    const [documentId, versionId] = [randomUUID(), randomUUID()];
    const digest = createHash("sha256").update(documentId).digest("hex");
    const filename = mime === "image/png" ? "fixture.png" : "fixture.pdf";
    run(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
      values (${quote(documentId)},${organization},${quote(unit.propertyId)},${quote(unit.unitId)},${quote(type)},'Fixture document',${owner});
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
      values (${quote(versionId)},${organization},${quote(documentId)},1,'private-documents',
        ${quote(`organizations/${organization.slice(1, -1)}/unit/${unit.unitId}/${versionId}/${filename}`)},
        ${quote(mime)},128,${quote(digest)},${quote(filename)},${owner},'clean');`);
    return { documentId, versionId };
  }

  const activation = (organization, unit, source, start, operation = key()) =>
    `activate_existing_lease(${organization},${quote(unit.propertyId)},${quote(unit.unitId)},${json({
      displayName: "Fixture household", members: [{ firstName: "Named", lastName: "Resident",
        email: "resident@example.invalid", primaryContact: true, financiallyResponsible: true }],
    })},${json({
      source: "operator_supplied", startDate: start, endDate: "", rentAmountMinor: 100000, currencyCode: "USD",
      rentFrequency: "monthly", signedDocumentId: source.documentId, signedDocumentVersionId: source.versionId,
    })},0,${quote(start)},${operation})`;

  const legacyOrg = workspace("legacy-home-inventory");
  const legacyRoom = home(legacyOrg, "room", "Legacy room");
  const legacyWhole = home(legacyOrg, "entire_home", "Legacy whole home", legacyRoom.propertyId);
  const unrelatedRoom = home(legacyOrg, "room", "Separate home");
  const legacySource = evidence(legacyOrg, legacyRoom);
  const legacyActivation = activation(legacyOrg, legacyRoom, legacySource, due);
  const scheduled = rpc(asOwner, legacyActivation);
  const unaffected = rpc(asOwner, activation(legacyOrg, unrelatedRoom, evidence(legacyOrg, unrelatedRoom), unaffectedDue));
  assert.equal(scheduled.possessionStatus, "scheduled");
  assert.equal(unaffected.possessionStatus, "scheduled");

  const returnOrg = workspace("legacy-home-return");
  const returnRoom = home(returnOrg, "room", "Legacy occupied room");
  home(returnOrg, "entire_home", "Legacy occupied home", returnRoom.propertyId);
  const occupied = rpc(asOwner, activation(returnOrg, returnRoom, evidence(returnOrg, returnRoom), today));
  const handover = `record_tenancy_move_in(${returnOrg},${quote(occupied.tenancyId)},0,${key()},'handover',
    ${quote(today)},2,'Synthetic key handover',true)`;
  const recordedHandover = rpc(asOwner, handover);
  assert.equal(recordedHandover.state, "handed_over");

  const laterHandoverOrg = workspace("legacy-home-handover-review");
  const unhandedRoom = home(laterHandoverOrg, "room", "Room awaiting handover");
  home(laterHandoverOrg, "entire_home", "Legacy handover review home", unhandedRoom.propertyId);
  const unhanded = rpc(asOwner, activation(laterHandoverOrg, unhandedRoom, evidence(laterHandoverOrg, unhandedRoom), today));
  assert.equal(unhanded.possessionStatus, "active");
  const freshHandover = `record_tenancy_move_in(${laterHandoverOrg},${quote(unhanded.tenancyId)},0,${key()},'handover',
    ${quote(today)},2,'Synthetic key handover review',true)`;

  const photo = evidence(legacyOrg, legacyWhole, "rental_listing_photo", "image/png");
  const listing = rpc(asOwner, `save_rental_listing(${legacyOrg},${quote(legacyWhole.unitId)},0,${json({
    title: "Legacy whole home listing", summary: "Fixture listing for the declared inventory admission review.",
    rentAmountMinor: 100000, availableOn: due, visibility: "unlisted",
    photos: [{ documentVersionId: photo.versionId, altText: "Fixture photo" }],
  })},${key()})`);
  const listingId = quote(listing.listingId);
  const publish = (revision) => `set_rental_listing_status(${legacyOrg},${listingId},${revision},'published',${key()})`;
  const publication = publish(listing.version);
  const published = rpc(asOwner, publication);
  const publicId = quote(published.publicId);
  const discover = rpc(asOwner, `set_rental_listing_visibility(${legacyOrg},${listingId},${published.version},'discoverable',${key()})`);
  const inquiry = () => `submit_public_rental_inquiry(${publicId},'Named','Prospect',${quote(randomUUID() + "@example.invalid")},
    'May I ask about the rent?',${quote("a".repeat(64))},'en-US',${key()})`;
  rpc(asService, inquiry());
  const inquiryToken = run(`select j.payload->>'verificationToken' from private.notification_jobs j
    join public.rental_inquiries i on j.idempotency_key='rental-inquiry-verification:'||i.id::text where i.listing_id=${listingId};`);
  assert.ok(inquiryToken);

  // Apply the additive gate to the retained records before testing any new
  // denied action. The legacy fixture never contains a dual tenancy claim.
  run(readFileSync(migration, "utf8"));
  const manifest = schemaMigrationPlan({ expandThrough: version });
  const wholeSource = evidence(legacyOrg, legacyWhole);
  assert.equal(rpc(asOwner, `get_rental_inventory_blocker(${legacyOrg},${quote(legacyWhole.unitId)})`), true);
  assert.equal(rpc(asOwner, `get_rental_inventory_blocker(${legacyOrg},${quote(unrelatedRoom.unitId)})`), false);
  assert.equal(rpc(asService, `get_public_rental_listing(${publicId})`), null);
  assert.equal(rpc(asService, "search_public_rental_listings()").items.some((item) => item.publicId === published.publicId), false);
  assert.deepEqual(rpc(asOwner, publication), published);
  assert.throws(() => rpc(asOwner, `rotate_rental_listing_link(${legacyOrg},${listingId},${discover.version},${key()})`), blocker);
  assert.throws(() => rpc(asService, inquiry()), /LISTING_NOT_AVAILABLE/);
  assert.throws(() => rpc(asService, `verify_public_rental_inquiry(${quote(inquiryToken)})`), /LISTING_NOT_AVAILABLE/);
  const paused = rpc(asOwner, `set_rental_listing_status(${legacyOrg},${listingId},${discover.version},'paused',${key()})`);
  assert.equal(paused.status, "paused");
  assert.throws(() => rpc(asOwner, publish(paused.version)), blocker);
  assert.throws(() => asOwner(`begin; select public.${activation(legacyOrg, legacyWhole, wholeSource, due)}; rollback;`), blocker);
  assert.deepEqual(rpc(asOwner, legacyActivation), scheduled);
  assert.throws(() => rpc(asOwner, freshHandover), blocker);
  assert.equal(rpc(asOwner, `get_tenancy_move_in(${laterHandoverOrg},${quote(unhanded.tenancyId)})`).state, "unplanned");
  assert.deepEqual(rpc(asOwner, handover), recordedHandover);
  const returned = `transition_tenancy_closeout(${returnOrg},${quote(occupied.tenancyId)},'record_return',0,${quote(today)},true,${key()})`;
  assert.equal(rpc(asOwner, returned).state, "returned");

  const started = rpc(asService, `start_due_homeowner_tenancies((${quote(unaffectedDue)}::date::timestamp at time zone 'America/New_York'),1)`);
  assert.equal(started.started, 1);
  assert.equal(run(`select status from public.tenancies where id=${quote(unaffected.tenancyId)};`), "active");
  assert.deepEqual(rpc(asOwner, `get_tenancy_move_in(${legacyOrg},${quote(scheduled.tenancyId)})`).inventoryBlocked, true);
  assert.equal(run(`select t.status,l.signed_document_version_id,s.next_run_on,
    (select count(*) from public.charges c where c.tenancy_id=t.id),
    (select count(*) from audit.audit_events a where a.resource_id=t.id and a.action_code='tenancy.started'),
    (select count(*) from private.outbox_events e where e.aggregate_id=t.id and e.event_type='tenancy.started')
    from public.tenancies t join public.leases l on l.id=t.lease_id
    join public.charge_schedules s on s.tenancy_id=t.id where t.id=${quote(scheduled.tenancyId)};`),
  `scheduled|${legacySource.versionId}|${due}|0|0|0`);

  const supported = workspace("supported-home-inventory");
  const firstRoom = home(supported, "room", "First room");
  const secondRoom = home(supported, "room", "Second room", firstRoom.propertyId);
  home(supported, "basement", "Separate basement", firstRoom.propertyId);
  assert.throws(() => home(supported, "entire_home", "Conflicting whole home", firstRoom.propertyId), blocker);
  for (const room of [firstRoom, secondRoom]) {
    assert.equal(rpc(asOwner, activation(supported, room, evidence(supported, room), due)).possessionStatus, "scheduled");
  }
  const opposite = workspace("opposite-home-inventory");
  const whole = home(opposite, "entire_home", "Whole home");
  assert.throws(() => home(opposite, "room", "Conflicting room", whole.propertyId), blocker);
  home(opposite, "room", "Another exact property");

  const professional = workspace("professional-home-inventory", "property_manager");
  const book = rpc(asOwner, `create_operating_entity_and_book(${professional},'Fixture LLC','Fixture LLC','US','company','USD','Fixture book',${key()})`);
  const property = rpc(asOwner, `create_property(${professional},${quote(book.operatingEntityId)},${quote(book.accountingBookId)},
    'US_NATIONAL','Professional controls','multifamily','42 Fixture Street',null,'Richmond','VA','23220','US','America/New_York',${key()})`);
  const professionalRoom = rpc(asOwner, addUnit(professional, property.propertyId, "room", "Professional room"));
  rpc(asOwner, addUnit(professional, property.propertyId, "entire_home", "Independent professional unit"));
  assert.equal(rpc(asOwner, `get_rental_inventory_blocker(${professional},${quote(professionalRoom.unitId)})`), false);

  async function contend(first, second, isolation, failure) {
    const organization = workspace(`inventory-race-${randomUUID().slice(0, 8)}`);
    const independent = home(organization, "basement", "Shared fixture property");
    const winner = session(connect(database));
    const contender = session(connect(database));
    const start = (current, level) => current.send(`\\set ON_ERROR_STOP off
      begin isolation level ${level}; set local statement_timeout='8s';
      select 'PID='||pg_backend_pid();\n\\echo READY`);
    // Match the guarded table write used by imports without the ordinary
    // single-unit command's subscription lock masking the property fence.
    const insert = (kind, label) => `insert into public.units(organization_id,property_id,unit_code,unit_type)
      values(${organization},${quote(independent.propertyId)},${quote(label)},${quote(kind)});`;
    try {
      start(winner, "read committed");
      start(contender, isolation);
      const [winnerPid, contenderPid] = await Promise.all([winner.until("READY"), contender.until("READY")])
        .then((outputs) => outputs.map((output) => Number(output.match(/PID=(\d+)/)[1])));
      winner.send(`${insert(first, "Winner")}\n\\echo PENDING :SQLSTATE`);
      await winner.until("PENDING 00000");
      contender.send(`${insert(second, "Contender")}\n\\echo REFUSED :SQLSTATE`);
      let blocked = false;
      for (let attempt = 0; attempt < 120 && !blocked; attempt += 1) {
        blocked = run(`select ${winnerPid}=any(pg_blocking_pids(${contenderPid}));`) === "t";
        if (!blocked) await pause(20);
      }
      assert.ok(blocked, "Competing inventory declarations must serialize.");
      winner.send("commit;\n\\echo COMMITTED");
      await winner.until("COMMITTED");
      await contender.until(`REFUSED ${failure}`);
      assert.match(contender.errors, failure === "40001" ? /could not serialize/ : blocker);
      assert.equal(run(`select count(*) from public.units where property_id=${quote(independent.propertyId)}
        and unit_type in ('room','entire_home');`), "1");
    } finally {
      contender.close();
      winner.close();
    }
  }

  await contend("room", "entire_home", "read committed", "23514");
  await contend("entire_home", "room", "repeatable read", "40001");
  console.log(JSON.stringify({ postgres, counts: manifest.counts, sha256: manifest.sha256, mixedOrdersRefused: true,
    separatePropertiesAndProfessionalUnaffected: true, localWorkerSkippedLegacy: true, legacyHandoverAndReturnPreserved: true,
    publicLookupDiscoveryAdmissionAndVerificationDenied: true, concurrentTopologySerialized: true }));
});
