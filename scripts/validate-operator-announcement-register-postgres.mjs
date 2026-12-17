import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_operator_announcement_register";
const pageSize = 25;
const nullable = (value) => value ? quote(value) : "null";

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, actor, command, org, property, separateProperty, episode, admin, predecessor, successor, resident, ownerA } =
    prepareMaintenancePostgresFixture(psql, database);
  const page = (who, view = "all", after = null, limit = pageSize, workspace = org) => command(who,
    `get_operator_announcement_page(${workspace},${quote(view)},${nullable(after?.announcementId)},${nullable(after?.updatedAt)},${limit})`);
  const detail = (who, id, workspace = org) => command(who,
    `get_operator_announcement_detail(${workspace},${quote(id)})`);
  const compose = (who, workspace = org) => command(who, `get_operator_announcement_composer_options(${workspace})`);
  const legacy = (who) => command(who, `get_operator_announcement_workspace(${org})`);
  const longBody = "A".repeat(20_000);
  const draft = command(admin, `create_announcement(${org},${property},'Selected delivery fixture',
    ${quote(longBody)},'en-US','selected_tenancies','announcement-register-create')`);
  const published = command(admin, `publish_announcement(${quote(draft.announcementId)},array[${quote(episode.tenancyId)}]::uuid[],
    ${draft.version},'announcement-register-publish')`);
  assert.equal(published.deliveryCount, 1);
  assert.equal(published.status, "published");

  const wide = command(admin, `create_announcement(${org},null,'Organization-wide fixture',
    'Only unscoped management can see this draft.','en-US','organization_residents','announcement-register-wide')`);
  const outside = command(admin, `create_announcement(${org},${quote(separateProperty)},'Outside property fixture',
    'Scoped staff cannot see this draft.','en-US','property_residents','announcement-register-outside')`);
  sql(`with seeded as (
      select n,(array['draft','scheduled','publishing','published','canceled'])[1+(n%5)] as status
      from generate_series(1,55) n
    )
    insert into public.announcements(organization_id,property_id,title,body_text,locale,audience_type,
      status,created_by,created_at,updated_at,published_at)
    select ${org},${property},'Synthetic announcement '||n,'Fixture body','en-US','property_residents',status,${quote(admin.id)},
      '2040-01-01', '2040-01-01',case when status='published' then '2040-01-01'::timestamptz end
    from seeded;
    insert into public.announcements(organization_id,property_id,title,body_text,locale,audience_type,status,created_by,published_at)
    values(${org},${quote(separateProperty)},'Other property history','Fixture body','en-US','property_residents','published',
      ${quote(admin.id)},now());`);

  const { organizationId: foreignOrganizationId } = JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(
    ${quote(admin.id)},'Other announcement workspace','announcements-other-fixture','property_manager','US','en-US','America/New_York',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef','announcement-register-second-organization');`));
  const foreign = quote(foreignOrganizationId);
  const foreignAnnouncement = command(admin, `create_announcement(${foreign},null,'Foreign organization fixture',
    'An exact notice in a different workspace.','en-US','organization_residents','announcement-register-foreign')`);
  assert.equal(page(admin, "all", null, pageSize, foreign).summary.all, 1);

  const persistedState = () => sql(`select jsonb_build_object(
    'announcements',(select jsonb_agg(jsonb_build_array(id,status,version,updated_at) order by id) from public.announcements where organization_id=${org}),
    'deliveries',(select jsonb_agg(to_jsonb(d) order by id) from public.announcement_deliveries d where organization_id=${org}),
    'notifications',(select count(*) from private.notification_jobs where organization_id=${org} and template_code='announcement_published'),
    'audit',(select count(*) from audit.audit_events where organization_id=${org} and resource_type='announcement'),
    'outbox',(select count(*) from private.outbox_events where organization_id=${org} and aggregate_type='announcement')
  );`);
  const before = persistedState();
  const canonical = JSON.parse(sql(`select jsonb_agg(jsonb_build_object('announcementId',id,'updatedAt',updated_at,'status',status)
    order by updated_at desc,id asc) from public.announcements where organization_id=${org};`));
  const counts = { all: 59, pending: 35, history: 24 };
  const pageSizes = [];
  for (const view of ["all", "pending", "history"]) {
    const pending = ({ status }) => ["draft", "scheduled", "publishing"].includes(status);
    const expected = canonical.filter((item) => view === "all" || (view === "pending") === pending(item));
    let after = null;
    assert.equal(expected.length, counts[view]);
    for (let start = 0; start < expected.length; start += pageSize) {
      const result = page(admin, view, after);
      const expectedPage = expected.slice(start, start + pageSize);
      assert.deepEqual(result.summary, counts);
      assert.equal(result.invalidCursor, false);
      assert.deepEqual(result.items.map(({ announcementId, updatedAt, status }) => ({ announcementId, updatedAt, status })), expectedPage);
      assert.ok(result.items.every((item) => item.organizationId === org.slice(1, -1) && !("bodyText" in item) && !("recipients" in item)));
      const { announcementId, updatedAt } = expectedPage.at(-1);
      assert.deepEqual(result.nextCursor, start + pageSize < expected.length ? { announcementId, updatedAt } : null);
      after = result.nextCursor;
      if (view === "all") pageSizes.push(result.items.length);
    }
  }
  assert.deepEqual(pageSizes, [25, 25, 9]);
  assert.equal(canonical[24].updatedAt, canonical[25].updatedAt);
  assert.ok(canonical.findIndex((item) => item.announcementId === draft.announcementId) >= pageSize);
  const exact = detail(admin, draft.announcementId);
  const oldProjection = legacy(admin).items.find((item) => item.announcementId === draft.announcementId);
  delete oldProjection.createdAt;
  assert.deepEqual(exact, oldProjection);
  assert.equal(exact.bodyText, longBody);
  assert.equal(exact.deliveryCount, 1);
  assert.equal(exact.version, published.version);
  assert.equal(page(admin, "history").items.find((item) => item.announcementId === draft.announcementId).deliveryCount, 1);

  assert.deepEqual(page(predecessor).summary, { all: 56, pending: 33, history: 23 });
  assert.deepEqual(page(successor).summary, { all: 2, pending: 1, history: 1 });
  assert.deepEqual(detail(predecessor, draft.announcementId), exact);
  assert.equal(detail(predecessor, wide.announcementId), null);
  assert.equal(detail(predecessor, outside.announcementId), null);
  assert.equal(detail(successor, draft.announcementId), null);
  assert.equal(detail(admin, randomUUID()), null);
  assert.equal(detail(admin, foreignAnnouncement.announcementId), null);
  assert.equal(detail(admin, draft.announcementId, foreign), null);
  assert.throws(() => page(predecessor, "all", null, pageSize, foreign), /ORGANIZATION_SCOPE_DENIED/);
  assert.equal(page(admin, "all", detail(admin, foreignAnnouncement.announcementId, foreign)).invalidCursor, true);
  assert.equal(page(predecessor, "all", detail(admin, outside.announcementId)).invalidCursor, true);
  assert.equal(page(predecessor, "all", detail(admin, wide.announcementId)).invalidCursor, true);
  assert.equal(page(predecessor, "pending", exact).invalidCursor, true);
  assert.equal(page(admin, "all", { ...exact, updatedAt: "2000-01-01T00:00:00Z" }).invalidCursor, true);
  for (const call of [
    `get_operator_announcement_page(${foreign},'all',null,null,25)`,
    `get_operator_announcement_detail(${foreign},${quote(foreignAnnouncement.announcementId)})`,
    `get_operator_announcement_composer_options(${foreign})`,
  ]) {
    assert.throws(() => actor(admin, `set crecy.active_organization_id=${org}; select public.${call};`), /ORGANIZATION_SCOPE_DENIED/);
  }
  assert.throws(() => page(admin, "unsupported"), /INVALID_ANNOUNCEMENT_PAGE/);
  assert.throws(() => page(admin, "all", null, 51), /INVALID_ANNOUNCEMENT_PAGE/);
  assert.throws(() => page(admin, "all", { announcementId: exact.announcementId }), /INVALID_ANNOUNCEMENT_PAGE/);

  for (const who of [admin, predecessor, successor]) {
    const { properties, tenancies } = legacy(who);
    assert.deepEqual(compose(who), { properties, tenancies });
  }
  assert.equal(compose(predecessor).tenancies.length, 1);
  assert.equal(compose(successor).tenancies.length, 0);
  assert.deepEqual(compose(admin, foreign), { properties: [], tenancies: [] });
  for (const who of [ownerA, resident]) {
    assert.throws(() => page(who), /ORGANIZATION_SCOPE_DENIED/);
    assert.throws(() => detail(who, draft.announcementId), /ORGANIZATION_SCOPE_DENIED/);
    assert.throws(() => compose(who), /ORGANIZATION_SCOPE_DENIED/);
  }
  for (const role of ["anon", "service_role"]) {
    for (const call of [
      `get_operator_announcement_page(${org},'all',null,null,25)`,
      `get_operator_announcement_detail(${org},${quote(draft.announcementId)})`,
      `get_operator_announcement_composer_options(${org})`,
      `private.operator_announcement_record(${org},${quote(draft.announcementId)},true)`,
    ]) {
      const qualifiedCall = call.startsWith("private.") ? call : `public.${call}`;
      assert.throws(() => sql(`set role ${role}; select ${qualifiedCall};`), /permission denied/);
    }
  }
  assert.throws(() => actor(admin, `select private.operator_announcement_record(${org},${quote(draft.announcementId)},true);`), /permission denied/);
  assert.throws(() => actor(admin, "select count(*) from public.announcement_deliveries;"), /permission denied/);
  assert.equal(persistedState(), before);

  const canceledDraft = canonical.find((item) => item.status === "draft");
  const cancellation = command(predecessor, `cancel_announcement(${quote(canceledDraft.announcementId)},1,'announcement-register-cancel')`);
  assert.equal(cancellation.status, "canceled");
  const stale = page(admin, "pending", canceledDraft);
  assert.equal(stale.invalidCursor, true);
  assert.deepEqual(stale.items, []);
  assert.equal(stale.nextCursor, null);
  assert.deepEqual(stale.summary, { all: 59, pending: 34, history: 25 });
  assert.equal(page(admin, "all", canceledDraft).invalidCursor, true);
  assert.equal(detail(admin, canceledDraft.announcementId).version, 2);
  assert.equal(detail(admin, canceledDraft.announcementId).status, "canceled");

  const residentItems = command(resident, "get_recipient_announcement_workspace()").items;
  assert.equal(residentItems.length, 1);
  assert.equal(residentItems[0].announcementId, exact.announcementId);
  assert.equal(residentItems[0].bodyText, longBody);
  assert.equal(residentItems[0].deliveryStatus, "delivered");
  assert.deepEqual(command(ownerA, "get_recipient_announcement_workspace()").items, []);

  console.log(JSON.stringify({
    postgres, migrations, totalAnnouncements: counts.all, pageSizes, counts, scopedDetailsPreserved: true,
    staleCursorRecovered: true, composerSeparated: true, exactBodyAndDeliveryCount: true,
    explicitRecipientIsolation: true, writeSideEffects: 0,
  }));
});
