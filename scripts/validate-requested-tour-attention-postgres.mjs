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

  function listing(propertyId, unitId) {
    const id = quote(randomUUID());
    sql(`insert into public.rental_listings(id,organization_id,property_id,unit_id,title,summary,rent_amount_minor,currency_code,
      available_on,country_code) values(${id},${org},${quote(propertyId)},${quote(unitId)},'Fixture listing',
      'Synthetic rental for tour attention qualification.',120000,'USD',current_date,'US');`);
    return { id, propertyId, unitId };
  }

  const primary = listing(primaryProperty, primaryUnit);
  const separate = listing(separateProperty, otherUnit);

  function tour(scope, status, canceled = false) {
    const id = randomUUID();
    const reference = "TOUR-" + id.replaceAll("-", "").slice(0, 12).toUpperCase();
    const confirmed = status === "confirmed";
    const verified = status !== "pending_verification";
    sql(`insert into public.rental_tour_requests(id,public_reference,organization_id,listing_id,property_id,unit_id,first_name,last_name,
        email,property_time_zone,status,verified_at,confirmed_preference_position,confirmed_start_at,confirmed_end_at,confirmed_at,
        confirmed_meeting_location,created_at,updated_at,cancelled_at)
      values(${quote(id)},${quote(reference)},${org},${scope.id},${quote(scope.propertyId)},${quote(scope.unitId)},'Synthetic','Prospect',
        ${quote(id + "@example.invalid")},'America/New_York',${quote(status)},${verified ? "now()-interval '60 days'" : "null"},
        ${confirmed ? "0,now()+interval '1 day',now()+interval '1 day'+interval '30 minutes',now()-interval '59 days','Fixture meeting point'" : "null,null,null,null,null"},
        now()-interval '61 days',now()-interval '59 days',${canceled ? "now()-interval '30 days'" : "null"});`);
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

  const queue = (who) => command(who, `get_operational_attention_page(${org})`);
  const effects = () => sql(`select jsonb_build_object('audits',(select count(*) from audit.audit_events where organization_id=${org}),
    'events',(select count(*) from private.outbox_events where organization_id=${org}),
    'notifications',(select count(*) from private.notification_jobs where organization_id=${org}),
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
  console.log(JSON.stringify({ postgres, migrations, oldVerifiedRequestRecovered: true, requestedAfterOperatorReply: true,
    unverifiedAndCanceledExcluded: true, confirmedReplyAndRecordedFollowUpPreserved: true,
    organizationAndPropertyScope: true, noDerivedDeadlineOrAssignment: true, readSideEffects: false }));
});
