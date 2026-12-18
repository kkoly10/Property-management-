import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

/**
 * Editing a resident's contact, a property's name/address and a unit's label
 * (20261217110000_edit_resident_property_unit_records.sql).
 *
 * Self-contained fixture: a property-manager workspace with two properties, a manager scoped to
 * each, and one household of two residents on property A — one with active portal access, one
 * with a pending invitation. Every command is proven for its happy path, wrong-scope denial,
 * idempotent replay, idempotency conflict and stale version, plus the resident email rule.
 */
export async function validateRecordEdits(db, { assert, expectDatabaseError }) {
  await db.exec("reset role");
  await db.exec(await readFile(new URL("../supabase/migrations/20261217110000_edit_resident_property_unit_records.sql", import.meta.url), "utf8"));

  const [owner, managerA, managerB, residentUser, inviteeUser] = Array.from({ length: 5 }, () => randomUUID());
  const slug = `record-edits-${owner.slice(0, 8)}`;
  const email = (label) => `${slug}-${label}@example.com`;
  await db.query(`insert into auth.users(id,email,email_confirmed_at) values ($1,$6,now()),($2,$7,now()),($3,$8,now()),($4,$9,now()),($5,$10,now())`,
    [owner, managerA, managerB, residentUser, inviteeUser, email("owner"), email("manager-a"), email("manager-b"), email("resident"), email("co-resident")]);
  const rpc = async (call, args = []) => (await db.query(`select public.${call} as result`, args)).rows[0].result;
  const act = async (user) => {
    await db.exec("reset role; set role authenticated");
    await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.aal','aal2',false)", [user]);
  };
  const superuser = () => db.exec("reset role");
  const count = async (sql, args = []) => {
    await superuser();
    return (await db.query(`select count(*)::integer as count from ${sql}`, args)).rows[0].count;
  };

  await db.exec("reset role; set role service_role");
  const { organizationId: org } = await rpc(
    "create_organization_as_actor($1,'Record Edits',$2,'property_manager','US','en-US','America/New_York','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',$3)",
    [owner, slug, randomUUID()]);
  await act(owner);
  const { operatingEntityId, accountingBookId } = await rpc(
    "create_operating_entity_and_book($1,'Record Edits LLC','Record Edits','US','company','USD','Operating book',$2)", [org, randomUUID()]);
  const property = async (name) => (await rpc(
    "create_property($1,$2,$3,'US_NATIONAL',$4,'multifamily','1 Original Road',null,'Richmond','VA','23220','US','America/New_York',$5)",
    [org, operatingEntityId, accountingBookId, name, randomUUID()])).propertyId;
  const propertyA = await property("Record Edits A");
  const propertyB = await property("Record Edits B");
  const unit = async (propertyId, code) => (await rpc("create_unit($1,$2,null,$3,'Apartment',1,1,500,$4)", [org, propertyId, code, randomUUID()])).unitId;
  const unitA1 = await unit(propertyA, "1");
  const unitA2 = await unit(propertyA, "2");

  await superuser();
  for (const [membership, user, propertyId] of [[randomUUID(), managerA, propertyA], [randomUUID(), managerB, propertyB]]) {
    await db.query(`insert into public.organization_memberships(id,organization_id,user_id,role_code,status,starts_at)
      values($1,$2,$3,'property_manager','active',now()-interval '1 minute')`, [membership, org, user]);
    await db.query("insert into public.membership_property_scopes(organization_id,membership_id,property_id) values($1,$2,$3)", [org, membership, propertyId]);
  }
  const [document, version] = [randomUUID(), randomUUID()];
  await db.query(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
    values($1,$2,$3,$4,'signed_lease','Record edits lease',$5)`, [document, org, propertyA, unitA1, owner]);
  await db.query(`insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
      size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
    values($1,$2,$3,1,'private-documents',$4,'application/pdf',100,$5,'lease.pdf',$6,'clean')`,
  [version, org, document, `record-edits/${version}.pdf`, "c".repeat(64), owner]);
  const today = (await db.query("select (now() at time zone 'America/New_York')::date::text as today")).rows[0].today;

  await act(owner);
  const activation = await rpc("activate_existing_lease($1,$2,$3,$4::jsonb,$5::jsonb,0,$6,$7)", [org, propertyA, unitA1,
    JSON.stringify({ displayName: "Edit household", members: [
      { firstName: "Robin", lastName: "Original", email: email("resident"), primaryContact: true, financiallyResponsible: true },
      { firstName: "Casey", lastName: "Original", email: email("co-resident"), primaryContact: false, financiallyResponsible: false },
    ] }),
    JSON.stringify({ source: "operator_supplied", startDate: today, endDate: "", rentAmountMinor: 90000, currencyCode: "USD",
      rentFrequency: "monthly", signedDocumentId: document }),
    today, randomUUID()]);
  await superuser();
  const people = (await db.query(`select p.id,p.first_name from public.household_members hm join public.people p on p.id=hm.person_id
    where hm.organization_id=$1 and hm.household_id=$2`, [org, activation.householdId])).rows;
  const resident = people.find((row) => row.first_name === "Robin").id;
  const coResident = people.find((row) => row.first_name === "Casey").id;
  await db.query(`insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status)
    values($1,$2,'resident_person',$3,'active')`, [residentUser, org, resident]);
  await act(owner);
  const token = createHash("sha256").update(randomUUID()).digest("hex");
  await rpc("invite_relationship_user($1,$2,'resident_person',$3,$4,'en-US','crecy_living',$5,$6,$7)",
    [org, inviteeUser, coResident, email("co-resident"), token, token.slice(0, 10), randomUUID()]);

  // ---- Resident contact ----------------------------------------------------------------------
  const contact = (personId, first, last, mail, phone, expected, key) =>
    rpc("update_resident_contact($1,$2,$3,$4,$5,$6,$7,$8)", [org, personId, first, last, mail, phone, expected, key]);
  await act(managerB);
  await expectDatabaseError(() => rpc("get_resident_contact($1,$2)", [org, resident]), "PROPERTY_SCOPE_DENIED");
  await expectDatabaseError(() => contact(resident, "Robin", "Renamed", email("resident"), null, 1, "contact-denied-0001"), "PROPERTY_SCOPE_DENIED");
  await act(managerA);
  const before = await rpc("get_resident_contact($1,$2)", [org, resident]);
  assert(before.version === 1 && before.portalAccess === "active" && before.canEdit === true && before.email === email("resident"),
    "Resident contact read did not report the version, edit right and active portal lock: " + JSON.stringify(before));
  const renamed = await contact(resident, " Robin ", "Renamed", email("resident"), "+12025550142", 1, "contact-rename-0001");
  assert(renamed.version === 2 && renamed.lastName === "Renamed" && renamed.phoneE164 === "+12025550142"
    && JSON.stringify(renamed.changedFields) === JSON.stringify(["lastName", "phoneE164"]),
  "Resident contact edit did not save the trimmed name and phone: " + JSON.stringify(renamed));
  const renamedReplay = await contact(resident, " Robin ", "Renamed", email("resident"), "+12025550142", 1, "contact-rename-0001");
  assert(renamedReplay.idempotentReplay === true && renamedReplay.version === 2, "Resident contact replay re-applied the edit.");
  await expectDatabaseError(() => contact(resident, "Robin", "Different", email("resident"), null, 1, "contact-rename-0001"), "IDEMPOTENCY_CONFLICT");
  await expectDatabaseError(() => contact(resident, "Robin", "Stale", email("resident"), null, 1, "contact-stale-0001"), "RESIDENT_VERSION_CONFLICT");
  await expectDatabaseError(() => contact(resident, "Robin", "Renamed", email("resident-new"), null, 2, "contact-locked-0001"), "RESIDENT_EMAIL_LOCKED");
  await expectDatabaseError(() => contact(resident, "Robin", "Renamed", "not-an-email", null, 2, "contact-invalid-0001"), "INVALID_EMAIL");
  await expectDatabaseError(() => contact(resident, "Robin", "Renamed", email("resident"), "555-0100", 2, "contact-phone-0001"), "INVALID_PHONE");
  await expectDatabaseError(() => contact(randomUUID(), "Robin", "Renamed", null, null, 1, "contact-missing-0001"), "RESIDENT_NOT_FOUND");
  assert(await count("audit.audit_events where action_code='resident.contact_updated' and resource_id=$1", [resident]) === 1
    && await count("private.outbox_events where event_type='resident.contact_updated' and aggregate_id=$1", [resident]) === 1,
  "Resident contact edit did not leave exactly one audit and outbox trace.");
  const auditData = (await db.query("select after_data::text as data from audit.audit_events where action_code='resident.contact_updated' and resource_id=$1", [resident])).rows[0].data;
  assert(!auditData.includes("2025550142") && !auditData.includes("Renamed"), "Resident contact audit copied contact data.");

  await act(managerA);
  const invited = await rpc("get_resident_contact($1,$2)", [org, coResident]);
  assert(invited.portalAccess === "invited", "A pending invitation was not reported on the contact read.");
  const corrected = await contact(coResident, "Casey", "Original", email("co-resident-fixed"), null, 1, "contact-email-0001");
  assert(corrected.email === email("co-resident-fixed") && corrected.canceledInvitations === 1,
    "Changing a pending resident's email did not cancel the outstanding invitation: " + JSON.stringify(corrected));
  assert(await count("public.invitations where relationship_id=$1 and status='pending'", [coResident]) === 0
    && await count("public.invitations where relationship_id=$1 and status='superseded' and revoked_at is not null", [coResident]) === 1
    && await count("public.user_relationships where relationship_id=$1 and status='revoked'", [coResident]) === 1
    && await count("audit.audit_events where action_code='invitation.superseded' and after_data->>'personId'=$1", [coResident]) === 1,
  "The superseded invitation, revoked portal invite or its audit row is missing.");
  await act(inviteeUser);
  await expectDatabaseError(() => rpc("accept_relationship_invitation($1)", [token]), "INVITATION_NOT_PENDING");

  // ---- Property details ----------------------------------------------------------------------
  const details = (propertyId, name, line1, expected, key) => rpc("update_property_details($1,$2,$3,$4,null,'Norfolk','va','23510',$5,$6)",
    [org, propertyId, name, line1, expected, key]);
  await act(managerB);
  await expectDatabaseError(() => details(propertyA, "Hijacked", "1 Original Road", 1, "property-denied-0001"), "PROPERTY_SCOPE_DENIED");
  await act(owner);
  const moved = await details(propertyA, "Record Edits Renamed", "9 New Street", 1, "property-edit-0001");
  assert(moved.version === 2 && moved.name === "Record Edits Renamed" && moved.subdivisionCode === "VA" && moved.locality === "Norfolk",
    "Property edit did not save the name and normalized address: " + JSON.stringify(moved));
  const movedReplay = await details(propertyA, "Record Edits Renamed", "9 New Street", 1, "property-edit-0001");
  assert(movedReplay.idempotentReplay === true && movedReplay.version === 2, "Property edit replay re-applied the edit.");
  await expectDatabaseError(() => details(propertyA, "Something else", "9 New Street", 1, "property-edit-0001"), "IDEMPOTENCY_CONFLICT");
  await expectDatabaseError(() => details(propertyA, "Stale", "9 New Street", 1, "property-stale-0001"), "PROPERTY_VERSION_CONFLICT");
  await expectDatabaseError(() => details(propertyA, "", "9 New Street", 2, "property-blank-0001"), "INVALID_PROPERTY_NAME");
  await expectDatabaseError(() => details(randomUUID(), "Missing", "9 New Street", 1, "property-missing-0001"), "PROPERTY_NOT_FOUND");
  await superuser();
  const stored = (await db.query("select name,address_line1,version,updated_by from public.properties where id=$1", [propertyA])).rows[0];
  assert(stored.name === "Record Edits Renamed" && stored.address_line1 === "9 New Street" && stored.version === 2 && stored.updated_by === owner,
    "Property row does not hold the edit.");
  assert(await count("audit.audit_events where action_code='property.updated' and resource_id=$1", [propertyA]) === 1
    && await count("private.outbox_events where event_type='property.updated' and aggregate_id=$1", [propertyA]) === 1,
  "Property edit did not leave exactly one audit and outbox trace.");

  // ---- Unit label ----------------------------------------------------------------------------
  const label = (unitId, code, expected, key) => rpc("update_unit_label($1,$2,$3,$4,$5)", [org, unitId, code, expected, key]);
  await act(managerB);
  await expectDatabaseError(() => label(unitA2, "2B", 1, "unit-denied-0001"), "PROPERTY_SCOPE_DENIED");
  await act(managerA);
  await expectDatabaseError(() => label(unitA2, " 1 ", 1, "unit-taken-0001"), "UNIT_CODE_TAKEN");
  const relabeled = await label(unitA2, " 2B ", 1, "unit-edit-0001");
  assert(relabeled.unitCode === "2B" && relabeled.version === 2 && relabeled.changed === true, "Unit relabel did not save: " + JSON.stringify(relabeled));
  const relabeledReplay = await label(unitA2, " 2B ", 1, "unit-edit-0001");
  assert(relabeledReplay.idempotentReplay === true && relabeledReplay.version === 2, "Unit relabel replay re-applied the edit.");
  await expectDatabaseError(() => label(unitA2, "2C", 1, "unit-edit-0001"), "IDEMPOTENCY_CONFLICT");
  await expectDatabaseError(() => label(unitA2, "2C", 1, "unit-stale-0001"), "UNIT_VERSION_CONFLICT");
  await expectDatabaseError(() => label(randomUUID(), "2C", 1, "unit-missing-0001"), "UNIT_NOT_FOUND");
  assert(await count("audit.audit_events where action_code='unit.updated' and resource_id=$1 and before_data->>'unitCode'='2' and after_data->>'unitCode'='2B'", [unitA2]) === 1
    && await count("private.outbox_events where event_type='unit.updated' and aggregate_id=$1", [unitA2]) === 1,
  "Unit relabel did not leave exactly one audit and outbox trace.");

  // Browser roles other than authenticated cannot reach the commands at all.
  await db.exec("reset role; set role anon");
  await expectDatabaseError(() => label(unitA2, "2D", 2, "unit-anon-0001"), "permission denied");
  await superuser();
  return { residentContactEdits: 2, propertyEdits: 1, unitLabelEdits: 1, canceledInvitations: corrected.canceledInvitations };
}
