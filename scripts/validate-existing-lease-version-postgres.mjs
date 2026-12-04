import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const json = (value) => quote(JSON.stringify(value)) + "::jsonb";
const owner = randomUUID();
const resident = randomUUID();
const stranger = randomUUID();
const residentEmail = "external-renter@fixtures.example.invalid";

function watch(process) {
  let output = "";
  let errors = "";
  let ended = false;
  process.stdout.on("data", (chunk) => { output += chunk; });
  process.stderr.on("data", (chunk) => { errors += chunk; });
  process.on("exit", () => { ended = true; });
  return {
    send(command) { process.stdin.write(command + "\n"); },
    async until(marker) {
      for (let attempt = 0; attempt < 150; attempt += 1) {
        if (output.includes(marker)) return output.split(marker)[0];
        if (ended) break;
        await sleep(20);
      }
      throw new Error(`Disposable transaction did not reach ${marker}. ${errors.slice(-400)}`);
    },
    get errors() { return errors; },
    stop() { if (!ended) { process.stdin.write("rollback;\n\\q\n"); process.stdin.end(); } },
  };
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  const database = "crecy_direct_lease_version";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const run = (command) => psql(database, command, { script: true });
  const auth = (actor) => `set role authenticated; set request.jwt.claim.sub=${quote(actor)}; set request.jwt.claim.aal='aal2';`;
  const asUser = (actor, command) => run(auth(actor) + command);
  const asOwner = (command) => asUser(owner, command);

  run(`insert into auth.users(id,email,email_confirmed_at) values
    (${quote(owner)},'lease-owner@fixtures.example.invalid',now()),(${quote(resident)},${quote(residentEmail)},now()),
    (${quote(stranger)},'wrong-account@fixtures.example.invalid',now());`);
  const organization = JSON.parse(run(`set role service_role; select public.create_organization_as_actor(
    ${quote(owner)},'External signed fixture','external-signed-fixture','property_manager','US','en-US','America/New_York',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${quote(randomUUID())});`));
  const org = quote(organization.organizationId);
  const book = JSON.parse(asOwner(`select public.create_operating_entity_and_book(
    ${org},'External signed LLC','External signed','US','company','USD','Lease book',${quote(randomUUID())});`));
  const property = JSON.parse(asOwner(`select public.create_property(
    ${org},${quote(book.operatingEntityId)},${quote(book.accountingBookId)},'US_NATIONAL','Signed lease property','multifamily',
    '101 Fixture Road',null,'Richmond','VA','23220','US','America/New_York',${quote(randomUUID())});`));
  const prop = quote(property.propertyId);
  const unit = (name) => JSON.parse(asOwner(`select public.create_unit(
    ${org},${prop},null,${quote(name)},'Fixture unit',1,1,700,${quote(randomUUID())});`)).unitId;
  const target = unit("A");
  const otherUnit = unit("B");
  const uploadFirst = unit("C");
  const activateFirst = unit("D");
  const staleSnapshot = unit("E");
  const staffUnit = unit("F");
  const household = { displayName: "External signed fixture household", members: [
    { firstName: "External", lastName: "Renter", email: residentEmail, primaryContact: true, financiallyResponsible: true },
  ] };
  const [start, end] = run(`select (now() at time zone 'America/New_York')::date-7,
    (now() at time zone 'America/New_York')::date+90;`).split("|");

  function addVersion(doc, id, number, status) {
    return `insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,upload_status)
      values(${quote(id)},${org},${quote(doc)},${number},'private-documents',${quote(id + "/fixture.pdf")},
        'application/pdf',124,${quote(createHash("sha256").update(id).digest("hex"))},'fixture.pdf',${quote(status)});`;
  }
  function document(unitId) {
    const [doc, version] = [randomUUID(), randomUUID()];
    run(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
      values(${quote(doc)},${org},${prop},${quote(unitId)},'signed_lease','Synthetic external lease',${quote(owner)});
      ${addVersion(doc, version, 1, "clean")}`);
    return { doc, version };
  }
  function command(unitId, doc, version, key) {
    const lease = { source: "operator_supplied", startDate: start, endDate: end, rentAmountMinor: 125000,
      currencyCode: "USD", rentFrequency: "monthly", signedDocumentId: doc, signedDocumentVersionId: version };
    return `select public.activate_existing_lease(
      ${org},${prop},${quote(unitId)},${json(household)},${json(lease)},0,${quote(start)},${quote(key)});`;
  }
  const pinnedVersion = (leaseId) => run(`select signed_document_version_id from public.leases where id=${quote(leaseId)};`);
  const tenancyCount = (unitId) => run(`select count(*) from public.tenancies where unit_id=${quote(unitId)};`);

  const evidence = document(target);
  const foreign = document(otherUnit);
  const current = randomUUID();
  run(addVersion(evidence.doc, current, 2, "quarantined"));
  const operation = randomUUID();
  const activate = (doc = evidence.doc, version = current) => command(target, doc, version, operation);
  assert.throws(() => asOwner(activate(evidence.doc, evidence.version)), /SIGNED_DOCUMENT_VERSION_CHANGED/);
  assert.throws(() => asOwner(activate()), /SIGNED_DOCUMENT_NOT_READY/);
  assert.throws(() => asOwner(activate(evidence.doc, foreign.version)), /SIGNED_DOCUMENT_NOT_READY/);
  assert.throws(() => asOwner(activate(foreign.doc, foreign.version)), /SIGNED_DOCUMENT_NOT_READY/);
  assert.throws(() => asUser(stranger, activate()), /PROPERTY_SCOPE_DENIED/);
  assert.equal(tenancyCount(target), "0");
  run(`update public.document_versions set upload_status='rejected' where id=${quote(current)};`);
  assert.throws(() => asOwner(activate()), /SIGNED_DOCUMENT_NOT_READY/);
  // Synthetic worker result. No scan or provider is exercised in this fixture.
  run(`update public.document_versions set upload_status='clean' where id=${quote(current)};`);
  const receipt = JSON.parse(asOwner(activate()));
  assert.equal(receipt.signedDocumentVersionId, current);
  assert.equal(receipt.possessionStatus, "active");
  assert.equal(pinnedVersion(receipt.leaseId), current);
  assert.equal(run(`select tenancy_id from public.documents where id=${quote(evidence.doc)};`), receipt.tenancyId);
  assert.equal(run(`select after_data->>'signedDocumentVersionId' from audit.audit_events
    where resource_id=${quote(receipt.leaseId)} and action_code='lease.recorded';`), current);
  assert.deepEqual(JSON.parse(asOwner(activate())), receipt);
  assert.throws(() => asOwner(activate(evidence.doc, evidence.version)), /IDEMPOTENCY_CONFLICT/);
  assert.throws(() => run(`update public.leases set signed_document_version_id=${quote(evidence.version)} where id=${quote(receipt.leaseId)};`),
    /SIGNED_LEASE_VERSION_IMMUTABLE/);

  function signedDeliveries(actor) {
    return asUser(actor, `select coalesce(string_agg(document_version_id::text,','),'') from public.document_deliveries
      where recipient_user_id=${quote(resident)} and organization_id=${org};`);
  }
  assert.equal(signedDeliveries(resident), "");
  const person = run(`select person_id from public.household_members where household_id=${quote(receipt.householdId)};`);
  const inviteHash = createHash("sha256").update(randomUUID()).digest("hex");
  const invite = JSON.parse(asOwner(`select public.invite_relationship_user(
    ${org},${quote(resident)},'resident_person',${quote(person)},${quote(residentEmail)},'en-US','crecy_living',
    ${quote(inviteHash)},${quote(inviteHash.slice(0,10))},${quote(randomUUID())});`));
  assert.equal(invite.status, "invited");
  assert.equal(signedDeliveries(resident), "");
  const accept = `select public.accept_relationship_invitation(${quote(inviteHash)});`;
  assert.throws(() => asUser(stranger, accept), /INVITATION_RECIPIENT_MISMATCH/);
  assert.equal(JSON.parse(asUser(resident, accept)).status, "active");
  assert.equal(signedDeliveries(resident), current);
  assert.equal(signedDeliveries(stranger), "");
  assert.equal(JSON.parse(asUser(resident, accept)).status, "active");
  assert.equal(signedDeliveries(resident), current);

  const assertWaiting = async (waiting, holding) => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (run(`select ${holding}=any(pg_blocking_pids(${waiting}));`) === "t") return;
      await sleep(20);
    }
    throw new Error("Expected the conflicting transaction to wait on the shared write fence.");
  };
  async function begin(session, actor, repeatableRead = false) {
    session.send(`\\set ON_ERROR_STOP off\nbegin${repeatableRead ? " isolation level repeatable read" : ""};
      set local statement_timeout='8s'; ${actor ? auth(actor) : ""} select 'PID='||pg_backend_pid();\n\\echo SESSION_READY`);
    const output = await session.until("SESSION_READY");
    return Number(output.match(/PID=(\d+)/)[1]);
  }
  async function race(unitId, writeUploadFirst, repeatableRead = false) {
    const chosen = document(unitId);
    const newVersion = randomUUID();
    const retry = command(unitId, chosen.doc, chosen.version, randomUUID());
    const upload = watch(connect(database));
    const activation = watch(connect(database));
    try {
      const uploadPid = await begin(upload);
      const activationPid = await begin(activation, owner, repeatableRead);
      const first = writeUploadFirst ? upload : activation;
      const second = writeUploadFirst ? activation : upload;
      const uploadCommand = addVersion(chosen.doc, newVersion, 2, "quarantined");
      first.send(`${writeUploadFirst ? uploadCommand : retry}\n\\echo FIRST_READY`);
      const firstOutput = await first.until("FIRST_READY");
      assert.equal(first.errors, "");
      second.send(`${writeUploadFirst ? retry : uploadCommand}\n\\echo SECOND_READY`);
      await assertWaiting(writeUploadFirst ? activationPid : uploadPid, writeUploadFirst ? uploadPid : activationPid);
      first.send("commit;\n\\echo FIRST_COMMITTED");
      await first.until("FIRST_COMMITTED");
      await second.until("SECOND_READY");

      if (writeUploadFirst) {
        assert.match(activation.errors, repeatableRead ? /could not serialize access/ : /SIGNED_DOCUMENT_VERSION_CHANGED/);
        assert.equal(tenancyCount(unitId), "0");
      } else {
        assert.equal(upload.errors, "");
        upload.send("commit;\n\\echo UPLOAD_COMMITTED");
        await upload.until("UPLOAD_COMMITTED");
        const recorded = JSON.parse(firstOutput.split("\n").find((line) => line.startsWith("{")));
        assert.equal(pinnedVersion(recorded.leaseId), chosen.version);
        assert.deepEqual(JSON.parse(asOwner(retry)), recorded);
        assert.equal(tenancyCount(unitId), "1");
      }
    } finally {
      upload.stop();
      activation.stop();
    }
  }
  await race(uploadFirst, true);
  await race(activateFirst, false);
  await race(staleSnapshot, true, true);

  const staffEvidence = document(staffUnit);
  const membership = run(`insert into public.organization_memberships(organization_id,user_id,role_code,status)
    values(${org},${quote(stranger)},'leasing_agent','active') returning id;`);
  run(`insert into public.membership_property_scopes(organization_id,membership_id,property_id)
    values(${org},${quote(membership)},${prop});`);
  const staffVersion = run(`select version from public.organization_memberships where id=${quote(membership)};`);
  const revoke = watch(connect(database));
  const staffActivation = watch(connect(database));
  try {
    const revokePid = await begin(revoke, owner);
    revoke.send(`select public.revoke_staff_membership(${quote(membership)},${staffVersion},
      'Fixture staff appointment ended',${quote(randomUUID())});\n\\echo REVOKED_PENDING_COMMIT`);
    await revoke.until("REVOKED_PENDING_COMMIT");
    assert.equal(revoke.errors, "");
    const staffPid = await begin(staffActivation, stranger);
    staffActivation.send(`${command(staffUnit, staffEvidence.doc, staffEvidence.version, randomUUID())}\n\\echo STAFF_ACTIVATION_DONE`);
    await assertWaiting(staffPid, revokePid);
    revoke.send("commit;\n\\echo REVOKE_COMMITTED");
    await revoke.until("REVOKE_COMMITTED");
    await staffActivation.until("STAFF_ACTIVATION_DONE");
    assert.match(staffActivation.errors, /PROPERTY_SCOPE_DENIED/);
    assert.equal(tenancyCount(staffUnit), "0");
  } finally {
    revoke.stop();
    staffActivation.stop();
  }

  const versionless = command(otherUnit, foreign.doc, undefined, randomUUID());
  const olderReceipt = JSON.parse(asOwner(versionless));
  assert.ok(!Object.hasOwn(olderReceipt, "signedDocumentVersionId"));
  assert.equal(pinnedVersion(olderReceipt.leaseId), "");
  assert.deepEqual(JSON.parse(asOwner(versionless)), olderReceipt);
  console.log(JSON.stringify({ postgres, migrations, exactVersionPin: true, foreignVersionDenied: true,
    staleUploadRace: true, activationBeforeUploadRace: true, repeatableReadStaleSnapshotDenied: true,
    immutableReplay: true, concurrentStaffRevocationDenied: true, exactInvitedResidentDelivery: true,
    compatibleVersionlessReceipt: true }));
});
