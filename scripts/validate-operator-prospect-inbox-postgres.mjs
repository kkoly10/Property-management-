import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_operator_prospect_inbox";
const pageSize = 20;
const timestamp = "2026-12-09T12:00:00.123456+00:00";
const olderTimestamp = "2026-12-09T12:00:00.123455+00:00";

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, actor, command, org, primaryProperty, separateProperty, admin, predecessor, successor, resident, ownerA } =
    prepareMaintenancePostgresFixture(psql, database);
  const primaryUnit = sql(`select id from public.units where organization_id=${org} and property_id=${quote(primaryProperty)};`);
  const addUnit = (property, code) => command(admin, `create_unit(${org},${quote(property)},null,${quote(code)},
    'Apartment',1,1,700,${quote(randomUUID())})`).unitId;
  const siblingUnit = addUnit(primaryProperty, "102");
  const otherUnit = addUnit(separateProperty, "202");

  function listing(workspace, property, unit) {
    const id = quote(randomUUID());
    sql(`insert into public.rental_listings(id,organization_id,property_id,unit_id,title,rent_amount_minor,currency_code,available_on,country_code)
      values(${id},${workspace},${quote(property)},${quote(unit)},'Synthetic prospect inbox',120000,'USD',current_date,'US');`);
    return { workspace, property, unit, id };
  }

  const selected = listing(org, primaryProperty, primaryUnit);
  const sibling = listing(org, primaryProperty, siblingUnit);
  const other = listing(org, separateProperty, otherUnit);

  function seedInquiries(scope, prefix, n, status) {
    const verifiedAt = status === "pending_verification" ? "null" : "created.at";
    const closedAt = status === "closed" ? "created.at" : "null";
    sql(`insert into public.rental_inquiries(organization_id,listing_id,property_id,unit_id,public_reference,
      first_name,last_name,email,question,status,verified_at,closed_at,created_at)
      select ${scope.workspace},${scope.id},${quote(scope.property)},${quote(scope.unit)},
        'INQ-'||${quote(prefix)}||lpad(upper(to_hex(n)),8,'0'),'Synthetic','Prospect',
        'synthetic-'||${quote(prefix)}||'-'||n||'@example.invalid','Is the fixture rental available?',
        ${quote(status)},${verifiedAt},${closedAt},created.at
      from generate_series(1,${n}) s(n)
      cross join lateral (select case when n=${n} then ${quote(olderTimestamp)}::timestamptz
        else ${quote(timestamp)}::timestamptz end as at) created;`);
  }

  seedInquiries(selected, "1000", 113, "open");
  seedInquiries(selected, "2000", 23, "closed");
  seedInquiries(selected, "3000", 3, "pending_verification");
  seedInquiries(sibling, "4000", 1, "open");
  seedInquiries(other, "5000", 1, "open");

  const secondOrg = quote(JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(
    ${quote(admin.id)},'Other prospect workspace',${quote(`prospect-other-${admin.id.slice(0, 8)}`)},'property_manager','US',
    'en-US','America/New_York','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${quote(randomUUID())});`)).organizationId);
  const secondBook = command(admin, `create_operating_entity_and_book(${secondOrg},'Other prospect fixture LLC','Other prospect entity',
    'US','company','USD','Other prospect book',${quote(randomUUID())})`);
  const secondProperty = command(admin, `create_property(${secondOrg},${quote(secondBook.operatingEntityId)},${quote(secondBook.accountingBookId)},
    'US_NATIONAL','Other prospect property','multifamily','24 Fixture Street',null,'Richmond','VA','23220','US','America/New_York',${quote(randomUUID())})`).propertyId;
  const secondUnit = command(admin, `create_unit(${secondOrg},${quote(secondProperty)},null,'301','Apartment',1,1,700,${quote(randomUUID())})`).unitId;
  const foreign = listing(secondOrg, secondProperty, secondUnit);
  seedInquiries(foreign, "6000", 1, "open");

  const footprint = () => sql(`select jsonb_build_object(
    'notifications',(select count(*) from private.notification_jobs),
    'messages',(select count(*) from private.rental_prospect_messages),
    'outbox',(select count(*) from private.outbox_events),
    'audits',(select count(*) from audit.audit_events)
  );`);
  const before = footprint();
  const scopeWhere = ({ workspace, unit }) => `organization_id=${workspace} and unit_id=${quote(unit)}`;
  const access = (who, scope) =>
    command(who, `get_professional_rental_unit_access(${scope.workspace},${quote(scope.unit)})`, "aal1");
  const jsonRead = (who, query) => JSON.parse(actor(who, query, "aal1"));
  const total = (who, scope, status) => Number(actor(who, `select count(*) from public.rental_inquiries
    where ${scopeWhere(scope)} and status=${quote(status)};`, "aal1"));
  const byRef = (who, scope, ref) => jsonRead(who, `select coalesce(jsonb_agg(jsonb_build_object('id',id,'status',status)),'[]')
    from public.rental_inquiries where ${scopeWhere(scope)} and status in ('open','closed') and public_reference=${quote(ref)};`);
  const resolveCursor = (who, scope, anchor) => jsonRead(who, `select coalesce(jsonb_agg(jsonb_build_object('id',id,'at',created_at)),'[]')
    from public.rental_inquiries where ${scopeWhere(scope)} and status in ('open','closed') and id=${quote(anchor)};`);

  function page(who, scope, status, after) {
    // Same RLS, selected unit, anchor and seek tuple as the application. The JS
    // fixture independently checks the actual PostgREST SDK URL and HEAD request.
    const row = after ? resolveCursor(who, scope, after)[0] : null;
    if (after && !row) return null;
    const seek = row ? `and (created_at,id)<(${quote(row.at)}::timestamptz,${quote(row.id)}::uuid)` : "";
    return jsonRead(who, `select coalesce(jsonb_agg(jsonb_build_object('id',id,'ref',public_reference,'createdAt',created_at)
      order by created_at desc,id desc),'[]') from (
      select id,public_reference,created_at from public.rental_inquiries
      where ${scopeWhere(scope)} and status=${quote(status)} ${seek}
      order by created_at desc,id desc limit ${pageSize + 1}
    ) q;`);
  }

  function proveInbox(status, expectedTotal, expectedSizes) {
    const records = [];
    const pageSizes = [];
    let after = null;
    do {
      const lookahead = page(predecessor, selected, status, after);
      assert.equal(total(predecessor, selected, status), expectedTotal);
      const rows = lookahead.slice(0, pageSize);
      records.push(...rows);
      pageSizes.push(rows.length);
      assert.ok(pageSizes.length <= expectedSizes.length);
      after = lookahead.length > pageSize ? rows.at(-1).id : null;
    } while (after);
    assert.deepEqual(pageSizes, expectedSizes);
    assert.equal(new Set(records.map(({ id }) => id)).size, expectedTotal);
    assert.equal(records.filter(({ createdAt }) => createdAt === timestamp).length, expectedTotal - 1);
    assert.equal(records.at(-1).createdAt, olderTimestamp);
    const beforeSort = records.map(({ createdAt, id }) => `${createdAt}|${id}`);
    assert.deepEqual(beforeSort, beforeSort.slice().sort().reverse());
    return records;
  }

  assert.equal(access(predecessor, selected).propertyId, primaryProperty);
  assert.equal(access(predecessor, sibling).propertyId, primaryProperty);
  assert.throws(() => access(predecessor, other), /PROFESSIONAL_RENTAL_UNAVAILABLE/);
  assert.throws(() => access(predecessor, foreign), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => access(resident, selected), /ORGANIZATION_SCOPE_DENIED/);
  const open = proveInbox("open", 113, [20, 20, 20, 20, 20, 13]);
  const history = proveInbox("closed", 23, [20, 3]);
  assert.equal(total(predecessor, selected, "pending_verification"), 0);
  assert.equal(total(predecessor, sibling, "open"), 1);
  assert.equal(total(predecessor, other, "open"), 0);
  assert.equal(total(successor, selected, "open"), 0);
  assert.equal(total(ownerA, selected, "open"), 0);
  assert.equal(total(resident, selected, "open"), 0);
  assert.equal(total(predecessor, foreign, "open"), 0);
  assert.equal(total(admin, foreign, "open"), 1);

  for (const [item, status] of [[open.at(-1), "open"], [history.at(-1), "closed"]]) {
    assert.deepEqual(byRef(predecessor, selected, item.ref), [{ id: item.id, status }]);
    const thread = command(predecessor, `manage_rental_conversation(${org},'inquiry',${quote(item.id)})`, "aal1");
    assert.equal(thread.reference, item.ref);
    assert.equal(thread.canReply, status === "open");
    assert.deepEqual(byRef(successor, selected, item.ref), []);
  }
  assert.deepEqual(byRef(predecessor, selected, "INQ-300000000001"), []);
  const siblingId = byRef(predecessor, sibling, "INQ-400000000001")[0].id;
  const otherId = byRef(successor, other, "INQ-500000000001")[0].id;
  const foreignId = byRef(admin, foreign, "INQ-600000000001")[0].id;
  for (const anchor of [siblingId, otherId, foreignId]) assert.equal(page(predecessor, selected, "open", anchor), null);
  assert.equal(page(admin, foreign, "open", open.at(-1).id), null);

  function attention(after, { actor = predecessor, workspace = org, kind = "inquiry", dueOn = null } = {}) {
    const cursor = after ? `${dueOn ? quote(dueOn) : "null"},${quote(kind)},${quote(after)}` : "null,null,null";
    return command(actor, `get_operational_attention_page(${workspace},${cursor})`, "aal1");
  }
  const attentionRows = [];
  const attentionSizes = [];
  let after = null;
  do {
    const result = attention(after);
    assert.equal(result.count, 114);
    assert.ok(result.items.every((item) => item.kind === "inquiry" && item.dueOn === null));
    attentionRows.push(...result.items.map(({ resourceId }) => resourceId));
    attentionSizes.push(result.items.length);
    assert.ok(attentionSizes.length <= 4);
    after = result.hasMore ? result.items.at(-1).resourceId : null;
  } while (after);
  assert.deepEqual(attentionSizes, [30, 30, 30, 24]);
  assert.deepEqual(attentionRows, [...open.map(({ id }) => id), siblingId].sort());
  const oldAnchor = attentionRows[29];
  assert.throws(() => attention(oldAnchor, { dueOn: "2199-12-31" }), /INVALID_ATTENTION_CURSOR/);
  assert.throws(() => attention(oldAnchor, { kind: "conversation" }), /INVALID_ATTENTION_CURSOR/);
  for (const inaccessible of [randomUUID(), history[0].id, otherId, foreignId]) {
    assert.throws(() => attention(inaccessible), /INVALID_ATTENTION_CURSOR/);
  }
  assert.throws(() => attention(oldAnchor, { actor: admin, workspace: secondOrg }), /INVALID_ATTENTION_CURSOR/);
  assert.deepEqual(attention(attentionRows.at(-1)), { count: 114, hasMore: false, items: [] });
  assert.equal(footprint(), before);

  const dueOn = "2026-12-09";
  const updated = command(predecessor, `record_operational_follow_up(${org},'inquiry',${quote(oldAnchor)},0,
    ${quote(randomUUID())},null,${quote(dueOn)},'resident')`, "aal1");
  assert.deepEqual(updated, { revision: 1, assigneeMembershipId: null, dueOn, waitingReason: "resident" });
  const afterUpdate = footprint();
  assert.throws(() => attention(oldAnchor), /INVALID_ATTENTION_CURSOR/);
  const refreshed = attention(null);
  assert.equal(refreshed.count, 114);
  assert.equal(refreshed.items[0].resourceId, oldAnchor);
  assert.equal(refreshed.items[0].dueOn, dueOn);
  assert.equal(refreshed.items[0].waitingReason, "resident");
  const openAfterAnchor = attentionRows.filter((id) => id !== oldAnchor);
  const currentPage = attention(oldAnchor, { dueOn });
  assert.equal(currentPage.count, 114);
  assert.deepEqual(currentPage.items.map(({ resourceId }) => resourceId), openAfterAnchor.slice(0, 30));
  assert.equal(footprint(), afterUpdate);

  const closedAnchor = command(predecessor, `close_rental_inquiry(${org},${quote(oldAnchor)},1,${quote(randomUUID())})`, "aal1");
  assert.equal(closedAnchor.status, "closed");
  const afterClose = footprint();
  assert.throws(() => attention(oldAnchor, { dueOn }), /INVALID_ATTENTION_CURSOR/);
  const remaining = attention(null);
  assert.equal(remaining.count, 113);
  assert.deepEqual(remaining.items.map(({ resourceId }) => resourceId), openAfterAnchor.slice(0, 30));
  assert.equal(footprint(), afterClose);

  console.log(JSON.stringify({ postgres, migrations, open: 113, history: 23, tiedOpen: 112,
    openPages: [20, 20, 20, 20, 20, 13], historyPages: [20, 3], attentionPages: attentionSizes,
    exactOpenAndClosedThreads: true, unverifiedAndForeignRowsDenied: true, readSideEffects: false,
    attentionCursors: { wrongKindDateAndScopeDenied: true, staleAfterDueChangeOrCloseDenied: true,
      undatedAndCurrentDateAllowed: true, countAfterClose: remaining.count } }));
});
