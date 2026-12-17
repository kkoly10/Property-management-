import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

export const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const json = (value) => quote(JSON.stringify(value)) + "::jsonb";
const binding = "operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef";

/**
 * @param {{ id: string, email: string }[] | null} [authIdentities]
 * @param {{ successorRole?: "property_manager" | "maintenance_coordinator" }} [options]
 */
export function prepareMaintenancePostgresFixture(psql, database, authIdentities = null, { successorRole = "property_manager" } = {}) {
  const sql = (statement) => psql(database, statement, { script: true });
  const actor = (person, statement, level = "aal2") => sql(
    `set role authenticated; set request.jwt.claim.sub=${quote(person.id)}; set request.jwt.claim.aal=${quote(level)};
      set request.jwt.claims=${quote(JSON.stringify({ sub: person.id, aal: level }))}; ${statement}`,
  );
  const person = (label) => ({ id: randomUUID(), email: `${label}@handoff-fixture.example.invalid` });
  const identities = authIdentities ?? ["admin", "predecessor", "successor", "owner-a", "owner-b", "resident"].map(person);
  const [admin, predecessor, successor, ownerA, ownerB, resident, coResident] = identities;
  if (!authIdentities) {
    sql(`insert into auth.users(id,email,email_confirmed_at) values ${identities
      .map((identity) => `(${quote(identity.id)},${quote(identity.email)},now())`).join(",")};`);
  }
  const command = (who, call, level) => JSON.parse(actor(who, `select public.${call};`, level) || "null");
  const { organizationId } = JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(
    ${quote(admin.id)},'Handoff Fixture',${quote(`staff-handoff-fixture-${admin.id.slice(0, 8)}`)},'property_manager','US','en-US','America/New_York',
    ${quote(binding)},'staff-handoff-organization');`));
  const org = quote(organizationId);
  // Use the published Pro feature set in the disposable tenant.
  sql(`update public.organization_subscriptions set plan_code='pro',status='active' where organization_id=${org};
    update public.organizations set settings=settings||'{"work_order_completion_evidence_required":"false"}' where id=${org};`);
  const { operatingEntityId, accountingBookId } = command(admin, `create_operating_entity_and_book(
    ${org},'Handoff Fixture LLC','Handoff Fixture','US','company','USD','Handoff Fixture Book','staff-handoff-book')`);
  const book = quote(accountingBookId);
  const { today, startedOn, periodStart, periodEnd } = JSON.parse(sql(`select jsonb_build_object(
    'today',current_date,'startedOn',current_date-14,'periodStart',date_trunc('month',current_date)::date,
    'periodEnd',(date_trunc('month',current_date)+interval '1 month - 1 day')::date);`));

  function createProperty(slug, street) {
    return command(admin, `create_property(${org},${quote(operatingEntityId)},${book},'US_NATIONAL',
      ${quote(`Handoff fixture ${slug}`)},'multifamily',${quote(street)},null,'Richmond','VA','23220','US','America/New_York',
      ${quote(`staff-handoff-property-${slug}`)})`).propertyId;
  }
  const primaryProperty = createProperty("primary", "10 Fixture Street");
  const separateProperty = createProperty("separate", "20 Fixture Street");
  const property = quote(primaryProperty);
  const unitId = command(admin, `create_unit(${org},${property},null,'101','Apartment',2,1,850,'staff-handoff-unit')`).unitId;
  const unit = quote(unitId);
  const hash = (value) => createHash("sha256").update(value).digest("hex");
  const documentId = randomUUID();
  // Only synthetic signed-file metadata is needed to create the active tenancy fixture.
  sql(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
      values (${quote(documentId)},${org},${property},${unit},'signed_lease','Synthetic signed agreement',${quote(admin.id)});
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
      values (${quote(randomUUID())},${org},${quote(documentId)},1,'private-documents',${quote(`fixtures/staff-handoff-${documentId}.pdf`)},
        'application/pdf',128,${quote(hash("Synthetic signed file"))},'staff-handoff-agreement.pdf',${quote(admin.id)},'clean');`);
  const member = (who, firstName, primaryContact) => ({ firstName, lastName: "Resident", email: who.email,
    primaryContact, financiallyResponsible: true });
  const members = [member(resident, "Fixture", true)];
  if (coResident) members.push(member(coResident, "Avery", false));
  const household = { displayName: "Fixture resident household", members };
  const lease = { source: "operator_supplied", startDate: startedOn, endDate: "", rentAmountMinor: 110000,
    currencyCode: "USD", rentFrequency: "monthly", signedDocumentId: documentId };
  const episode = command(admin, `activate_existing_lease(${org},${property},${unit},${json(household)},${json(lease)},
    0,${quote(today)},'staff-handoff-activate')`);
  assert.equal(episode.possessionStatus, "active");
  const tenancy = quote(episode.tenancyId);

  function inviteRelationship(who, kind, relationId, surface) {
    const token = hash(randomUUID());
    const invitation = command(admin, `invite_relationship_user(${org},${quote(who.id)},${quote(kind)},${quote(relationId)},
      ${quote(who.email)},'en-US',${quote(surface)},${quote(token)},${quote(token.slice(0, 10))},${quote(randomUUID())})`);
    assert.ok(invitation.invitationId);
    command(who, `accept_relationship_invitation(${quote(token)})`);
  }
  for (const who of coResident ? [resident, coResident] : [resident]) {
    const personId = sql(`select p.id from public.household_members m join public.people p
      on p.organization_id=m.organization_id and p.id=m.person_id
      where m.household_id=${quote(episode.householdId)} and p.email=${quote(who.email)};`);
    assert.ok(personId);
    inviteRelationship(who, "resident_person", personId, "crecy_living");
  }
  function createOwner(who, label) {
    const { ownerEntityId } = command(admin, `create_owner_entity(${org},${quote(`Fixture owner ${label}`)},'person',
      ${quote(who.email)},null,${quote(randomUUID())})`);
    command(admin, `create_ownership_interest(${org},${property},${quote(ownerEntityId)},0.5,${quote(startedOn)},null,${quote(randomUUID())})`);
    inviteRelationship(who, "owner_entity", ownerEntityId, "crecy_owner");
    return { who, ownerEntityId };
  }
  const owners = [createOwner(ownerA, "A"), createOwner(ownerB, "B")];

  function inviteStaff(who, propertyId, role) {
    const token = hash(randomUUID());
    const invited = command(admin, `invite_staff_member(${org},${quote(who.id)},${quote(who.email)},${quote(role)},
      array[${quote(propertyId)}]::uuid[],now(),null,false,'en-US',${quote(token)},${quote(token.slice(0, 10))},
      'Disposable property operations handoff',${quote(randomUUID())})`);
    const accepted = command(who, `accept_staff_invitation(${quote(token)})`);
    assert.equal(accepted.membershipId, invited.membershipId);
    assert.equal(accepted.status, "active");
    return accepted;
  }
  const previousStaff = inviteStaff(predecessor, primaryProperty, "property_manager");
  const nextStaff = inviteStaff(successor, separateProperty, successorRole);
  const vendor = command(admin, `create_vendor(${org},'Handoff fixture vendor',null,null,'staff-handoff-vendor')`).vendorId;
  const transition = (who, order, version, action, actual = "null", key = randomUUID()) => command(who,
    `transition_work_order(${quote(order)},${version},${quote(action)},null,now()-interval '2 hours',now()-interval '1 hour',
      ${actual},'Synthetic fixture repair completed',null,${quote(key)})`);

  function createOrder(who, label, amount, preferredTimes = []) {
    const request = command(resident, `submit_maintenance_request(${tenancy},'plumbing',${quote(`Fixture repair ${label}`)},
      'Synthetic repair used to check operational and approval history.',null,null,${quote(JSON.stringify(preferredTimes))}::jsonb,
      array[]::uuid[],${quote(randomUUID())})`);
    const order = command(who, `create_and_assign_work_order(${org},${quote(request.maintenanceRequestId)},${quote(vendor)},
      'Replace fixture valve',null,null,${amount},'USD',true,null,${quote(randomUUID())})`);
    return { ...order, requestId: request.maintenanceRequestId };
  }

  return { sql, actor, command, org, book, property, primaryProperty, separateProperty, periodStart, periodEnd, episode, today,
    admin, predecessor, successor, ownerA, ownerB, resident, coResident, owners, previousStaff, nextStaff, createOrder, transition };
}
