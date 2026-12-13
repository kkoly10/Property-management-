import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_operator_conversation_inbox";
const openAt = "2026-01-20T10:30:01.123456+00:00";
const closedAt = "2026-01-19T10:30:01.123456+00:00";

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, command, org, admin, resident, predecessor, successor, nextStaff, previousStaff, primaryProperty, separateProperty } =
    prepareMaintenancePostgresFixture(psql, database, null, { successorRole: "org_admin" });

  // Each synthetic owner thread keeps a real property/owner context. The two
  // timestamps exercise ties across both open and closed continuation pages.
  const seeded = JSON.parse(sql(`with owners as (
    insert into public.owner_entities(organization_id,display_name,entity_type)
    select ${org},'Synthetic inbox owner '||n,'person' from generate_series(1,148) n
    returning id,display_name
  ), numbered as (
    select id,display_name,row_number() over (order by id) as n from owners
  ), threads as (
    insert into public.conversations(organization_id,property_id,owner_entity_id,conversation_type,subject,status,updated_at,created_by)
    select ${org},${quote(separateProperty)},id,'operator_owner',display_name,
      case when n<=113 then 'open' when n<=146 then 'closed' else 'archived' end,
      case when n<=113 then ${quote(openAt)}::timestamptz else ${quote(closedAt)}::timestamptz end,${quote(admin.id)} from numbered
    returning id,subject,status,updated_at
  ) select jsonb_agg(to_jsonb(threads) order by updated_at desc,id asc) from threads;`));
  const open = seeded.filter((row) => row.status === "open");
  const history = seeded.filter((row) => row.status === "closed");
  const archived = seeded.filter((row) => row.status === "archived");
  const older = history.at(-1);
  const oldMessageId = randomUUID();
  sql(`insert into public.messages(id,organization_id,conversation_id,sender_type,sender_user_id,body_text,status,sent_at) values
    (${quote(oldMessageId)},${org},${quote(older.id)},'member',${quote(admin.id)},'Original closed-thread message','sent',${quote(closedAt)}),
    (gen_random_uuid(),${org},${quote(older.id)},'member',${quote(admin.id)},'Redacted discussion','redacted',${quote(openAt)});
    insert into public.conversation_participants(organization_id,conversation_id,participant_type,participant_id,user_id)
    values(${org},${quote(older.id)},'organization_member',${quote(previousStaff.membershipId)},${quote(predecessor.id)});`);

  const otherOrg = quote(JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(
    ${quote(admin.id)},'Alternate inbox workspace',${quote(`inbox-other-${admin.id.slice(0, 8)}`)},'property_manager','US',
    'en-US','America/New_York','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${quote(randomUUID())});`)).organizationId);
  const call = (view, cursor = null, workspace = org) =>
    `get_operator_conversation_page(${workspace},${quote(view)},${cursor ? quote(cursor.conversationId) : "null"},${cursor ? quote(cursor.updatedAt) : "null"})`;
  const read = (who, view, cursor, workspace) => command(who, call(view, cursor, workspace));
  const summary = { all: 146, open: 113, history: 33 };
  function collect(view, expectedSizes) {
    const pages = [];
    let cursor = null;
    for (const size of expectedSizes) {
      const page = read(successor, view, cursor);
      assert.equal(page.items.length, size);
      assert.deepEqual(page.summary, summary);
      if (page.nextCursor) {
        const { conversationId, updatedAt } = page.items.at(-1);
        assert.deepEqual(page.nextCursor, { conversationId, updatedAt });
      }
      pages.push(page);
      cursor = page.nextCursor;
    }
    assert.equal(cursor, null);
    return pages;
  }

  const footprint = () => sql(`select encode(sha256(convert_to(jsonb_build_array(
    (select jsonb_agg(to_jsonb(r) order by r.id) from public.conversations r where r.organization_id=${org}),
    (select jsonb_agg(to_jsonb(r) order by r.id) from public.messages r where r.organization_id=${org}),
    (select jsonb_agg(to_jsonb(r) order by r.conversation_id,r.user_id) from public.conversation_participants r where r.organization_id=${org}),
    (select jsonb_agg(to_jsonb(r) order by r.id) from audit.audit_events r where r.organization_id=${org}),
    (select jsonb_agg(to_jsonb(r) order by r.id) from private.outbox_events r where r.organization_id=${org}),
    (select jsonb_agg(to_jsonb(r) order by r.id) from private.notification_jobs r where r.organization_id=${org}),
    (select jsonb_agg(to_jsonb(r) order by r.id) from private.idempotency_records r where r.organization_id=${org})
  )::text,'UTF8')),'hex');`);
  const beforeReads = footprint();
  const openSizes = [30, 30, 30, 23];
  const historySizes = [30, 3];
  const allSizes = [30, 30, 30, 30, 26];
  const openPages = collect("open", openSizes);
  const historyPages = collect("history", historySizes);
  const allPages = collect("all", allSizes);
  const ids = (pages) => pages.flatMap(({ items }) => items.map((item) => item.conversationId));
  assert.deepEqual(ids(openPages), open.map(({ id }) => id));
  assert.deepEqual(ids(historyPages), history.map(({ id }) => id));
  assert.deepEqual(ids(allPages), [...open, ...history].map(({ id }) => id));
  assert.equal(new Set(openPages.flatMap(({ items }) => items.map((item) => item.updatedAt))).size, 1);
  assert.equal(new Set(historyPages.flatMap(({ items }) => items.map((item) => item.updatedAt))).size, 1);
  const legacy = command(successor, `get_conversation_workspace(${org})`);
  assert.deepEqual(allPages.flatMap(({ items }) => items), legacy.items, "The existing All scope, order and DTO must remain identical.");

  const historical = historyPages.at(-1).items.at(-1);
  assert.equal(historical.conversationId, older.id);
  assert.equal(historical.audienceLabel, older.subject);
  assert.deepEqual(historical.latestMessage, { messageId: oldMessageId, senderType: "member",
    bodyText: "Original closed-thread message", sentAt: closedAt, isMine: false });
  const detail = command(successor, `get_conversation_detail(${org},${quote(older.id)})`);
  assert.equal(detail.status, "closed");
  assert.ok(detail.messages.some((message) => message.messageId === oldMessageId && message.bodyText === historical.latestMessage.bodyText));
  assert.throws(() => command(successor, `get_conversation_detail(${org},${quote(archived[0].id)})`), /CONVERSATION_NOT_FOUND/);

  const openCursor = openPages[0].nextCursor;
  const closedCursor = { conversationId: older.id, updatedAt: closedAt };
  const archivedCursor = { conversationId: archived[0].id, updatedAt: closedAt };
  assert.throws(() => read(successor, "history", openCursor), /INVALID_CONVERSATION_CURSOR/);
  assert.throws(() => read(successor, "open", closedCursor), /INVALID_CONVERSATION_CURSOR/);
  assert.throws(() => read(successor, "all", archivedCursor), /INVALID_CONVERSATION_CURSOR/);
  assert.throws(() => read(predecessor, "all", openCursor), /INVALID_CONVERSATION_CURSOR/);
  assert.throws(() => read(admin, "all", openCursor, otherOrg), /INVALID_CONVERSATION_CURSOR/);
  assert.throws(() => command(successor, `get_operator_conversation_page(${org},'all',${quote(openCursor.conversationId)},null)`), /INVALID_CONVERSATION_CURSOR/);
  assert.throws(() => command(successor, `get_operator_conversation_page(${org},'all',null,${quote(openAt)})`), /INVALID_CONVERSATION_CURSOR/);
  assert.throws(() => read(successor, "unknown"), /INVALID_CONVERSATION_PAGE/);
  assert.throws(() => read(resident, "all"), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => sql(`set role anon; select public.${call("all")};`), /permission denied/);
  assert.throws(() => sql(`set role service_role; select public.${call("all")};`), /permission denied/);
  assert.deepEqual(read(admin, "all", null, otherOrg).summary, { all: 0, open: 0, history: 0 });
  const participant = read(predecessor, "history");
  assert.equal(participant.summary.history, 1);
  assert.equal(participant.items[0].conversationId, older.id);
  assert.equal(participant.items[0].audienceLabel, "Property management");
  assert.equal(command(resident, "get_relationship_conversation_workspace()").items.length, 1);
  assert.equal(footprint(), beforeReads, "Inbox and historical reads must leave threads, messages, receipts, audit and outbox intact.");

  command(successor, `send_conversation_message(${quote(openCursor.conversationId)},'Synthetic later reply',${quote(randomUUID())})`);
  assert.throws(() => read(successor, "open", openCursor), /INVALID_CONVERSATION_CURSOR/);
  const current = read(successor, "open");
  assert.equal(current.items[0].conversationId, openCursor.conversationId);
  assert.deepEqual(current.summary, summary);
  const moved = command(admin, `replace_staff_property_scopes(${quote(nextStaff.membershipId)},array[${quote(primaryProperty)}]::uuid[],
    ${nextStaff.version},'Move inbox access to the primary property',${quote(randomUUID())})`);
  assert.deepEqual(moved.propertyIds, [primaryProperty]);
  assert.throws(() => read(successor, "open", current.nextCursor), /INVALID_CONVERSATION_CURSOR/);
  assert.throws(() => command(successor, `get_conversation_detail(${org},${quote(older.id)})`), /CONVERSATION_NOT_FOUND/);
  assert.ok(read(successor, "all").items.every((item) => item.propertyId === primaryProperty));

  console.log(JSON.stringify({ postgres, migrations, viewTotals: summary, pageSizes: { all: allSizes, open: openSizes, history: historySizes },
    candidatesBounded: 31, tiedTimestampAscendingId: true, exactClosedThread: true, legacyAllMatches: true, participantFallbackRetained: true,
    archiveExcluded: true, revokedPropertyCursorDenied: true, foreignAndWrongViewCursorDenied: true, movedCursorDenied: true, readFootprintUnchanged: true }));
});
