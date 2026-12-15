import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { quote } from "./maintenance-postgres-fixture.mjs";
import { activityKey, activityTie, privateActivityText, seedRentalTourActivity } from "./rental-unit-activity-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const operation = () => quote(randomUUID());
const binding = "operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef";
const nullable = (value) => value === null ? "null" : quote(value);

await withLocalPostgres(({ psql, postgres }) => {
  const database = "crecy_rental_unit_activity";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const run = (statement) => psql(database, statement, { script: true });
  const [owner, staff, outsider] = Array.from({ length: 3 }, () => randomUUID());
  run(`insert into auth.users(id,email,email_confirmed_at) values ${[owner, staff, outsider]
    .map((id) => `(${quote(id)},${quote(`${id}@example.invalid`)},now())`).join(",")};`);

  const roleRpc = (role, actor, call) => JSON.parse(run(`set role ${role};
    ${actor ? `set request.jwt.claim.sub=${quote(actor)};` : ""} select public.${call};`));
  const call = (actor, command) => roleRpc("authenticated", actor, command);
  const workspace = (actor, name, path = "self_managing") => roleRpc("service_role", null, `create_organization_as_actor(
    ${quote(actor)},${quote(name)},${quote(name)},${quote(path)},'US','en-US','America/New_York',${quote(binding)},${operation()})`).organizationId;
  function rental(actor, organizationId, name) {
    return { organizationId, ...call(actor, `create_homeowner_rental(${quote(organizationId)},${quote(JSON.stringify({
      property: { kind: "new", accountingBookId: null, legalName: `${name} fixture owner`, entityType: "individual", name,
        addressLine1: "16 Fixture Lane", addressLine2: "", locality: "Richmond", subdivisionCode: "VA", postalCode: "23220",
        countryCode: "US", timeZone: "America/New_York" },
      space: { name, type: "basement", bedrooms: 1, bathrooms: 1, entrance: "private", kitchen: "private",
        bathroom: "private", laundry: "shared", utilitiesNotes: "", parkingNotes: "" },
    }))}::jsonb,${operation()})`) };
  }

  const organizationId = workspace(owner, "activity-primary");
  const foreignOrg = workspace(outsider, "activity-foreign");
  const selected = rental(owner, organizationId, "Activity selected");
  const sibling = rental(owner, organizationId, "Activity sibling");
  const empty = rental(outsider, foreignOrg, "Activity empty");
  const primary = seedRentalTourActivity(run, selected);
  const other = seedRentalTourActivity(run, sibling);
  other.append(1, 1);

  const scope = (rental) => `${quote(rental.organizationId)},${quote(rental.unitId)}`;
  const pageCall = (rental, after = null, event = null) =>
    `get_rental_unit_activity_page(${scope(rental)},${nullable(after)},${nullable(event)})`;
  const page = (rental, after = null, event = null, actor = owner) => call(actor, pageCall(rental, after, event));
  const legacyCall = (rental) => `get_rental_unit_activity(${scope(rental)})`;
  const emptyDetail = { unitId: selected.unitId, events: [], nextAction: null, total: null, nextKey: null, invalidCursor: false, event: null };
  const invalidCursor = { ...emptyDetail, invalidCursor: true };
  const expectedPriority = { kind: "tour", label: "Review tour request", reference: primary.reference, targetId: null };

  primary.append(1, 15);
  const atLimit = page(selected);
  assert.equal(atLimit.total, 15);
  assert.equal(atLimit.events.length, 15);
  assert.equal(atLimit.nextKey, null);
  assert.deepEqual(atLimit.nextAction, expectedPriority);
  const legacy = call(owner, legacyCall(selected));
  assert.deepEqual(Object.keys(legacy).sort(), ["events", "nextAction", "unitId"]);
  assert.equal(legacy.unitId, selected.unitId);
  assert.deepEqual(legacy.nextAction, expectedPriority);
  assert.deepEqual(atLimit.events, legacy.events.map(({ id, ...entry }) => ({ ...entry, eventKey: activityKey("outbox", id) })));
  assert.ok(legacy.events.every((event) => Object.keys(event).sort().join(",") === "id,kind,label,occurredAt,reference,targetId"));

  primary.append(16, 16);
  const beyondLimit = page(selected);
  assert.equal(beyondLimit.total, 16);
  assert.equal(beyondLimit.nextKey, primary.eventKey(2));
  const beyondLimitTail = page(selected, beyondLimit.nextKey);
  assert.equal(beyondLimitTail.total, 16);
  assert.deepEqual(beyondLimitTail.events.map(({ eventKey }) => eventKey), [primary.eventKey(1)]);
  assert.equal(beyondLimitTail.nextKey, null);

  primary.append(17, 29);
  primary.append(30, 30, { earlier: true });
  const tiedId = primary.id(15);
  const signedKey = activityKey("signature", tiedId);
  function seedSignature({ organizationId: orgId, propertyId, unitId }, actor, eventId) {
    const [document, version, agreement] = Array.from({ length: 3 }, () => randomUUID());
    const sourceHash = "a".repeat(64);
    run(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
      values(${quote(document)},${quote(orgId)},${quote(propertyId)},${quote(unitId)},
      'rental_agreement_source','Synthetic activity source',${quote(actor)});
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,
      sha256_hex,original_filename,upload_status) values(${quote(version)},${quote(orgId)},${quote(document)},1,
      'private-documents',${quote(`organizations/${orgId}/unit/${unitId}/${version}/activity.pdf`)},
      'application/pdf',128,${quote(sourceHash)},'activity.pdf','clean');
    insert into private.rental_agreements(id,organization_id,property_id,unit_id,source_version_id,source_sha256,title,property_label,
      unit_label,created_by,issue_hash,issued_at,expires_at)
    values(${quote(agreement)},${quote(orgId)},${quote(propertyId)},${quote(unitId)},${quote(version)},
      ${quote(sourceHash)},'Synthetic activity agreement','Fixture property','Fixture unit',${quote(actor)},repeat('b',64),now(),now()+interval '14 days');
    insert into audit.audit_events(id,organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,
      occurred_at,after_data) values(${quote(eventId)},${quote(orgId)},${quote(actor)},'user','rental_agreement.signed',
      'rental_agreement',${quote(agreement)},gen_random_uuid(),${quote(activityTie)},jsonb_build_object('privateFixtureText',${quote(privateActivityText)}::text));`);
    return agreement;
  }
  const agreement = seedSignature(selected, owner, tiedId);
  run(`insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,occurred_at,payload)
    values(${quote(organizationId)},'rental_tour.rescheduled','rental_tour',${operation()},gen_random_uuid(),now(),
      jsonb_build_object('unitId',${quote(selected.unitId)}::uuid));`);

  const membership = operation();
  run(`insert into public.organization_memberships(id,organization_id,user_id,role_code,status)
      values(${membership},${quote(organizationId)},${quote(staff)},'property_manager','active');
    insert into public.membership_property_scopes(organization_id,membership_id,property_id)
      values(${quote(organizationId)},${membership},${quote(selected.propertyId)});`);

  const professionalOrg = workspace(outsider, "activity-professional", "property_manager");
  const { operatingEntityId, accountingBookId } = call(outsider, `create_operating_entity_and_book(
    ${quote(professionalOrg)},'Fixture PM LLC','Fixture PM','US','company','USD','Fixture books',${operation()})`);
  function professionalProperty(name, address) {
    return call(outsider, `create_property(${quote(professionalOrg)},${quote(operatingEntityId)},${quote(accountingBookId)},
      'US_NATIONAL',${quote(name)},'multifamily',${quote(address)},null,'Richmond','VA','23220','US','America/New_York',${operation()})`).propertyId;
  }
  function professionalUnit(propertyId, name) {
    return { organizationId: professionalOrg, propertyId, ...call(outsider, `create_unit(${quote(professionalOrg)},
      ${quote(propertyId)},null,${quote(name)},'Apartment',1,1,700,${operation()})`) };
  }
  const propertyId = professionalProperty("Activity professional", "31 Fixture Lane");
  const professional = professionalUnit(propertyId, "A");
  const professionalSibling = professionalUnit(propertyId, "B");
  const outsideProperty = professionalUnit(professionalProperty("Activity outside scope", "32 Fixture Lane"), "C");
  const professionalTour = seedRentalTourActivity(run, professional);
  const siblingTour = seedRentalTourActivity(run, professionalSibling);
  professionalTour.append(1, 15);
  professionalTour.append(16, 16, { earlier: true });
  siblingTour.append(1, 1);

  const professionalScope = [professionalOrg, propertyId, professional.unitId].map(quote).join(",");
  const listing = run(`select id from public.rental_listings where organization_id=${quote(professionalOrg)}
    and unit_id=${quote(professional.unitId)};`);
  const inquiry = randomUUID();
  const inquiryReference = `INQ-${inquiry.replaceAll("-", "").slice(0, 12).toUpperCase()}`;
  const [application, pendingApplication] = Array.from({ length: 2 }, () => randomUUID());
  const applicationReference = `APP-${application.replaceAll("-", "").slice(0, 12).toUpperCase()}`;
  const pendingReference = `APP-${pendingApplication.replaceAll("-", "").slice(0, 12).toUpperCase()}`;
  run(`insert into public.rental_inquiries(id,public_reference,organization_id,property_id,unit_id,listing_id,
        first_name,last_name,email,question,status,verified_at)
      values(${quote(inquiry)},${quote(inquiryReference)},${professionalScope},${quote(listing)},
        'Activity','Prospect','activity-prospect@example.invalid',${quote(privateActivityText)},'open',now());
    insert into public.rental_applications(id,public_reference,organization_id,property_id,unit_id,listing_id,first_name,last_name,email,
        desired_move_in_on,listing_title_snapshot,listing_rent_amount_minor,currency_code,listing_available_on,applicant_note,status,verified_at)
      values(${quote(application)},${quote(applicationReference)},${professionalScope},${quote(listing)},
        'Activity','Applicant','activity-applicant@example.invalid',current_date+15,'Synthetic activity',120000,'USD',current_date,
        ${quote(privateActivityText)},'submitted',now()),
      (${quote(pendingApplication)},${quote(pendingReference)},${professionalScope},${quote(listing)},
        'Activity','Unverified','activity-pending@example.invalid',current_date+16,'Synthetic activity',120000,'USD',current_date,
        ${quote(privateActivityText)},'pending_verification',null);`);

  function seedProfessionalEvent(kind, recordId, label) {
    const id = randomUUID();
    run(`insert into private.outbox_events(id,organization_id,event_type,aggregate_type,aggregate_id,correlation_id,occurred_at,payload)
      values(${quote(id)},${quote(professionalOrg)},${quote(`rental_${kind}.${label}`)},${quote(`rental_${kind}`)},${quote(recordId)},
        gen_random_uuid(),${quote(activityTie)},jsonb_build_object('privateFixtureText',${quote(privateActivityText)}::text));`);
    return activityKey("outbox", id);
  }
  const inquiryKey = seedProfessionalEvent("inquiry", inquiry, "verified");
  const applicationKey = seedProfessionalEvent("application", application, "verified");
  const pendingKey = seedProfessionalEvent("application", pendingApplication, "verified");
  const evidenceKey = seedProfessionalEvent("application", application, "evidence_submitted");
  run(`update public.rental_tour_requests set cancelled_at=now() where id=${quote(professionalTour.tour)};`);
  const canceledTourKey = seedProfessionalEvent("tour", professionalTour.tour, "cancelled");
  const professionalSignature = randomUUID();
  seedSignature(professional, outsider, professionalSignature);
  const professionalSignatureKey = activityKey("signature", professionalSignature);
  const professionalMembership = operation();
  run(`insert into public.organization_memberships(id,organization_id,user_id,role_code,status)
      values(${professionalMembership},${quote(professionalOrg)},${quote(staff)},'leasing_agent','active');
    insert into public.membership_property_scopes(organization_id,membership_id,property_id)
      values(${quote(professionalOrg)},${professionalMembership},${quote(propertyId)});`);

  const footprint = () => run(`select encode(sha256(convert_to(jsonb_build_array(
    (select jsonb_agg(to_jsonb(i) order by i.id) from public.rental_inquiries i),
    (select jsonb_agg(to_jsonb(t) order by t.id) from public.rental_tour_requests t),
    (select jsonb_agg(to_jsonb(a) order by a.id) from public.rental_applications a),
    (select jsonb_agg(to_jsonb(a) order by a.id) from private.rental_agreements a),
    (select jsonb_agg(to_jsonb(e) order by e.id) from private.outbox_events e),
    (select jsonb_agg(to_jsonb(e) order by e.id) from audit.audit_events e),
    (select count(*) from private.notification_jobs))::text,'UTF8')),'hex');`);
  const beforeReads = footprint();
  const first = page(selected);
  const second = page(selected, first.nextKey);
  const third = page(selected, second.nextKey);
  assert.deepEqual([first, second, third].map((result) => result.events.length), [15, 15, 1]);
  assert.deepEqual([first, second, third].map((result) => result.total), [31, 31, 31]);
  assert.deepEqual(first.nextAction, expectedPriority);
  assert.equal(first.nextKey, first.events.at(-1).eventKey);
  assert.equal(second.nextKey, second.events.at(-1).eventKey);
  assert.equal(third.nextKey, null);
  assert.deepEqual(new Set([first.nextKey, second.events[0].eventKey]), new Set([primary.eventKey(15), signedKey]));
  const rows = [first, second, third].flatMap(({ events }) => events);
  assert.deepEqual(rows.slice(0, 14).map(({ eventKey }) => eventKey), Array.from({ length: 14 }, (_, i) => primary.eventKey(29 - i)));
  assert.deepEqual(rows.slice(16, 30).map(({ eventKey }) => eventKey), Array.from({ length: 14 }, (_, i) => primary.eventKey(14 - i)));
  assert.equal(new Set(rows.map(({ eventKey }) => eventKey)).size, 31);
  assert.ok(rows.slice(0, 30).every(({ occurredAt }) => occurredAt.includes(".123456")));
  const old = third.events[0];
  assert.equal(old.eventKey, primary.eventKey(30));
  assert.ok(old.occurredAt.includes(".123455"));
  assert.deepEqual({ ...old, occurredAt: null }, {
    eventKey: primary.eventKey(30), occurredAt: null, kind: "tour", label: "Tour rescheduled", reference: primary.reference, targetId: null,
  });
  assert.deepEqual(page(selected, null, old.eventKey), { ...emptyDetail, event: old });
  const exactSignature = page(selected, null, signedKey).event;
  assert.equal(exactSignature.targetId, agreement);
  assert.equal(exactSignature.label, "A party signed");
  const rendered = JSON.stringify({ first, second, third, exactSignature });
  assert.ok(!rendered.includes(tiedId) && !rendered.includes(privateActivityText));
  assert.ok(rows.every((event) => Object.keys(event).sort().join(",") === "eventKey,kind,label,occurredAt,reference,targetId"));

  assert.deepEqual(page(selected, other.eventKey(1)), invalidCursor);
  assert.deepEqual(page(selected, "0".repeat(64)), invalidCursor);
  assert.deepEqual(page(selected, primary.id(15)), invalidCursor);
  assert.deepEqual(page(selected, null, other.eventKey(1)), emptyDetail);
  assert.deepEqual(page(selected, null, primary.id(30)), emptyDetail);
  assert.throws(() => page(selected, first.nextKey, old.eventKey), /INVALID_RENTAL_ACTIVITY_REQUEST/);
  assert.deepEqual(page(empty, null, null, outsider), { ...emptyDetail, unitId: empty.unitId, total: 0 });
  assert.equal(page(selected, null, old.eventKey, staff).event.eventKey, old.eventKey);
  assert.throws(() => page(sibling, null, other.eventKey(1), staff), /RENTAL_ACTIVITY_UNAVAILABLE/);
  assert.throws(() => page(selected, null, old.eventKey, outsider), /ORGANIZATION_SCOPE_DENIED/);
  const professionalAccess = call(staff, `get_professional_rental_unit_access(${scope(professional)})`);
  assert.equal(professionalAccess.propertyId, propertyId);
  assert.equal(professionalAccess.canManageListing, false);
  const professionalFirst = page(professional, null, null, staff);
  const professionalSecond = page(professional, professionalFirst.nextKey, null, staff);
  assert.deepEqual([professionalFirst, professionalSecond].map(({ events, total }) => [events.length, total]), [[15, 19], [4, 19]]);
  assert.equal(professionalSecond.nextKey, null);
  assert.deepEqual(professionalFirst.nextAction, {
    kind: "application", label: "Review application", reference: applicationReference, targetId: null,
  });
  const professionalRows = [...professionalFirst.events, ...professionalSecond.events];
  assert.equal(new Set(professionalRows.map(({ eventKey }) => eventKey)).size, 19);
  assert.ok(professionalRows.every(({ targetId }) => targetId === null));
  assert.ok(professionalRows.some(({ eventKey, reference }) => eventKey === inquiryKey && reference === inquiryReference));
  assert.ok(professionalRows.some(({ eventKey, reference }) => eventKey === applicationKey && reference === applicationReference));
  assert.ok(professionalRows.some(({ eventKey, label }) => eventKey === canceledTourKey && label === "Tour canceled"));
  const olderProfessionalTour = professionalRows.at(-1);
  assert.equal(olderProfessionalTour.eventKey, professionalTour.eventKey(16));
  const professionalDetail = { ...emptyDetail, unitId: professional.unitId };
  assert.deepEqual(page(professional, null, olderProfessionalTour.eventKey, staff), {
    ...professionalDetail, event: olderProfessionalTour,
  });
  assert.deepEqual(page(professional, siblingTour.eventKey(1), null, staff), { ...professionalDetail, invalidCursor: true });
  const hiddenProfessionalKeys = [siblingTour.eventKey(1), pendingKey, evidenceKey, professionalSignatureKey];
  for (const key of hiddenProfessionalKeys) {
    assert.deepEqual(page(professional, null, key, outsider), professionalDetail);
  }
  const serializedProfessional = JSON.stringify(professionalRows);
  for (const hidden of [...hiddenProfessionalKeys, privateActivityText, professionalSignature, application]) {
    assert.ok(!serializedProfessional.includes(hidden));
  }
  assert.equal(page(professionalSibling, null, null, staff).total, 1);
  assert.throws(() => page(outsideProperty, null, null, staff), /RENTAL_ACTIVITY_UNAVAILABLE/);
  assert.throws(() => page(professional, null, null, owner), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => call(outsider, legacyCall(professional)), /RENTAL_ACTIVITY_UNAVAILABLE/);
  for (const role of ["anon", "service_role"]) {
    for (const rpc of [pageCall(selected), legacyCall(selected)]) {
      assert.throws(() => roleRpc(role, null, rpc), /permission denied/);
    }
  }
  assert.equal(footprint(), beforeReads, "Rental activity reads must leave the source records, audit, outbox and notifications intact.");

  const membershipVersion = run(`select version from public.organization_memberships where id=${professionalMembership};`);
  run(`set role authenticated; set request.jwt.claim.sub=${quote(outsider)}; set request.jwt.claim.aal='aal2';
    select public.revoke_staff_membership(${professionalMembership},${membershipVersion},'Synthetic assignment ended',${operation()});`);
  const afterRevocation = footprint();
  assert.throws(() => page(professional, null, olderProfessionalTour.eventKey, staff), /ORGANIZATION_SCOPE_DENIED|RENTAL_ACTIVITY_UNAVAILABLE/);
  assert.equal(footprint(), afterRevocation);

  run(`update auth.users set email_confirmed_at=null where id=${quote(staff)};`);
  const withoutSignature = page(selected, null, null, staff);
  assert.equal(withoutSignature.total, 30);
  assert.deepEqual(page(selected, signedKey, null, staff), invalidCursor);
  assert.deepEqual(page(selected, null, signedKey, staff), emptyDetail);
  assert.deepEqual(page(selected, null, old.eventKey, staff).event, old);

  console.log(JSON.stringify({ postgres, migrations, boundaryTotals: [15, 16, 31], pageSizes: [15, 15, 1],
    microsecondSeek: true, tiedSourceIdsKeptSeparate: true, exactOlderEventRecovered: true,
    staleAndForeignKeysRejected: true, professionalPageSizes: [15, 4], professionalCancelledTourRetained: true,
    professionalUnverifiedEvidenceAndSigningHidden: true,
    professionalForeignScopeAndRevocationDenied: true, legacyProfessionalTimelineDenied: true, legacyPreviewPreserved: true,
    sanitizedEventProjection: true, readSideEffects: false }));
});
