import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const filterMigration = "20261215035200_filter_operational_attention.sql";
const localAhead = "Pacific/Kiritimati";
const localBehind = "Etc/GMT+12";

function seedAttention(psql, database) {
  const fixture = prepareMaintenancePostgresFixture(psql, database);
  const { sql, command, org, primaryProperty, separateProperty, admin, episode } = fixture;
  const ahead = psql(database, `select id from public.units where organization_id=${org} and property_id=${quote(primaryProperty)}`);
  const behind = command(admin, `create_unit(${org},${quote(separateProperty)},null,'202','Apartment',1,1,700,${quote(randomUUID())})`).unitId;
  sql(`update public.properties set time_zone=case id when ${quote(primaryProperty)} then ${quote(localAhead)} else ${quote(localBehind)} end
    where organization_id=${org} and id in (${quote(primaryProperty)},${quote(separateProperty)});`);

  const { past, boundary, future } = JSON.parse(sql(`select jsonb_build_object(
    'past',behind-1,'boundary',behind,'future',ahead+1)
    from (select (now() at time zone ${quote(localBehind)})::date behind,(now() at time zone ${quote(localAhead)})::date ahead) days;`));
  function listing(property, unit, zone) {
    const id = quote(randomUUID());
    sql(`insert into public.rental_listings(id,organization_id,property_id,unit_id,title,rent_amount_minor,currency_code,available_on,country_code)
      values(${id},${org},${quote(property)},${quote(unit)},'Synthetic follow-up listing',120000,'USD',current_date,'US');`);
    return { id, property, unit, zone };
  }
  const primary = listing(primaryProperty, ahead, localAhead);
  const sibling = listing(separateProperty, behind, localBehind);

  function tours(scope, count, { due = null, waiting = null, canceled = false } = {}) {
    const ids = Array.from({ length: count }, () => randomUUID()).sort();
    sql(`insert into public.rental_tour_requests(id,public_reference,organization_id,listing_id,property_id,unit_id,
        first_name,last_name,email,property_time_zone,status,verified_at,cancelled_at)
      values ${ids.map((id) => `(${quote(id)},${quote(`TOUR-${id.replaceAll("-", "").slice(0, 12).toUpperCase()}`)},
        ${org},${scope.id},${quote(scope.property)},${quote(scope.unit)},'Synthetic','Prospect',${quote(`${id}@example.invalid`)},
        ${quote(scope.zone)},'requested',now(),${canceled ? "now()" : "null"})`).join(",")};`);
    if (due || waiting) sql(`insert into private.operational_follow_ups(organization_id,tour_id,due_on,waiting_reason)
      values ${ids.map((id) => `(${org},${quote(id)},${due ? quote(due) : "null"},${waiting ? quote(waiting) : "null"})`).join(",")};`);
    return ids;
  }

  const shared = tours(primary, 32, { due: past, waiting: "vendor" });
  const [waitingOnly] = tours(primary, 1, { due: future, waiting: "resident" });
  const [propertyOverdue] = tours(primary, 1, { due: boundary });
  const [undated] = tours(primary, 1);
  const [archive] = tours(primary, 1, { due: past, waiting: "owner", canceled: true });
  const [otherWaiting] = tours(sibling, 1, { due: boundary, waiting: "staff" });
  const pastAppointment = randomUUID();
  sql(`insert into private.tenancy_condition_inspection_appointments(id,organization_id,tenancy_id,purpose,scheduled_local,
      time_zone,starts_at,status,version)
    values(${quote(pastAppointment)},${org},${quote(episode.tenancyId)},'periodic',
      (now()-interval '1 hour') at time zone ${quote(localAhead)},${quote(localAhead)},now()-interval '1 hour','scheduled',1);`);
  return { ...fixture, primaryUnit: ahead, shared, waitingOnly, propertyOverdue, undated, archive, otherWaiting, pastAppointment, boundary };
}

