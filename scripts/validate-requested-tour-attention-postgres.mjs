import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

await withLocalPostgres(async ({ psql, postgres }) => {
  const database = "crecy_requested_tour_attention";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, command, org, primaryProperty, separateProperty, admin, predecessor, successor, resident } =
    prepareMaintenancePostgresFixture(psql, database);
  const primaryUnit = sql(`select id from public.units where organization_id=${org} and property_id=${quote(primaryProperty)};`);
  const otherUnit = command(admin, `create_unit(${org},${quote(separateProperty)},null,'202','Apartment',1,1,700,${quote(randomUUID())})`).unitId;

  function listing(propertyId, unitId, published = false) {
    const id = quote(randomUUID());
    sql(`insert into public.rental_listings(id,organization_id,property_id,unit_id,title,summary,rent_amount_minor,currency_code,
      available_on,country_code,status,published_at) values(${id},${org},${quote(propertyId)},${quote(unitId)},'Fixture listing',
      'Synthetic rental for tour attention qualification.',120000,'USD',current_date,'US',
      ${published ? "'published',now()" : "'draft',null"});`);
    return { id, propertyId, unitId };
  }

  const primary = listing(primaryProperty, primaryUnit);
  const separate = listing(separateProperty, otherUnit);

  function tour(scope, status, canceled = false, { elapsed = false, changePending = false } = {}) {
    const id = randomUUID();
    const reference = "TOUR-" + id.replaceAll("-", "").slice(0, 12).toUpperCase();
    const confirmed = status === "confirmed";
    const verified = status !== "pending_verification";
    const start = elapsed ? "now()-interval '1 day'" : "now()+interval '1 day'";
    sql(`insert into public.rental_tour_requests(id,public_reference,organization_id,listing_id,property_id,unit_id,first_name,last_name,
        email,property_time_zone,status,verified_at,confirmed_preference_position,confirmed_start_at,confirmed_end_at,confirmed_at,
        confirmed_meeting_location,created_at,updated_at,cancelled_at,renter_change_pending)
      values(${quote(id)},${quote(reference)},${org},${scope.id},${quote(scope.propertyId)},${quote(scope.unitId)},'Synthetic','Prospect',
        ${quote(id + "@example.invalid")},'America/New_York',${quote(status)},${verified ? "now()-interval '60 days'" : "null"},
        ${confirmed ? `0,${start},${start}+interval '30 minutes',now()-interval '59 days','Fixture meeting point'` : "null,null,null,null,null"},
        now()-interval '61 days',now()-interval '59 days',${canceled ? "now()-interval '30 days'" : "null"},${changePending});`);
    return { id, reference };
  }

  function message(item, author, hoursAgo) {
    sql(`insert into private.rental_prospect_messages(organization_id,case_kind,case_id,author_key,body,operation_id,created_at)
      values(${org},'tour',${quote(item.id)},${quote(author)},'Synthetic reply',${quote(randomUUID())},now()-make_interval(hours=>${hoursAgo}));`);
  }

  const unverified = tour(primary, "pending_verification");
  const newRequest = tour(primary, "requested");
  const requestedWithOperatorReply = tour(primary, "requested");
  message(requestedWithOperatorReply, admin.id, 1);
  const canceled = tour(primary, "requested", true);
  const other = tour(separate, "requested");
  const confirmedNoReply = tour(primary, "confirmed");
  const renterReply = tour(primary, "confirmed");
  message(renterReply, admin.id, 2);
  message(renterReply, "renter", 1);
  const answered = tour(primary, "confirmed");
  message(answered, "renter", 2);
  message(answered, admin.id, 1);
  const confirmedWithFollowUp = tour(primary, "confirmed");
  command(admin, `record_operational_follow_up(${org},'tour',${quote(confirmedWithFollowUp.id)},0,${quote(randomUUID())},null,null,'resident')`);

  const queue = (who, anchor) => command(who, anchor
    ? `get_operational_attention_page(${org},null,'tour',${quote(anchor.id)})`
    : `get_operational_attention_page(${org})`);
  const effects = () => sql(`select jsonb_build_object('audits',(select count(*) from audit.audit_events where organization_id=${org}),
    'events',(select count(*) from private.outbox_events where organization_id=${org}),
    'notifications',(select count(*) from private.notification_jobs where organization_id=${org}),
    'messages',(select count(*) from private.rental_prospect_messages where organization_id=${org}),
    'assignments',(select count(*) from private.operational_follow_ups where organization_id=${org}));`);
  const before = effects();
  const ownerFeed = queue(admin);
  const scoped = queue(predecessor);
  const remote = queue(successor);
  const expected = [newRequest, requestedWithOperatorReply, renterReply, confirmedWithFollowUp];
  const tourIds = ({ items }) => items.filter(({ kind }) => kind === "tour").map(({ resourceId }) => resourceId).sort();
  assert.deepEqual(tourIds(ownerFeed), [...expected, other].map(({ id }) => id).sort());
  assert.deepEqual(tourIds(scoped), expected.map(({ id }) => id).sort());
  assert.deepEqual(tourIds(remote), [other.id]);
  for (const excluded of [unverified, canceled, confirmedNoReply, answered]) assert.ok(!tourIds(ownerFeed).includes(excluded.id));
  for (const page of [ownerFeed, scoped, remote]) assert.equal(page.items.length, page.count);
  assert.deepEqual(scoped.items.find(({ resourceId }) => resourceId === newRequest.id), {
    kind: "tour", resourceId: newRequest.id, requestId: null, label: newRequest.reference, unitId: primaryUnit,
    propertyName: "Handoff fixture primary", assigneeLabel: null, dueOn: null, waitingReason: null, overdue: false,
  });
  assert.throws(() => queue(resident), /ORGANIZATION_SCOPE_DENIED/);
  assert.equal(effects(), before);

  const scheduleUnit = command(admin, `create_unit(${org},${quote(primaryProperty)},null,'103','Apartment',1,1,750,${quote(randomUUID())})`).unitId;
  const scheduleListing = listing(primaryProperty, scheduleUnit, true);
  const changing = tour(scheduleListing, "requested");
  const elapsed = tour(scheduleListing, "confirmed", false, { elapsed: true, changePending: true });
  const localDay = sql("select to_char((now() at time zone 'America/New_York')::date + 3,'YYYY-MM-DD');");
  const originalLocal = `${localDay}T11:00`;
  sql(`insert into public.rental_tour_preferences(organization_id,tour_request_id,position,local_start,starts_at,ends_at)
    select ${org},${quote(changing.id)},0,${quote(originalLocal)}::timestamp,
      ${quote(originalLocal)}::timestamp at time zone 'America/New_York',
      (${quote(originalLocal)}::timestamp at time zone 'America/New_York') + interval '30 minutes';`);
  const confirm = (version, position) => command(predecessor, `confirm_rental_tour(${org},${quote(changing.id)},
    ${version},${position},'Fixture meeting point',${quote(randomUUID())})`);
  const original = confirm(1, 0);
  const initial = queue(predecessor);
  assert.equal(initial.count, scoped.count);
  assert.ok(!tourIds(initial).includes(elapsed.id));

  const service = (call) => JSON.parse(sql(`set role service_role; select to_json(public.${call});`) || "null");
  const challengeJob = service(`recover_rental_conversation(${quote(changing.reference)},
    ${quote(changing.id + "@example.invalid")},${quote("a".repeat(64))})`);
  assert.ok(challengeJob);
  const token = sql(`select payload->>'conversationToken' from private.notification_jobs where organization_id=${org}
    and id=${quote(challengeJob)};`);
  const redeemed = service(`redeem_rental_conversation(${quote(token)})`);
  assert.equal(redeemed.reference, changing.reference);
  const readRenter = () => service(`manage_rental_prospect_tour(${quote(redeemed.session)},${quote(changing.reference)})`);
  const alternatives = [`${localDay}T15:00`, `${localDay}T17:00`];
  const change = service(`manage_rental_prospect_tour(${quote(redeemed.session)},${quote(changing.reference)},'reschedule',
    ${original.version},${quote(randomUUID())},${quote(JSON.stringify(alternatives))}::jsonb)`);
  assert.equal(change.changePending, true);
  assert.equal(change.confirmedStartAt, original.confirmedStartAt);
  assert.equal(change.preferences.length, 2);
  assert.equal(queue(predecessor).count, initial.count + 1);

  const reply = command(predecessor, `manage_rental_conversation(${org},'tour',${quote(changing.id)},
    'Thanks. I will check those times.',${quote(randomUUID())})`);
  assert.equal(reply.messages.at(-1).author, "landlord");
  assert.deepEqual(readRenter(), change);

  const acknowledgedEffects = effects();
  const waitingForTime = queue(predecessor);
  const exactWaiting = waitingForTime.items.filter(({ resourceId }) => resourceId === changing.id);
  assert.equal(waitingForTime.count, initial.count + 1);
  assert.equal(exactWaiting.length, 1);
  assert.deepEqual(exactWaiting[0], {
    kind: "tour", resourceId: changing.id, requestId: null, label: changing.reference, unitId: scheduleUnit,
    propertyName: "Handoff fixture primary", assigneeLabel: null, dueOn: null, waitingReason: null, overdue: false,
  });
  const position = waitingForTime.items.indexOf(exactWaiting[0]);
  const continuation = queue(predecessor, changing);
  assert.equal(continuation.count, waitingForTime.count);
  assert.deepEqual(continuation.items, waitingForTime.items.slice(position + 1));
  assert.ok(!tourIds(waitingForTime).includes(elapsed.id));
  assert.ok(!tourIds(queue(successor)).includes(changing.id));
  assert.throws(() => queue(successor, changing), /INVALID_ATTENTION_CURSOR/);
  assert.equal(command(predecessor, `get_operational_follow_up(${org},'tour',${quote(changing.id)})`).revision, 0);
  assert.throws(() => command(successor, `get_operational_follow_up(${org},'tour',${quote(changing.id)})`), /FOLLOW_UP_NOT_FOUND/);
  assert.equal(effects(), acknowledgedEffects);

  const nextPosition = sql(`select position from public.rental_tour_preferences where organization_id=${org}
    and tour_request_id=${quote(changing.id)} and starts_at=${quote(change.preferences[0])}::timestamptz;`);
  assert.equal(nextPosition, "1");
  const replacement = confirm(change.version, nextPosition);
  assert.equal(replacement.confirmedStartAt, change.preferences[0]);
  assert.equal(readRenter().changePending, false);
  const replacementEffects = effects();
  assert.deepEqual(queue(predecessor), initial);
  assert.throws(() => queue(predecessor, changing), /INVALID_ATTENTION_CURSOR/);
  assert.equal(effects(), replacementEffects);

  console.log(JSON.stringify({ postgres, migrations, oldVerifiedRequestRecovered: true, requestedAfterOperatorReply: true,
    unverifiedAndCanceledExcluded: true, confirmedReplyAndRecordedFollowUpPreserved: true,
    confirmedChangeAfterOperatorReply: exactWaiting.length, acknowledgedCount: waitingForTime.count, replacedCount: initial.count,
    originalAppointmentHeld: true, elapsedChangeExcluded: true, exactScopedCursor: true, replacementRetiredAttention: true,
    organizationAndPropertyScope: true, noDerivedDeadlineOrAssignment: true, readSideEffects: false }));
});
