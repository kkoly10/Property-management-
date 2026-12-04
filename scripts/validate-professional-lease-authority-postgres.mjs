import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const quote = (value) => value == null ? "null" : "'" + String(value).replaceAll("'", "''") + "'";
const key = () => quote(randomUUID());
const json = (value) => quote(JSON.stringify(value)) + "::jsonb";
const auth = (actor) => `set role authenticated; set request.jwt.claim.sub=${actor}; set request.jwt.claim.aal='aal2';`;
const binding = "operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef";

function watch(child) {
  let output = "";
  let errors = "";
  let ended = false;
  child.stdout.on("data", (data) => { output += data; });
  child.stderr.on("data", (data) => { errors += data; });
  child.on("exit", () => { ended = true; });
  const send = (sql) => child.stdin.write(sql + "\n");
  const until = async (marker) => {
    for (let attempt = 0; attempt < 180; attempt++) {
      if (output.includes(marker)) return output.split(marker)[0];
      if (ended) break;
      await sleep(20);
    }
    throw new Error(`Disposable authority session did not reach ${marker}. ${errors.slice(-400)}`);
  };
  return {
    send, until,
    get errors() { return errors; },
    async begin(actor, isolation = "read committed") {
      send(`\\set ON_ERROR_STOP off\nbegin isolation level ${isolation};
        set local statement_timeout='8s'; ${auth(actor)} select 'PID='||pg_backend_pid();\n\\echo TX_READY`);
      return Number((await until("TX_READY")).match(/PID=(\d+)/)[1]);
    },
    async commit() {
      send("commit;\n\\echo TX_COMMITTED");
      await until("TX_COMMITTED");
    },
    stop() { if (!ended) child.stdin.end("rollback;\n\\q\n"); },
  };
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  const database = "crecy_professional_lease_authority";
  psql("postgres", `create database ${database};`);
  const migrations = replayCurrentSchema(psql, database);
  const run = (command) => psql(database, command, { script: true });
  assert.equal(run("select to_regprocedure('private.lock_professional_lease_authority(uuid,uuid)') is not null;"), "t",
    "The fixture qualifies the staff-authority fence after its expand migration.");
  const [owner, renter] = [key(),key()];
  run(`insert into auth.users(id,email,email_confirmed_at) values
    (${owner},'professional-owner@example.invalid',now()),(${renter},'named-renter@example.invalid',now());`);
  const rpc = (actor, call) => JSON.parse(run(`${auth(actor)} select public.${call};`));
  const [start, end] = run(`select (now() at time zone 'America/New_York')::date+8,
    (now() at time zone 'America/New_York')::date+95;`).split("|");

  function workspace(name) {
    const result = JSON.parse(run(`set role service_role;
      select public.create_organization_as_actor(${owner},${quote("Authority fixture " + name)},${quote("auth-fixture-" + name)},
        'property_manager','US','en-US','America/New_York',${quote(binding)},${key()});`));
    const org = quote(result.organizationId);
    const book = rpc(owner, `create_operating_entity_and_book(${org},'Fixture LLC','Fixture','US','company','USD','Fixture book',${key()})`);
    const property = quote(rpc(owner, `create_property(${org},${quote(book.operatingEntityId)},${quote(book.accountingBookId)},
      'US_NATIONAL','Authority fixture','multifamily','77 Test Lane',null,'Richmond','VA','23220','US','America/New_York',${key()})`).propertyId);
    const unit = quote(rpc(owner, `create_unit(${org},${property},null,'A','Apartment',1,1,700,${key()})`).unitId);
    const [document, version, listing, application] = [key(),key(),key(),key()];
    const publicReference = quote("APP-" + randomUUID().replaceAll("-", "").slice(0,12).toUpperCase());
    run(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
      values (${document},${org},${property},${unit},'rental_agreement_source','Synthetic approval PDF',${owner});
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
        size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
      values(${version},${org},${document},1,'private-documents',${version},'application/pdf',128,repeat('c',64),'fixture.pdf',${owner},'clean');
      insert into public.rental_listings(id,organization_id,property_id,unit_id,title,rent_amount_minor,currency_code,available_on,country_code)
      values(${listing},${org},${property},${unit},'Authority fixture',120000,'USD',${quote(start)},'US');
      insert into public.rental_applications(id,public_reference,organization_id,listing_id,property_id,unit_id,first_name,last_name,email,
        desired_move_in_on,listing_title_snapshot,listing_rent_amount_minor,currency_code,listing_available_on,status,verified_at)
      values(${application},${publicReference},${org},${listing},${property},${unit},'Named','Renter','named-renter@example.invalid',
        ${quote(start)},'Authority fixture',120000,'USD',${quote(start)},'submitted',now());`);
    const staff = key();
    run(`insert into auth.users(id,email,email_confirmed_at)
      values(${staff},${quote("staff-" + name + "@example.invalid")},now());`);
    const membership = quote(run(`insert into public.organization_memberships(organization_id,user_id,role_code,status)
      values(${org},${staff},'leasing_agent','active') returning id;`));
    run(`insert into public.membership_property_scopes(organization_id,membership_id,property_id) values(${org},${membership},${property});`);
    const membershipVersion = run(`select version from public.organization_memberships where id=${membership};`);
    const applicationVersion = Number(run(`select version from public.rental_applications where id=${application};`));
    const prepare = `prepare_rental_application_lease(${org},${application},${applicationVersion},${key()})`;
    const revoke = `revoke_staff_membership(${membership},${membershipVersion},'Synthetic property appointment ended',${key()})`;
    const draftCount = () => Number(run(`select count(*) from private.homeowner_lease_setups where source_rental_application_id=${application};`));
    return { org, property, unit, application, version, staff, prepare, revoke, draftCount };
  }

  async function waitForLock(waitingPid, holderPid) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (run(`select ${holderPid}=any(pg_blocking_pids(${waitingPid}));`) === "t") return;
      await sleep(20);
    }
    throw new Error("The professional lease step did not serialize with the current authority change.");
  }

  const revoked = workspace("revoked-first");
  const staleSnapshot = workspace("stronger-snapshot");
  async function revokeFirst(fixture, isolation = "read committed") {
    const revoke = watch(connect(database));
    const preparation = watch(connect(database));
    try {
      const revokePid = await revoke.begin(owner);
      revoke.send(`select public.${fixture.revoke};\n\\echo REVOCATION_READY`);
      await revoke.until("REVOCATION_READY");
      assert.equal(revoke.errors, "");
      const waitingPid = await preparation.begin(fixture.staff, isolation);
      preparation.send(`select public.${fixture.prepare};\n\\echo PREPARATION_FINISHED`);
      await waitForLock(waitingPid,revokePid);
      await revoke.commit();
      await preparation.until("PREPARATION_FINISHED");
      assert.match(preparation.errors, isolation === "read committed"
        ? /ORGANIZATION_SCOPE_DENIED|APPLICATION_LEASE_AUTHORITY_REQUIRED/
        : /could not serialize access/);
      assert.equal(fixture.draftCount(), 0);
    } finally {
      preparation.stop();
      revoke.stop();
    }
  }
  await revokeFirst(revoked);
  await revokeFirst(staleSnapshot,"repeatable read");

  const admitted = workspace("prepared-first");
  const preparation = watch(connect(database));
  const revoke = watch(connect(database));
  let prepared;
  try {
    const preparationPid = await preparation.begin(admitted.staff);
    preparation.send(`select public.${admitted.prepare};\n\\echo PREPARATION_READY`);
    const receipt = await preparation.until("PREPARATION_READY");
    assert.equal(preparation.errors, "");
    prepared = JSON.parse(receipt.split("\n").find((line) => line.startsWith("{")));
    const waitingPid = await revoke.begin(owner);
    revoke.send(`select public.${admitted.revoke};\n\\echo REVOCATION_FINISHED`);
    await waitForLock(waitingPid,preparationPid);
    await preparation.commit();
    await revoke.until("REVOCATION_FINISHED");
    assert.equal(revoke.errors, "");
    await revoke.commit();
  } finally {
    preparation.stop();
    revoke.stop();
  }
  assert.equal(admitted.draftCount(),1);
  const setupId = quote(prepared.setupId);
  const load = () => `get_homeowner_lease_episode(${admitted.org},${admitted.unit},${setupId},null,false)`;
  assert.throws(() => rpc(admitted.staff, load()), /ORGANIZATION_SCOPE_DENIED/);
  const takeover = `take_over_professional_application_preparation(${admitted.org},${admitted.application},
    ${prepared.applicationVersion},${key()})`;
  const transferred = rpc(owner, takeover);
  assert.deepEqual(rpc(owner,takeover),transferred);
  assert.equal(transferred.setupId,prepared.setupId);
  assert.equal(transferred.setupRevision,prepared.setupRevision+1);

  const current = rpc(owner, load());
  const draft = { ...current.draft, endDate:end };
  const save = (expected) => `save_homeowner_lease_episode(${admitted.org},${admitted.unit},${setupId},${expected},${json(draft)},${key()})`;
  assert.throws(() => rpc(admitted.staff, save(current.revision)), /ORGANIZATION_SCOPE_DENIED/);
  const reviewed = rpc(owner, save(current.revision));
  assert.equal(reviewed.revision,current.revision+1);
  const sources = rpc(owner, `get_rental_application_agreement_sources(${admitted.org},${admitted.application})`);
  assert.deepEqual(sources.documents.map((doc) => quote(doc.id)), [admitted.version]);
  const agreement = key();
  const issue = (version) => `send_rental_application_agreement(${admitted.org},${admitted.application},${setupId},
    ${transferred.applicationVersion},${reviewed.revision},${agreement},${version},14,true,true)`;
  assert.throws(() => rpc(admitted.staff,issue(admitted.version)), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => rpc(owner,issue(revoked.version)), /AGREEMENT_SOURCE_UNAVAILABLE/);
  assert.equal(run(`select count(*) from private.rental_agreements where id=${agreement};`), "0");
  assert.equal(rpc(owner,issue(admitted.version)).status,"open");
  assert.equal(rpc(owner,issue(admitted.version)).replayed,true);
  assert.equal(run(`select source_version_id from private.rental_agreements where id=${agreement};`), admitted.version.slice(1,-1));
  assert.equal(run(`select count(*) from private.outbox_events where aggregate_id=${agreement} and event_type='rental_agreement.issued';`),"1");
  console.log(JSON.stringify({ postgres, migrations, revocationFirstDenied: true, staleRepeatableReadDenied: true,
    authorizedPreparationBeforeRevocation: true, revokedPreparationReadAndWriteDenied: true,
    exactOwnerTransferAndIssueReplay: true, crossWorkspaceCleanPdfDenied: true }));
});
