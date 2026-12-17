import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_document_delivery_history";

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, command, actor, org, property, admin, predecessor, successor, nextStaff, resident, owners, separateProperty } =
    prepareMaintenancePostgresFixture(psql, database, null, { successorRole: "maintenance_coordinator" });
  const foreign = prepareMaintenancePostgresFixture(psql, database);
  const key = () => quote(randomUUID());
  const residentPerson = sql(`select relationship_id from public.user_relationships where organization_id=${org}
    and user_id=${quote(resident.id)} and relationship_type='resident_person';`);

  function createDocument(organizationId, propertyId, creator, title) {
    const document = randomUUID();
    const versions = [randomUUID(), randomUUID()];
    sql(`insert into public.documents(id,organization_id,property_id,document_type,title,created_by)
      values (${quote(document)},${organizationId},${propertyId},'policy',${quote(title)},${quote(creator.id)});
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
        size_bytes,sha256_hex,original_filename,uploaded_by,upload_status) values ${versions.map((id, index) =>
          `(${quote(id)},${organizationId},${quote(document)},${index + 1},'private-documents',${quote(`fixture/${id}.pdf`)},
            'application/pdf',100,repeat('a',64),'synthetic.pdf',${quote(creator.id)},'clean')`).join(",")};`);
    return { document, versions };
  }

  const { document, versions } = createDocument(org, property, admin, "Synthetic repair access instructions");
  const otherScope = createDocument(org, quote(separateProperty), admin, "Outside the operator property");
  const otherWorkspace = createDocument(foreign.org, foreign.property, foreign.admin, "Separate workspace policy");
  sql(`insert into public.organization_memberships(organization_id,user_id,role_code,status)
    values(${foreign.org},${quote(admin.id)},'org_admin','active')`);
  const send = (version, channel, owner = false) => command(predecessor, `deliver_document_with_purpose(${org},${quote(version)},
    ${owner ? "'owner_entity'" : "'resident_person'"},${quote(owner ? owners[0].ownerEntityId : residentPerson)},
    ${quote(channel)},${channel === "secure_link" ? 24 : "null"},${key()},false)`).documentDeliveryId;
  const history = (who = predecessor, { selected = org, doc = document, after = "null", exact = "null", size = 25 } = {}) =>
    command(who, `get_operator_document_delivery_history(${selected},${quote(doc)},${after},${exact},${size})`, "aal1");
  const read = (id, who = predecessor) => history(who, { exact: quote(id) }).items[0];
  const worker = (call) => JSON.parse(sql(`set role service_role; select to_jsonb(public.${call});`) || "null");

  const oldPortal = send(versions[0], "portal");
  const acceptedEmail = send(versions[1], "email");
  const retryEmail = send(versions[1], "email", true);
  const bouncedEmail = send(versions[1], "email");
  const secureLink = send(versions[1], "secure_link");
  assert.equal(read(oldPortal).documentStatus, "delivered");
  assert.ok(read(oldPortal).documentDeliveredAt);
  assert.equal(read(oldPortal).emailStatus, null);
  assert.equal(read(oldPortal).versionNumber, 1);
  assert.equal(read(acceptedEmail).emailStatus, "queued");
  assert.equal(read(acceptedEmail).documentStatus, "queued");
  assert.equal(read(secureLink).channel, "secure_link");
  assert.equal(read(retryEmail).recipientKind, "owner");

  const firstRun = randomUUID();
  const claimed = worker(`claim_notification_jobs_v2('email',50,${quote(firstRun)})`);
  const claimedJob = (deliveryId) => {
    const match = claimed.jobs.find((job) => job.payload.documentDeliveryId === deliveryId);
    assert.ok(match, "Expected original synthetic email to be admitted by the queue.");
    return quote(match.notificationJobId);
  };
  const acceptedJob = claimedJob(acceptedEmail);
  const retryJob = claimedJob(retryEmail);
  const bouncedJob = claimedJob(bouncedEmail);
  const secureJob = claimedJob(secureLink);
  assert.equal(read(acceptedEmail).emailStatus, "processing");
  const syntheticFailure = "fixture mail failure with confidential response";
  assert.equal(worker(`fail_notification_attempt(${retryJob},${quote(firstRun)},${quote(syntheticFailure)},true)`).status, "queued");
  assert.equal(read(retryEmail).emailStatus, "retrying");
  assert.equal(worker(`fail_notification_attempt(${secureJob},${quote(firstRun)},${quote(syntheticFailure)},false)`).status, "dead_letter");
  assert.equal(read(secureLink).emailStatus, "failed");
  assert.equal(sql(`select (payload ? 'secureLinkToken')::text from private.notification_jobs where id=${secureJob};`), "false");

  const acceptedProviderId = randomUUID();
  const bouncedProviderId = randomUUID();
  assert.equal(worker(`complete_notification_attempt(${acceptedJob},${quote(firstRun)},'relay',${quote(acceptedProviderId)})`).status, "sent");
  assert.equal(worker(`complete_notification_attempt(${bouncedJob},${quote(firstRun)},'relay',${quote(bouncedProviderId)})`).status, "sent");
  assert.equal(read(acceptedEmail).documentStatus, "sent");
  assert.equal(read(acceptedEmail).emailStatus, "accepted");
  const providerEvent = (providerId, state, minutes) => worker(`record_resend_notification_event(${key()},${quote(providerId)},
    ${quote(state)},now()+make_interval(mins=>${minutes}))`);
  assert.equal(providerEvent(acceptedProviderId, "delayed", -3), true);
  assert.equal(read(acceptedEmail).emailStatus, "delayed");
  assert.equal(providerEvent(acceptedProviderId, "delivered", -2), true);
  assert.equal(providerEvent(acceptedProviderId, "delayed", -1), true);
  assert.equal(read(acceptedEmail).emailStatus, "delivered");
  assert.ok(read(acceptedEmail).emailStatusAt);
  assert.equal(providerEvent(bouncedProviderId, "bounced", -1), true);
  assert.equal(read(bouncedEmail).emailStatus, "bounced");
  assert.equal(read(bouncedEmail).documentStatus, "sent");

  for (let count = 0; count < 27; count += 1) send(versions[count % 2], "portal");
  const fixtureVersion = `organization_id=${org} and document_version_id in (${versions.map(quote).join(",")})`;
  sql(`update public.document_deliveries set created_at='2026-01-01T12:00:00Z' where ${fixtureVersion}`);
  const expected = JSON.parse(sql(`select jsonb_agg(id order by id desc) from public.document_deliveries where ${fixtureVersion};`));
  const footprint = sql(`select jsonb_build_array(
    (select count(*) from public.document_deliveries where organization_id=${org}),
    (select count(*) from private.notification_jobs where organization_id=${org}),
    (select count(*) from private.notification_deliveries),
    (select count(*) from audit.audit_events where organization_id=${org}));`);
  const ids = [];
  let after = "null";
  for (let count = 0; count < 8; count += 1) {
    const page = history(predecessor, { after, size: 5 });
    assert.equal(page.total, expected.length);
    assert.ok(page.items.length <= 5);
    ids.push(...page.items.map(({ deliveryId }) => deliveryId));
    if (!page.nextId) break;
    after = quote(page.nextId);
  }
  assert.equal(expected.length, 32);
  assert.deepEqual(ids, expected);
  assert.deepEqual(Object.keys(read(acceptedEmail)).sort(), ["channel", "createdAt", "deliveryId", "documentDeliveredAt",
    "documentStatus", "emailStatus", "emailStatusAt", "recipientKind", "versionNumber"]);
  assert.ok(!JSON.stringify(history()).includes(acceptedProviderId));
  assert.ok(!JSON.stringify(read(secureLink)).includes("fixture mail failure"));
  assert.equal(history(predecessor, { doc: otherScope.document }), null);
  assert.equal(history(admin, { doc: otherWorkspace.document }), null);
  assert.equal(history(admin, { selected: foreign.org, doc: otherWorkspace.document, exact: quote(acceptedEmail) }), null);
  assert.equal(history(admin, { selected: foreign.org, doc: otherWorkspace.document }).total, 0);
  assert.throws(() => history(admin, { doc: otherScope.document, after: quote(acceptedEmail) }), /INVALID_DOCUMENT_DELIVERY_CURSOR/);
  assert.equal(history(admin, { doc: otherScope.document, exact: quote(acceptedEmail) }), null);
  assert.throws(() => history(resident), /ORGANIZATION_SCOPE_DENIED/);
  assert.equal(actor(resident, `select count(*) from public.document_deliveries where id=${quote(oldPortal)};`), "1");
  assert.throws(() => worker(`get_operator_document_delivery_history(${org},${quote(document)},null,null,25)`), /permission denied/);
  assert.throws(() => sql(`set role anon; select public.get_operator_document_delivery_history(${org},${quote(document)},null,null,25);`), /permission denied/);
  assert.equal(sql(`select jsonb_build_array(
    (select count(*) from public.document_deliveries where organization_id=${org}),
    (select count(*) from private.notification_jobs where organization_id=${org}),
    (select count(*) from private.notification_deliveries),
    (select count(*) from audit.audit_events where organization_id=${org}));`), footprint);

  command(admin, `replace_staff_property_scopes(${quote(nextStaff.membershipId)},array[${property}]::uuid[],
    ${nextStaff.version},'Read the fixture property documents',${key()})`);
  assert.equal(actor(successor, `select count(*) from public.documents where id=${quote(document)};`, "aal1"), "1");
  assert.equal(history(successor), null);
  assert.equal(history(successor, { exact: quote(acceptedEmail) }), null);
  console.log(JSON.stringify({ postgres, migrations, exactDeliveryHistory: true, stableSameTimestampPages: ids.length,
    previousVersionRetained: true, operatorAndRecipientScopesPreserved: true, independentProviderAndPortalStates: true,
    portal: true, queued: true, processing: true, retrying: true, accepted: true, delivered: true, bounced: true,
    delayed: true, failed: true, readSideEffects: false, externalTransportCalls: 0 }));
});