await withLocalPostgres(({ psql, postgres }) => {
  const database = "crecy_filtered_attention";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { command, sql, org, admin, resident, predecessor, successor, primaryUnit, shared, waitingOnly, propertyOverdue,
    undated, archive, otherWaiting, pastAppointment, boundary } = seedAttention(psql, database);

  const position = ({ dueOn, kind, resourceId }) => `${dueOn ? `${quote(dueOn)}::date` : "null"},${quote(kind)},${quote(resourceId)}`;
  const legacy = (who, after) => command(who, `get_operational_attention_page(${org}${after ? `,${position(after)}` : ""})`);
  const read = (who, filter, after, cursorFilter = filter) => command(who, `get_filtered_operational_attention_page(${org},${quote(filter)}
    ${after ? `,${position(after)},${cursorFilter ? quote(cursorFilter) : "null"}` : ""})`);
  const snapshot = () => sql(`select jsonb_build_object(
    'followUps',(select jsonb_agg(to_jsonb(f) order by f.id) from private.operational_follow_ups f where f.organization_id=${org}),
    'appointments',(select jsonb_agg(to_jsonb(a) order by a.id) from private.tenancy_condition_inspection_appointments a where a.organization_id=${org}),
    'tours',(select jsonb_agg(to_jsonb(t) order by t.id) from public.rental_tour_requests t where t.organization_id=${org}),
    'audit',(select count(*) from audit.audit_events where organization_id=${org}),
    'outbox',(select count(*) from private.outbox_events where organization_id=${org}),
    'notifications',(select count(*) from private.notification_jobs where organization_id=${org}),
    'receipts',(select count(*) from private.idempotency_records where organization_id=${org}));`);
  const before = snapshot();
  const ids = (page) => page.items.map(({ resourceId }) => resourceId);
  const old = legacy(predecessor);
  const oldTail = legacy(predecessor, old.items.at(-1));
  assert.deepEqual(read(predecessor, "all"), old);
  assert.deepEqual(read(predecessor, "all", old.items.at(-1)), oldTail);
  assert.deepEqual(read(admin, "all"), legacy(admin));
  const allIds = [...ids(old), ...ids(oldTail)];
  assert.ok(!allIds.includes(otherWaiting) && !allIds.includes(archive));
  assert.deepEqual(oldTail.items.find(({ resourceId }) => resourceId === undated), {
    kind: "tour", resourceId: undated, requestId: null, label: `TOUR-${undated.replaceAll("-", "").slice(0, 12).toUpperCase()}`,
    unitId: primaryUnit,
    propertyName: "Handoff fixture primary", assigneeLabel: null, dueOn: null, waitingReason: null, overdue: false,
  });

  const waiting = read(predecessor, "waiting");
  assert.equal(waiting.count, 33);
  assert.equal(waiting.hasMore, true);
  assert.deepEqual(ids(waiting), shared.slice(0, 30));
  const waitingLast = waiting.items.at(-1);
  const waitingTail = read(predecessor, "waiting", waitingLast);
  assert.equal(waitingTail.count, 33);
  assert.equal(waitingTail.hasMore, false);
  assert.deepEqual(ids(waitingTail), [...shared.slice(30), waitingOnly]);
  assert.ok([...waiting.items, ...waitingTail.items].every(({ waitingReason }) => waitingReason !== null));

  const overdue = read(predecessor, "overdue");
  assert.equal(overdue.count, 34);
  assert.equal(overdue.items.length, 30);
  assert.equal(overdue.hasMore, true);
  const overdueTail = read(predecessor, "overdue", overdue.items.at(-1));
  assert.equal(overdueTail.count, 34);
  assert.equal(overdueTail.hasMore, false);
  const allOverdue = [...overdue.items, ...overdueTail.items];
  assert.deepEqual(allOverdue.map(({ resourceId }) => resourceId).sort(), [...shared, propertyOverdue, pastAppointment].sort());
  assert.ok(allOverdue.every((item) => item.overdue));
  assert.equal(allOverdue.find(({ resourceId }) => resourceId === pastAppointment)?.kind, "inspection_appointment");
  assert.equal(allOverdue.find(({ resourceId }) => resourceId === propertyOverdue)?.dueOn, boundary);
  assert.equal(read(successor, "overdue").count, 0);
  assert.deepEqual(ids(read(successor, "waiting")), [otherWaiting]);
  assert.equal(read(admin, "waiting").count, 34);

  assert.throws(() => read(predecessor, "overdue", waitingLast, "waiting"), /INVALID_ATTENTION_CURSOR/);
  assert.throws(() => read(predecessor, "waiting", waitingLast, null), /INVALID_ATTENTION_CURSOR/);
  assert.throws(() => read(predecessor, "waiting", { ...waitingLast, dueOn: boundary }), /INVALID_ATTENTION_CURSOR/);
  assert.throws(() => read(predecessor, "waiting", { kind: "tour", resourceId: propertyOverdue, dueOn: boundary }), /INVALID_ATTENTION_CURSOR/);
  assert.throws(() => read(successor, "waiting", waitingLast), /INVALID_ATTENTION_CURSOR/);
  assert.throws(() => legacy(successor, waitingLast), /INVALID_ATTENTION_CURSOR/);
  assert.throws(() => command(predecessor, `get_filtered_operational_attention_page(${org},'waiting',null,null,null,'waiting')`), /INVALID_ATTENTION_CURSOR/);
  assert.throws(() => read(predecessor, "unsupported"), /INVALID_ATTENTION_FILTER/);
  assert.throws(() => read(resident, "waiting"), /ORGANIZATION_SCOPE_DENIED/);
  assert.equal(snapshot(), before);
  assert.deepEqual(JSON.parse(sql(`select jsonb_build_object(
    'legacy',has_function_privilege('authenticated','public.get_operational_attention_page(uuid,date,text,uuid)','execute'),
    'filtered',has_function_privilege('authenticated','public.get_filtered_operational_attention_page(uuid,text,date,text,uuid,text)','execute'),
    'anon',has_function_privilege('anon','public.get_filtered_operational_attention_page(uuid,text,date,text,uuid,text)','execute'),
    'service',has_function_privilege('service_role','public.get_filtered_operational_attention_page(uuid,text,date,text,uuid,text)','execute'),
    'private',has_function_privilege('authenticated','private.read_operational_attention_page(uuid,text,date,text,uuid,text)','execute'));`)),
  { legacy: true, filtered: true, anon: false, service: false, private: false });

  console.log(JSON.stringify({ postgres, migrations, migration: filterMigration, legacyAndAllMatch: true,
    waiting: { count: waiting.count, pages: [waiting.items.length, waitingTail.items.length] },
    overdue: { count: overdue.count, pages: [overdue.items.length, overdueTail.items.length] },
    existingInspectionInstant: true, propertyLocalDueDay: true, undatedUnassignedVisible: true,
    scopedFilterAndCurrentCursor: true, readSideEffects: false }));
});
