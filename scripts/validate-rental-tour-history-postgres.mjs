import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

await withLocalPostgres(({ psql, postgres }) => {
  const database = "crecy_tour_history";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const first = prepareMaintenancePostgresFixture(psql, database);
  const { sql, actor, command, org, predecessor, successor, primaryProperty, separateProperty, resident } = first;
  const identity = (label) => ({ id: randomUUID(), email: `${label}@tour-history-fixture.invalid` });
  const identities = Array.from({ length: 6 }, (_, i) => identity(`foreign-${i}`));
  sql(`insert into auth.users(id,email,email_confirmed_at) values ${identities
    .map((person) => `(${quote(person.id)},${quote(person.email)},now())`).join(",")};`);
  const foreign = prepareMaintenancePostgresFixture(psql, database, identities);

  function unit(fixture, propertyId, code) {
    const { unitId } = fixture.command(fixture.admin, `create_unit(${fixture.org},${quote(propertyId)},null,
      ${quote(code)},'Apartment',1,1,750,${quote(randomUUID())})`);
    const listingId = randomUUID();
    sql(`insert into public.rental_listings(id,organization_id,property_id,unit_id,title,summary,rent_amount_minor,
      currency_code,available_on,country_code) values(${quote(listingId)},${fixture.org},${quote(propertyId)},
      ${quote(unitId)},'Synthetic tour rental','Tour history page fixture',120000,'USD',current_date,'US');`);
    return { org: fixture.org, unitId, propertyId, listingId };
  }

  const selected = unit(first, primaryProperty, "HIST");
  const sibling = unit(first, primaryProperty, "SIBLING");
  const otherProperty = unit(first, separateProperty, "OTHER");
  const otherWorkspace = unit(foreign, foreign.primaryProperty, "FOREIGN");
  const asOf = "2026-12-12T18:00:00.000Z";
  const late = "2026-12-12T18:00:01.000Z";
  const tie = "2026-11-01T18:00:00.123456Z";
  const oldest = "2026-11-01T18:00:00.123455Z";
  const end = `${quote(asOf)}::timestamptz`;

  function seed(scope, group, firstId, size, status, ends, { canceled = false, pending = false, firstIsOlder = false } = {}) {
    const duration = ends ? `${ends},${ends}-interval '30 minutes'` : "null,null";
    const verified = status !== "pending_verification";
    sql(`insert into public.rental_tour_requests(id,public_reference,organization_id,listing_id,property_id,unit_id,
        first_name,last_name,email,property_time_zone,status,verified_at,confirmed_end_at,confirmed_start_at,
        confirmed_preference_position,confirmed_at,confirmed_meeting_location,renter_change_pending,cancelled_at,created_at)
      select ('fa000000-0000-4000-8000-'||lpad(to_hex(i),12,'0'))::uuid,'TOUR-'||upper(lpad(to_hex(i),12,'0')),
        ${scope.org},${quote(scope.listingId)},${quote(scope.propertyId)},${quote(scope.unitId)},'Synthetic',${quote(group)},
        i||'@tour-history-fixture.invalid','America/New_York',${quote(status)},${verified ? "'2026-11-02T18:00:00Z'" : "null"},
        ${duration},${ends ? "0,'2026-11-03T18:00:00Z','Private fixture entrance'" : "null,null,null"},
        ${pending},${canceled ? `${end}-interval '10 days'` : "null"},
        case when i=${firstId} and ${firstIsOlder} then ${quote(oldest)}::timestamptz else ${quote(tie)}::timestamptz end
      from generate_series(${firstId},${firstId + size - 1}) i;`);
    return {
      id: `fa000000-0000-4000-8000-${firstId.toString(16).padStart(12, "0")}`,
      reference: `TOUR-${firstId.toString(16).toUpperCase().padStart(12, "0")}`,
    };
  }

  const olderRequest = seed(selected, "Requested", 1, 90, "requested", null, { firstIsOlder: true });
  seed(selected, "Requested", 92, 15, "requested", null);
  const olderEnded = seed(selected, "Elapsed", 400, 111, "confirmed", `${end}-make_interval(hours=>i)`, { firstIsOlder: true });
  seed(selected, "Future", 600, 3, "confirmed", `${end}+make_interval(hours=>i-599)`);
  const aging = seed(selected, "Live", 91, 1, "confirmed", `${quote(late)}::timestamptz`);
  const openChange = seed(selected, "Unresolved", 610, 1, "confirmed", `${end}-interval '2 days'`, { pending: true });
  const canceled = seed(selected, "Canceled", 620, 2, "requested", null, { canceled: true });
  const unverified = seed(selected, "Unverified", 630, 1, "pending_verification", null);
  const otherUnit = seed(sibling, "Other unit", 700, 1, "requested", null);
  const otherPropertyTour = seed(otherProperty, "Other property", 710, 1, "requested", null);
  const foreignTour = seed(otherWorkspace, "Other workspace", 720, 1, "requested", null);

  const scopeWhere = (scope) => `organization_id=${scope.org} and unit_id=${quote(scope.unitId)}
    and status in ('requested','confirmed')`;
  const query = (who, statement) => JSON.parse(actor(who, statement) || "null");
  const detail = (who, scope, reference) => query(who, `select to_jsonb(t) from public.rental_tour_requests t
    where ${scopeWhere(scope)} and public_reference=${quote(reference)};`);
  const page = (who, scope, view, cursor = null, at = asOf) => {
    const instant = `${quote(at)}::timestamptz`;
    const inView = view === "open"
      ? `cancelled_at is null and (status='requested' or confirmed_end_at>${instant} or renter_change_pending)`
      : `(cancelled_at is not null or (status='confirmed' and confirmed_end_at<=${instant} and not renter_change_pending))`;
    const scoped = `${scopeWhere(scope)} and ${inView}`;
    const anchor = cursor ? query(who, `select jsonb_build_object('id',id,'createdAt',created_at)
      from public.rental_tour_requests where ${scoped} and id=${quote(cursor)};`) : null;
    if (cursor && !anchor) return null;
    const seek = anchor ? `and (created_at,id)<(${quote(anchor.createdAt)}::timestamptz,${quote(anchor.id)}::uuid)` : "";
    const result = query(who, `select jsonb_build_object(
      'total',(select count(*) from public.rental_tour_requests where ${scoped}),
      'items',coalesce((select jsonb_agg(to_jsonb(t) order by t.created_at desc,t.id desc)
        from (select id,created_at from public.rental_tour_requests where ${scoped} ${seek}
          order by created_at desc,id desc limit 21) t),'[]'::jsonb));`);
    return { total: result.total, rows: result.items.slice(0, 20), nextId: result.items.length > 20 ? result.items[19].id : null };
  };
  const effects = () => sql(`select jsonb_build_object(
    'tours',(select count(*) from public.rental_tour_requests),
    'audits',(select count(*) from audit.audit_events),
    'outbox',(select count(*) from private.outbox_events),
    'mailJobs',(select count(*) from private.notification_jobs));`);
  const before = effects();
  assert.equal(command(predecessor, `get_professional_rental_unit_access(${org},${quote(selected.unitId)})`).propertyId, primaryProperty);
  assert.throws(() => command(successor, `get_professional_rental_unit_access(${org},${quote(selected.unitId)})`), /PROFESSIONAL_RENTAL_UNAVAILABLE/);

  function enumerate(view, total, expectedLengths, last) {
    const seen = [];
    const lengths = [];
    let cursor = null;
    do {
      const slice = page(predecessor, selected, view, cursor);
      assert.equal(slice.total, total);
      seen.push(...slice.rows.map(({ id }) => id));
      lengths.push(slice.rows.length);
      cursor = slice.nextId;
    } while (cursor && seen.length <= total);
    assert.equal(cursor, null);
    assert.equal(seen.length, total);
    assert.equal(new Set(seen).size, total);
    assert.deepEqual(lengths, expectedLengths);
    assert.equal(seen.at(-1), last.id);
    return { seen, lengths };
  }
  const current = enumerate("open", 110, [20, 20, 20, 20, 20, 10], olderRequest);
  const history = enumerate("history", 113, [20, 20, 20, 20, 20, 13], olderEnded);
  assert.ok(current.seen.includes(openChange.id));
  assert.ok(current.seen.includes(aging.id));
  assert.ok(!history.seen.includes(openChange.id));
  assert.ok(history.seen.includes(canceled.id));
  assert.ok(!current.seen.some((id) => history.seen.includes(id)));
  assert.equal(detail(predecessor, selected, olderEnded.reference).status, "confirmed");
  assert.ok(detail(predecessor, selected, canceled.reference).cancelled_at);
  assert.equal(detail(predecessor, selected, unverified.reference), null);
  assert.equal(page(predecessor, selected, "open", olderEnded.id), null);
  for (const scopedOut of [otherUnit, otherPropertyTour, foreignTour]) {
    assert.equal(page(predecessor, selected, "open", scopedOut.id), null);
    assert.equal(detail(predecessor, selected, scopedOut.reference), null);
  }
  for (const denied of [successor, resident, foreign.admin]) {
    assert.equal(page(denied, selected, "history").total, 0);
    assert.equal(detail(denied, selected, olderEnded.reference), null);
  }
  assert.equal(detail(predecessor, sibling, otherUnit.reference).id, otherUnit.id);
  assert.equal(detail(successor, otherProperty, otherPropertyTour.reference).id, otherPropertyTour.id);
  assert.equal(detail(foreign.admin, otherWorkspace, foreignTour.reference).id, foreignTour.id);
  assert.equal(page(predecessor, selected, "open").nextId, aging.id);
  assert.ok(page(predecessor, selected, "open", aging.id));
  assert.equal(page(predecessor, selected, "open", aging.id, late), null);
  assert.ok(page(predecessor, selected, "history", aging.id, late));
  assert.equal(page(predecessor, selected, "open", null, late).total, 109);
  assert.equal(page(predecessor, selected, "history", null, late).total, 114);
  assert.equal(detail(predecessor, selected, aging.reference).status, "confirmed");
  assert.equal(effects(), before);

  console.log(JSON.stringify({ postgres, migrations, current: current.lengths, history: history.lengths,
    authoritativeTotals: { current: 110, history: 113, afterWindow: { current: 109, history: 114 } },
    exactHistoricalDetails: true, unresolvedChangeRetained: true, elapsedCursorInvalidated: true, verifiedOnlyAndScoped: true,
    readSideEffects: false }));
});
