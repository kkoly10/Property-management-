import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

await withLocalPostgres(async ({ psql, postgres }) => {
  const database = "crecy_scoped_document_recipients";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, actor, command, org, property, separateProperty, admin, predecessor, successor, resident, owners, episode, today, nextStaff } =
    prepareMaintenancePostgresFixture(psql, database, null, { successorRole: "maintenance_coordinator" });
  const key = () => quote(randomUUID());
  const originalUnit = sql(`select unit_id from public.tenancies where id=${quote(episode.tenancyId)};`);
  const originalPerson = sql(`select relationship_id from public.user_relationships where organization_id=${org}
    and user_id=${quote(resident.id)} and relationship_type='resident_person';`);

  function prepareDocument(propertyId, unit = null, tenancy = null, upload = "clean") {
    const doc = randomUUID();
    const version = randomUUID();
    const nullable = (value) => value ? quote(value) : "null";
    sql(`insert into public.documents(id,organization_id,property_id,unit_id,tenancy_id,document_type,title,created_by)
      values(${quote(doc)},${org},${nullable(propertyId)},${nullable(unit)},${nullable(tenancy)},'signed_lease','Synthetic file',${quote(admin.id)});
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
      size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
    values(${quote(version)},${org},${quote(doc)},1,'private-documents',${quote(`picker-proof/${version}.pdf`)},'application/pdf',128,
      repeat('a',64),'synthetic.pdf',${quote(admin.id)},${quote(upload)});`);
    return { doc, version };
  }

  const makeUser = (label) => {
    const user = randomUUID();
    const email = `${label}-${user.slice(0, 8)}@example.invalid`;
    sql(`insert into auth.users(id,email,email_confirmed_at) values(${quote(user)},${quote(email)},now());`);
    return { user, email };
  };

  function secondTenancy(propertyId, label) {
    const { user, email } = makeUser(label);
    const { unitId } = command(admin, `create_unit(${org},${quote(propertyId)},null,${quote(label)},'Apartment',1,1,500,${key()})`);
    const { doc } = prepareDocument(propertyId, unitId);
    const household = quote(JSON.stringify({ displayName: `${label} household`, members: [
      { firstName: label, lastName: "Resident", email, primaryContact: true, financiallyResponsible: true },
    ] }));
    const lease = quote(JSON.stringify({ source: "operator_supplied", startDate: today, endDate: "", rentAmountMinor: 90000,
      currencyCode: "USD", rentFrequency: "monthly", signedDocumentId: doc }));
    const active = command(admin, `activate_existing_lease(${org},${quote(propertyId)},${quote(unitId)},${household}::jsonb,${lease}::jsonb,
      0,${quote(today)},${key()})`);
    const person = sql(`select person_id from public.household_members where organization_id=${org} and household_id=${quote(active.householdId)};`);
    sql(`insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status)
      values(${quote(user)},${org},'resident_person',${quote(person)},'active');`);
    return { ...active, unitId, user, person };
  }

  const primaryProperty = property.slice(1, -1);
  const sameProperty = secondTenancy(primaryProperty, "B");
  const elsewhere = secondTenancy(separateProperty, "Other");
  const wide = prepareDocument(primaryProperty);
  const unit = prepareDocument(primaryProperty, originalUnit);
  const tenancy = prepareDocument(primaryProperty, null, episode.tenancyId);
  const mismatchedUnit = prepareDocument(primaryProperty, originalUnit, sameProperty.tenancyId);
  const mismatchedProperty = prepareDocument(primaryProperty, null, elsewhere.tenancyId);
  const outside = prepareDocument(separateProperty);
  const organization = prepareDocument(null);
  const quarantined = prepareDocument(primaryProperty, null, null, "quarantined");
  const deliveryCount = () => sql(`select count(*) from public.document_deliveries where organization_id=${org};`);
  const originalDeliveryCount = deliveryCount();

  const matches = (who, version, workspace = org) => command(who,
    `get_scoped_document_delivery_recipients(${workspace},${quote(version)})`, "aal1");
  const residents = (version) => matches(predecessor, version).filter((item) => item.kind === "Resident").map(({ relationshipId }) => relationshipId).sort();
  const ownerChoices = () => matches(predecessor, wide.version).filter((item) => item.kind === "Owner");
  assert.equal(actor(predecessor, `select count(*) from public.user_relationships where organization_id=${org};`, "aal1"), "0");
  assert.deepEqual(residents(wide.version), [originalPerson, sameProperty.person].sort());
  assert.deepEqual(residents(unit.version), [originalPerson]);
  assert.deepEqual(residents(tenancy.version), [originalPerson]);
  assert.deepEqual(matches(admin, mismatchedUnit.version), []);
  assert.deepEqual(matches(admin, mismatchedProperty.version), []);
  assert.deepEqual(matches(predecessor, outside.version), []);
  assert.deepEqual(matches(admin, organization.version), []);
  assert.deepEqual(matches(admin, quarantined.version), []);
  assert.throws(() => matches(predecessor, wide.version, key()), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => matches(resident, wide.version), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => sql(`set role service_role; select public.get_scoped_document_delivery_recipients(${org},${quote(wide.version)});`), /permission denied/);
  assert.throws(() => sql(`set role anon; select public.get_scoped_document_delivery_recipients(${org},${quote(wide.version)});`), /permission denied/);

  assert.deepEqual(ownerChoices().map(({ relationshipId }) => relationshipId).sort(), owners.map(({ ownerEntityId }) => ownerEntityId).sort());
  assert.deepEqual(Object.keys(ownerChoices()[0]).sort(), ["hasEmail", "kind", "label", "relationshipId", "relationshipType"]);
  sql(`update auth.users set email=null where id=${quote(sameProperty.user)};
    update public.ownership_interests set effective_to=current_date-1 where organization_id=${org} and owner_entity_id=${quote(owners[0].ownerEntityId)};`);
  assert.equal(matches(predecessor, wide.version).find(({ relationshipId }) => relationshipId === sameProperty.person).hasEmail, false);
  assert.deepEqual(ownerChoices().map(({ relationshipId }) => relationshipId), [owners[1].ownerEntityId]);
  sql(`update public.household_members set ends_on=current_date-1 where person_id=${quote(originalPerson)};
    update public.user_relationships set status='invited' where user_id=${quote(sameProperty.user)};`);
  assert.deepEqual(residents(wide.version), []);
  const scoped = command(admin, `replace_staff_property_scopes(${quote(nextStaff.membershipId)},array[${property}]::uuid[],
    ${nextStaff.version},'Qualify the read-only document scope',${key()})`);
  assert.deepEqual(scoped.propertyIds, [primaryProperty]);
  assert.equal(actor(successor, `select count(*) from public.documents where id=${quote(wide.doc)};`, "aal1"), "1");
  assert.deepEqual(matches(successor, wide.version), []);
  assert.equal(deliveryCount(), originalDeliveryCount);
  const notificationState = () => sql(`select jsonb_build_object(
    'jobs', (select jsonb_agg(to_jsonb(j) order by j.id) from private.notification_jobs j where j.organization_id=${org}),
    'transportReceipts', (select count(*) from private.notification_deliveries));`);
  const originalNotificationState = notificationState();

  // Keep the role matrix on an independent property-level document. The resident
  // and owner can read their portal delivery without sharing the operator's scope.
  const evidence = prepareDocument(primaryProperty);
  const replacement = randomUUID(), pending = randomUUID();
  const candidates = [evidence.version, replacement, pending];
  const objectPath = (id) => `picker-proof/${id}.pdf`;
  sql(`insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
      size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
    values (${quote(replacement)},${org},${quote(evidence.doc)},2,'private-documents',${quote(objectPath(replacement))},
      'application/pdf',128,repeat('b',64),'replacement.pdf',${quote(admin.id)},'clean'),
    (${quote(pending)},${org},${quote(evidence.doc)},3,'private-documents',${quote(objectPath(pending))},
      'application/pdf',128,repeat('c',64),'pending.pdf',${quote(admin.id)},'quarantined');
    insert into storage.objects(bucket_id,name,owner_id) values ${candidates.map((id) =>
      `('private-documents',${quote(objectPath(id))},${quote(admin.id)})`).join(",")};`);

  const { user: foreignId } = makeUser("foreign-owner");
  const foreignOwner = { id: foreignId };
  const foreignOrg = JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(
    ${quote(foreignId)},'Separate evidence workspace',${quote(`storage-scope-${foreignId.slice(0, 8)}`)},
    'property_manager','US','en-US','America/New_York',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef','storage-scope-fixture');`)).organizationId;
  assert.notEqual(quote(foreignOrg), org);
  assert.throws(() => matches(foreignOwner, evidence.version), /ORGANIZATION_SCOPE_DENIED/);

  const visibleEvidence = (who, target = evidence, versions = candidates) => JSON.parse(actor(who, `select jsonb_build_object(
    'versions',array(select v.id from public.document_versions v where v.document_id=${quote(target.doc)} order by v.version_number),
    'objects',array(select o.name from storage.objects o where o.bucket_id='private-documents'
      and o.name in (${versions.map((id) => quote(objectPath(id))).join(",")}) order by o.name),
    'deliveries',array(select d.id from public.document_deliveries d where d.document_version_id=${quote(target.version)} order by d.id));`, "aal1"));
  // The previous recipient-picker case expires the resident's household row.
  // Use the separate active household and the second current owner for this delivery.
  const addressedResident = { id: elsewhere.user };
  const addressedOwner = owners[1];
  const residentEvidence = prepareDocument(separateProperty);
  const noEvidence = { versions: [], objects: [], deliveries: [] };
  for (const who of [addressedResident, addressedOwner.who, owners[0].who, resident, foreignOwner]) {
    assert.deepEqual(visibleEvidence(who), noEvidence);
  }
  assert.deepEqual(visibleEvidence(predecessor), {
    versions: candidates, objects: [evidence.version, replacement].map(objectPath).sort(), deliveries: [],
  });
  function deliverToPortal(versionId, type, recipient) {
    const call = `deliver_document_with_purpose(
      ${org},${quote(versionId)},${quote(type)},${quote(recipient)},'portal',null,${key()},false)`;
    const { secureLinkToken, ...receipt } = command(admin, call);
    assert.equal(secureLinkToken, null);
    assert.deepEqual(command(admin, call), receipt);
    return receipt;
  }
  const ownerReceipt = deliverToPortal(evidence.version, "owner_entity", addressedOwner.ownerEntityId);
  assert.deepEqual(visibleEvidence(addressedOwner.who), {
    versions: [evidence.version], objects: [objectPath(evidence.version)], deliveries: [ownerReceipt.documentDeliveryId],
  });
  sql(`insert into storage.objects(bucket_id,name,owner_id)
    values ('private-documents',${quote(objectPath(residentEvidence.version))},${quote(admin.id)});`);
  const residentReceipt = deliverToPortal(residentEvidence.version, "resident_person", elsewhere.person);
  assert.deepEqual(visibleEvidence(addressedResident, residentEvidence, [residentEvidence.version]), {
    versions: [residentEvidence.version], objects: [objectPath(residentEvidence.version)], deliveries: [residentReceipt.documentDeliveryId],
  });
  for (const who of [addressedResident, owners[0].who, resident, foreignOwner]) {
    assert.deepEqual(visibleEvidence(who), noEvidence);
  }
  for (const who of [predecessor, addressedOwner.who, foreignOwner]) {
    assert.deepEqual(visibleEvidence(who, residentEvidence, [residentEvidence.version]), noEvidence);
  }
  assert.equal(Number(deliveryCount()) - Number(originalDeliveryCount), 2);
  assert.equal(notificationState(), originalNotificationState);
  console.log(JSON.stringify({ postgres, migrations, scopedProperty: true, exactUnit: true, exactTenancy: true,
    inconsistentMetadataDenied: true, expiredAndInvitedExcluded: true, emailFlagOnly: true, readOnlyDenied: true,
    pickerDeliveryRowsCreated: 0, portalDeliveryRowsCreated: 2, exactOwnerAndResidentStorage: true,
    undeliveredAndQuarantinedStorageDenied: true, foreignWorkspaceDenied: true, notificationsUnchanged: true }));
});
