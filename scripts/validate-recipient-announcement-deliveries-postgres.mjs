import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_recipient_announcement_deliveries";
const pageSize = 25;
const quoteNullable = (id) => id ? quote(id) : "null";

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, actor, command, org, property, separateProperty, episode, today, admin, resident, ownerA, ownerB } =
    prepareMaintenancePostgresFixture(psql, database);
  const page = (who, after = null, limit = pageSize, includeBody = false, relationship = "resident_person") => command(who,
    `get_recipient_announcement_page(${quote(relationship)},${quoteNullable(after)},${limit},${includeBody})`);
  const detail = (who, id, relationship = "resident_person") => command(who,
    `get_recipient_announcement_detail(${quote(relationship)},${quote(id)})`);
  const publish = (title, body, audience, audienceArgs, key, targetProperty = property) => {
    const draft = command(admin, `create_announcement(${org},${targetProperty},${quote(title)},${quote(body)},'en-US',${quote(audience)},${quote(key + "-draft")})`);
    return command(admin, `publish_announcement(${quote(draft.announcementId)},${audienceArgs},${draft.version},${quote(key + "-publish")})`);
  };

  const oldText = "Synthetic original resident receipt. " + "x".repeat(19_900);
  const published = publish("Original resident notice", oldText, "selected_tenancies", `array[${quote(episode.tenancyId)}]::uuid[]`, "recipient-archive-original");
  assert.equal(published.deliveryCount, 1);
  // The resident owns a separate property through an independently invited owner entity.
  const { ownerEntityId: dualOwnerEntityId } = command(admin, `create_owner_entity(${org},'Dual-role fixture owner','person',
    ${quote(resident.email)},null,'recipient-archive-dual-owner')`);
  command(admin, `create_ownership_interest(${org},${quote(separateProperty)},${quote(dualOwnerEntityId)},
    1,${quote(today)},null,'recipient-archive-dual-interest')`);
  const ownerToken = createHash("sha256").update(randomUUID()).digest("hex");
  const invited = command(admin, `invite_relationship_user(${org},${quote(resident.id)},'owner_entity',${quote(dualOwnerEntityId)},
    ${quote(resident.email)},'en-US','crecy_owner',${quote(ownerToken)},${quote(ownerToken.slice(0, 10))},'recipient-archive-dual-invite')`);
  assert.ok(invited.invitationId);
  command(resident, `accept_relationship_invitation(${quote(ownerToken)})`);

  const ownerNotice = publish("Exact owner notice", "An update for the original owners.", "owners", "array[]::uuid[]", "recipient-archive-owner");
  assert.equal(ownerNotice.deliveryCount, 2);
  const dualRoleNotice = publish("Dual-role owner notice", "An update for owners.", "owners", "array[]::uuid[]",
    "recipient-archive-dual-notice", quote(separateProperty));
  assert.equal(dualRoleNotice.deliveryCount, 1);
  const deliveryId = (announcementId, who) => sql(`select id from public.announcement_deliveries
    where organization_id=${org} and announcement_id=${quote(announcementId)} and recipient_user_id=${quote(who.id)};`);
  const oldDelivery = deliveryId(published.announcementId, resident);
  const ownerDelivery = deliveryId(ownerNotice.announcementId, ownerA);
  const otherOwnerDelivery = deliveryId(ownerNotice.announcementId, ownerB);
  const dualRoleOwnerDelivery = deliveryId(dualRoleNotice.announcementId, resident);
  assert.equal(sql(`select recipient_relationship_id from public.announcement_deliveries where id=${quote(dualRoleOwnerDelivery)};`), dualOwnerEntityId);
  const residentRelationship = sql(`select recipient_relationship_id from public.announcement_deliveries where id=${quote(oldDelivery)};`);
  const hiddenDraft = command(admin, `create_announcement(${org},${property},'Unpublished fixture',
    'This body must never appear.','en-US','property_residents','recipient-archive-hidden')`);
  const hiddenDelivery = randomUUID();

  sql(`with source as (
      insert into public.announcements(organization_id,property_id,title,body_text,locale,audience_type,status,created_by,published_at)
      select ${org},${property},'Tied published fixture '||n,'Compact body '||n,'en-US','property_residents','published',
        ${quote(admin.id)},now()+interval '1 day' from generate_series(1,52) n returning id
    )
    insert into public.announcement_deliveries(organization_id,announcement_id,recipient_user_id,recipient_relationship_type,
      recipient_relationship_id,delivery_status,delivered_at)
    select ${org},id,${quote(resident.id)},'resident_person',${quote(residentRelationship)},'delivered',now() from source;
    insert into public.announcement_deliveries(id,organization_id,announcement_id,recipient_user_id,recipient_relationship_type,
      recipient_relationship_id,delivery_status)
    values(${quote(hiddenDelivery)},${org},${quote(hiddenDraft.announcementId)},${quote(resident.id)},'resident_person',
      ${quote(residentRelationship)},'queued');`);

  const persisted = () => sql(`select jsonb_build_object(
    'announcements',(select jsonb_agg(jsonb_build_array(id,status,version) order by id) from public.announcements where organization_id=${org}),
    'deliveries',(select jsonb_agg(to_jsonb(d) order by id) from public.announcement_deliveries d where organization_id=${org}),
    'notifications',(select count(*) from private.notification_jobs where organization_id=${org} and template_code='announcement_published'),
    'audit',(select count(*) from audit.audit_events where organization_id=${org} and resource_type='announcement'),
    'outbox',(select count(*) from private.outbox_events where organization_id=${org} and aggregate_type='announcement')
  );`);
  const before = persisted();
  const expected = JSON.parse(sql(`select jsonb_agg(jsonb_build_object('deliveryId',d.id,'announcementId',a.id)
      order by a.published_at desc,a.id,d.id)
    from public.announcement_deliveries d join public.announcements a
      on a.organization_id=d.organization_id and a.id=d.announcement_id and a.status='published'
    where d.recipient_user_id=${quote(resident.id)} and d.recipient_relationship_type='resident_person';`));
  assert.equal(expected.length, 53);
  const pageSizes = [];
  let cursor = null;
  for (let start = 0; start < expected.length; start += pageSize) {
    const current = page(resident, cursor);
    const exactItems = expected.slice(start, start + pageSize);
    assert.equal(current.total, 53);
    assert.equal(current.invalidCursor, false);
    assert.ok(current.items.every((item) => !("bodyText" in item) && !("recipientUserId" in item) && !("recipientRelationshipId" in item)));
    assert.deepEqual(current.items.map(({ deliveryId, announcementId }) => ({ deliveryId, announcementId })), exactItems);
    cursor = current.nextId;
    assert.equal(cursor, start + pageSize < expected.length ? exactItems.at(-1).deliveryId : null);
    pageSizes.push(current.items.length);
  }
  assert.deepEqual(pageSizes, [25, 25, 3]);
  assert.equal(expected.at(-1).deliveryId, oldDelivery);

  const preview = page(resident, null, 3, true);
  assert.equal(preview.total, 53);
  assert.deepEqual(preview.items.map((item) => item.deliveryId), expected.slice(0, 3).map((item) => item.deliveryId));
  assert.ok(preview.items.every((item) => item.bodyText.startsWith("Compact body ")));

  const exactOld = detail(resident, oldDelivery);
  assert.equal(exactOld.bodyText, oldText);
  assert.equal(exactOld.deliveryStatus, "delivered");
  assert.deepEqual(exactOld, command(resident, "get_recipient_announcement_workspace()").items
    .find((item) => item.deliveryId === oldDelivery));
  assert.equal(detail(resident, ownerDelivery), null);
  assert.equal(detail(resident, hiddenDelivery), null);
  assert.equal(detail(resident, published.announcementId), null);
  assert.equal(detail(admin, oldDelivery), null);
  assert.equal(detail(ownerA, oldDelivery, "owner_entity"), null);
  assert.equal(detail(ownerA, otherOwnerDelivery, "owner_entity"), null);
  assert.equal(detail(ownerA, ownerDelivery, "owner_entity").announcementId, ownerNotice.announcementId);
  assert.equal(detail(ownerB, otherOwnerDelivery, "owner_entity").announcementId, ownerNotice.announcementId);
  const ownerPreview = page(resident, null, 4, true, "owner_entity");
  assert.equal(ownerPreview.total, 1);
  assert.equal(ownerPreview.items[0].deliveryId, dualRoleOwnerDelivery);
  assert.equal(ownerPreview.items[0].bodyText, "An update for owners.");
  assert.equal(page(ownerA, null, pageSize, false, "owner_entity").total, 1);
  assert.equal(page(ownerA).total, 0);
  assert.equal(detail(resident, oldDelivery, "owner_entity"), null);
  assert.equal(detail(resident, dualRoleOwnerDelivery), null);
  const exactDualOwner = detail(resident, dualRoleOwnerDelivery, "owner_entity");
  assert.deepEqual(exactDualOwner, ownerPreview.items[0]);
  assert.deepEqual(page(resident, oldDelivery, pageSize, false, "owner_entity"),
    { total: 1, items: [], nextId: null, invalidCursor: true });
  assert.deepEqual(page(admin), { total: 0, items: [], nextId: null, invalidCursor: false });

  for (const id of [randomUUID(), ownerDelivery, hiddenDelivery, dualRoleOwnerDelivery]) {
    assert.deepEqual(page(resident, id), { total: 53, items: [], nextId: null, invalidCursor: true });
  }
  assert.throws(() => page(resident, null, 26), /INVALID_RECIPIENT_ANNOUNCEMENT_PAGE/);
  assert.throws(() => page(resident, null, pageSize, false, "vendor_contact"), /INVALID_RECIPIENT_ANNOUNCEMENT_PAGE/);
  for (const role of ["anon", "service_role"]) {
    assert.throws(() => sql(`set role ${role}; select public.get_recipient_announcement_page('resident_person',null,25,false);`), /permission denied/);
    assert.throws(() => sql(`set role ${role}; select public.get_recipient_announcement_detail('resident_person',${quote(oldDelivery)});`), /permission denied/);
  }
  assert.throws(() => actor(resident, `select private.recipient_announcement_record(${quote(oldDelivery)},'resident_person',true);`), /permission denied/);
  assert.equal(persisted(), before);

  sql(`update public.user_relationships set status='revoked' where organization_id=${org} and user_id=${quote(resident.id)};`);
  assert.deepEqual(detail(resident, oldDelivery), exactOld);
  assert.deepEqual(detail(resident, dualRoleOwnerDelivery, "owner_entity"), exactDualOwner);
  assert.equal(page(resident).total, 53);
  assert.equal(persisted(), before);

  console.log(JSON.stringify({
    postgres, migrations, totalDeliveries: 53, pageSizes, previews: [3, 4], exactOldBody: true,
    otherRecipientAndUnpublishedDenied: true, dualRolePortalIsolation: true, historicalReceiptSurvivesRelationshipRevocation: true,
    staleCursorRecovered: true, writeSideEffects: 0,
  }));
});
