import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_conversation_notifications";
const operator = "operator";
const living = "resident";
const owner = "owner";

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const fixture = prepareMaintenancePostgresFixture(psql, database);
  const { sql, actor, command, org, admin, resident, ownerA, ownerB, predecessor, successor, separateProperty, previousStaff } = fixture;
  const conversations = command(admin, `get_conversation_workspace(${org})`).items;
  const residentConversation = conversations.find((item) => item.conversationType === "operator_resident").conversationId;
  const ownerConversation = conversations.find((item) => item.ownerEntityId === fixture.owners[0].ownerEntityId).conversationId;
  const otherOrg = quote(JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(
    ${quote(admin.id)},'Alternate notice workspace',${quote(`notice-other-${admin.id.slice(0, 8)}`)},'property_manager','US',
    'en-US','America/New_York','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${quote(randomUUID())});`)).organizationId);
  const call = (audience, workspace, anchor, limit = 25) =>
    `get_conversation_notification_page(${quote(audience)},${workspace ?? "null"},${anchor ? quote(anchor) : "null"},${limit})`;
  const read = (who, audience, { after = null, workspace = audience === operator ? org : null, limit = 25 } = {}) =>
    command(who, call(audience, workspace, after, limit), "aal1");
  const sendCall = (conversationId, body, key) => `send_conversation_message(${quote(conversationId)},${quote(body)},${quote(key)})`;
  const sent = JSON.parse(actor(resident, `select jsonb_agg(public.send_conversation_message(${quote(residentConversation)},
    'Synthetic resident note '||n,'notice-resident-same-time-'||n)) from generate_series(1,33) n;`, "aal1"));
  assert.equal(sent.length, 33);
  assert.equal(new Set(sent.map((message) => message.sentAt)).size, 1, "The page must handle exact time ties.");
  assert.deepEqual(command(resident, sendCall(residentConversation, sent[0].bodyText, "notice-resident-same-time-1"), "aal1"), sent[0]);

  const firstPage = read(admin, operator);
  const secondPage = read(admin, operator, { after: firstPage.nextId });
  assert.equal(firstPage.items.length, 25);
  assert.equal(firstPage.nextId, firstPage.items.at(-1).id);
  assert.equal(secondPage.items.length, 8);
  assert.equal(secondPage.nextId, null);
  assert.equal(firstPage.total, 33);
  assert.equal(secondPage.total, 33);
  const notices = [...firstPage.items, ...secondPage.items];
  assert.equal(new Set(notices.map(({ id }) => id)).size, 33);
  assert.equal(new Set(notices.map(({ createdAt }) => createdAt)).size, 1);
  assert.deepEqual(notices.map(({ id }) => id), notices.map(({ id }) => id).sort().reverse());
  assert.deepEqual(new Set(notices.map(({ messageId }) => messageId)), new Set(sent.map(({ messageId }) => messageId)));
  assert.ok(notices.every(({ conversationId }) => conversationId === residentConversation));
  assert.deepEqual(Object.keys(notices[0]).sort(), ["conversationId", "createdAt", "id", "messageId", "propertyName", "subject"]);
  assert.equal(read(resident, living).total, 0, "A sender must not receive their own outgoing replies.");
  assert.equal(read(predecessor, operator).total, 33);
  assert.equal(read(successor, operator).total, 0);
  assert.deepEqual(read(admin, operator, { workspace: otherOrg }), { items: [], total: 0, nextId: null, invalidCursor: false });
  for (const [who, audience, workspace] of [
    [predecessor, operator, org], [admin, operator, otherOrg], [resident, living, null], [ownerB, owner, null],
  ]) {
    assert.deepEqual(read(who, audience, { workspace, after: firstPage.nextId }),
      { items: [], total: null, nextId: null, invalidCursor: true });
  }

  const residentReply = command(admin, sendCall(residentConversation, "Synthetic reply to resident", randomUUID()));
  const ownerReply = command(admin, sendCall(ownerConversation, "Synthetic reply to exact owner", randomUUID()));
  assert.deepEqual(read(resident, living).items.map(({ messageId }) => messageId), [residentReply.messageId]);
  assert.deepEqual(read(ownerA, owner).items.map(({ messageId }) => messageId), [ownerReply.messageId]);
  assert.equal(read(ownerA, living).total, 0);
  assert.equal(read(resident, owner).total, 0);
  assert.equal(read(ownerB, owner).total, 0);
  assert.throws(() => command(ownerA, `get_conversation_detail(${quote(residentConversation)})`), /CONVERSATION_NOT_FOUND/);
  assert.throws(() => command(ownerB, `get_conversation_detail(${quote(ownerConversation)})`), /CONVERSATION_NOT_FOUND/);
  assert.throws(() => actor(resident, "select count(*) from private.notification_jobs;"), /permission denied/);
  assert.throws(() => sql(`set role anon; select public.${call(living, null, null)};`), /permission denied/);
  assert.throws(() => command(admin, call(operator, null, null)), /INVALID_CONVERSATION_NOTIFICATION_PAGE/);
  assert.throws(() => command(admin, call(living, org, null)), /INVALID_CONVERSATION_NOTIFICATION_PAGE/);
  assert.throws(() => command(admin, call(operator, org, null, 51)), /INVALID_CONVERSATION_NOTIFICATION_PAGE/);
  const accessSnapshot = () => sql(`select encode(digest(coalesce(jsonb_agg(to_jsonb(j) order by j.id),'[]'::jsonb)::text,'sha256'),'hex')
    from private.notification_jobs j where template_code='conversation_message_received';`);
  const before = accessSnapshot();

  const staffPage = read(predecessor, operator);
  const replacement = command(admin, `replace_staff_property_scopes(${quote(previousStaff.membershipId)},array[${quote(separateProperty)}]::uuid[],
    ${previousStaff.version},'Moved off the addressed property',${quote(randomUUID())})`);
  assert.deepEqual(replacement.propertyIds, [separateProperty]);
  assert.equal(read(predecessor, operator).total, 0);
  assert.equal(read(predecessor, operator, { after: staffPage.nextId }).invalidCursor, true);
  command(admin, `revoke_staff_membership(${quote(previousStaff.membershipId)},${replacement.version},
    'Synthetic staff assignment ended',${quote(randomUUID())})`);
  assert.throws(() => read(predecessor, operator), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => command(predecessor, `get_conversation_detail(${org},${quote(residentConversation)})`), /ORGANIZATION_SCOPE_DENIED/);
  sql(`update public.user_relationships set status='revoked' where organization_id=${org} and user_id=${quote(ownerA.id)}
    and relationship_type='owner_entity';`);
  assert.equal(read(ownerA, owner).total, 0);

  const older = secondPage.items.at(-1);
  const reopened = command(admin, `get_conversation_detail(${org},${quote(older.conversationId)})`);
  assert.equal(reopened.messages.filter(({ messageId }) => messageId === older.messageId).length, 1);
  assert.equal(before, accessSnapshot(), "Opening notifications changed queue rows.");
  assert.equal(sql(`select count(*) from private.notification_jobs j
    join private.notification_deliveries d on d.notification_job_id=j.id
    where j.template_code='conversation_message_received';`), "0");
  assert.equal(sql(`select count(*) from private.notification_jobs where channel <> 'in_app'
    and template_code='conversation_message_received';`), "0");
  assert.equal(sql(`select count(distinct status) || '|' || min(status) from private.notification_jobs
    where template_code='conversation_message_received';`), "1|queued");

  console.log(JSON.stringify({ postgres, migrations, scopedOperatorNotifications: 33, pageSizes: [25, 8],
    tiedTimestamp: true, distinctOwnerAndResidentTargets: true, olderExactMessage: true,
    foreignCursorDenied: true, sameUserOtherWorkspaceDenied: true, revokedPropertyAndMemberDenied: true,
    queueRowsUnchanged: true, deliveryReceipts: 0, externalConversationJobs: 0 }));
});
