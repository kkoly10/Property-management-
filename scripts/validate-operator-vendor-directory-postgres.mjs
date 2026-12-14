import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_operator_vendor_directory";
const pageSize = 25;
const counts = { all: 57, active: 18, inactive: 19, archived: 20 };

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, actor, command, org, admin, predecessor, ownerA, resident, createOrder } =
    prepareMaintenancePostgresFixture(psql, database);
  const page = (who, view = "all", after = null, limit = pageSize, workspace = org) => command(who,
    `get_operator_vendor_management_page(${workspace},${quote(view)},${after ? quote(after) : "null"},${limit})`);
  const detail = (who, vendorId, workspace = org) => command(who,
    `get_operator_vendor_management_detail(${workspace},${quote(vendorId)})`);
  const assignment = (who, workspace = org) => command(who, `get_operator_vendor_directory(${workspace})`);

  const formerVendorId = sql(`select id from public.vendors where organization_id=${org};`);
  const first = createOrder(admin, "historical vendor order", 1000);
  const second = createOrder(admin, "open vendor order", 2000);
  assert.equal(sql(`select count(*) from public.work_orders where organization_id=${org} and vendor_id=${quote(formerVendorId)}
    and id in (${quote(first.workOrderId)},${quote(second.workOrderId)});`), "2");
  assert.equal(assignment(admin).some(({ vendorId }) => vendorId === formerVendorId), true);

  const mostRecent = "2026-12-03T14:30:00.000Z";
  sql(`update public.work_orders set status='closed',created_at='2026-12-02 12:00:00+00'
      where id=${quote(first.workOrderId)} and organization_id=${org};
    update public.work_orders set created_at=${quote(mostRecent)}
      where id=${quote(second.workOrderId)} and organization_id=${org};
    insert into public.vendors(organization_id,display_name,status) values(${org},'ZY Earlier archived vendor','archived');
    insert into public.vendors(organization_id,display_name,status)
    select ${org},'Synthetic tied vendor',case n%3 when 0 then 'archived' when 1 then 'inactive' else 'active' end
    from generate_series(1,55) fixture(n);`);
  command(admin, `update_vendor(${org},${quote(formerVendorId)},'ZZ Archived work order contractor',
    'vendor@fixture.example.invalid','+14045551234','archived','vendor-directory-archive-fixture')`);

  const canonical = JSON.parse(sql(`select jsonb_agg(jsonb_build_object('id',id,'displayName',display_name,'status',status) order by display_name,id)
    from public.vendors where organization_id=${org};`));
  const pageSizes = [];
  for (const view of ["all", "active", "inactive", "archived"]) {
    const expected = view === "all" ? canonical : canonical.filter(({ status }) => status === view);
    assert.equal(expected.length, counts[view]);
    let after = null;
    for (let start = 0; start < expected.length; start += pageSize) {
      const result = page(admin, view, after);
      const expectedPage = expected.slice(start, start + pageSize);
      assert.deepEqual(result.summary, counts);
      assert.equal(result.invalidCursor, false);
      assert.deepEqual(result.items.map(({ vendorId: id, displayName, status }) => ({ id, displayName, status })), expectedPage);
      after = result.nextId;
      assert.equal(after, start + pageSize < expected.length ? expectedPage.at(-1).id : null);
      if (view === "all") pageSizes.push(result.items.length);
    }
  }
  assert.deepEqual(pageSizes, [25,25,7]);
  assert.equal(canonical[24].displayName, canonical[25].displayName);
  assert.equal(canonical.at(-1).id, formerVendorId);
  const exact = detail(admin, formerVendorId);
  assert.equal(exact.vendorId, formerVendorId);
  assert.equal(exact.status, "archived");
  assert.equal(exact.email, "vendor@fixture.example.invalid");
  assert.equal(exact.phoneE164, "+14045551234");
  assert.equal(exact.workOrderCount, 2);
  assert.equal(exact.openWorkOrderCount, 1);
  assert.equal(new Date(exact.lastAssignedAt).toISOString(), mostRecent);
  assert.equal(exact.canManage, true);
  assert.deepEqual(command(admin, `get_operator_vendor_management_workspace(${org})`)
    .find(({ vendorId }) => vendorId === formerVendorId), exact);
  assert.equal(assignment(admin).length, counts.active);
  assert.equal(assignment(admin).every(({ status }) => status === "active"), true);
  assert.equal(assignment(admin).some(({ vendorId }) => vendorId === formerVendorId), false);

  const { organizationId: secondId } = JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(
    ${quote(admin.id)},'Other vendor workspace','vendor-directory-other-fixture','property_manager','US','en-US','America/New_York',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef','vendor-directory-second-organization');`));
  const otherOrg = quote(secondId);
  const foreignVendor = sql(`insert into public.vendors(organization_id,display_name) values(${otherOrg},'Other vendor') returning id;`);
  assert.equal(page(admin, "all", null, pageSize, otherOrg).summary.all, 1);
  assert.equal(detail(admin, foreignVendor), null);
  assert.equal(detail(admin, formerVendorId, otherOrg), null);
  assert.equal(detail(admin, randomUUID()), null);
  assert.equal(page(admin, "all", foreignVendor).invalidCursor, true);
  assert.equal(page(admin, "active", formerVendorId).invalidCursor, true);
  assert.throws(() => actor(admin, `set crecy.active_organization_id=${org};
    select public.get_operator_vendor_management_detail(${otherOrg},${quote(foreignVendor)});`), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => page(admin, "retired"), /INVALID_VENDOR_DIRECTORY_REQUEST/);
  assert.throws(() => page(admin, "all", null, 51), /INVALID_VENDOR_DIRECTORY_REQUEST/);

  const auditorId = randomUUID();
  sql(`insert into auth.users(id,email,email_confirmed_at) values(${quote(auditorId)},'auditor@fixture.example.invalid',now());
    insert into public.organization_memberships(organization_id,user_id,role_code,status)
    values(${org},${quote(auditorId)},'read_only_auditor','active');`);
  const auditor = { id: auditorId };
  assert.deepEqual(detail(auditor, formerVendorId), { ...exact, canManage: false });
  assert.equal(page(auditor).items.every(({ canManage }) => canManage === false), true);
  assert.deepEqual(page(predecessor), { summary: { all: 0, active: 0, inactive: 0, archived: 0 },
    items: [], nextId: null, invalidCursor: false });
  assert.equal(detail(predecessor, formerVendorId), null);
  for (const who of [ownerA, resident]) {
    assert.throws(() => page(who), /ORGANIZATION_SCOPE_DENIED/);
    assert.throws(() => detail(who, formerVendorId), /ORGANIZATION_SCOPE_DENIED/);
  }
  sql(`update public.organization_memberships set starts_at=now()-interval '2 days',ends_at=now()-interval '1 day'
    where organization_id=${org} and user_id=${quote(auditorId)};`);
  assert.throws(() => detail(auditor, formerVendorId), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => detail(auditor, formerVendorId, otherOrg), /ORGANIZATION_SCOPE_DENIED/);
  for (const role of ["anon","service_role"]) {
    assert.throws(() => sql(`set role ${role}; select public.get_operator_vendor_management_page(${org},'all',null,25);`), /permission denied/);
    assert.throws(() => sql(`set role ${role}; select public.get_operator_vendor_management_detail(${org},${quote(formerVendorId)});`), /permission denied/);
  }

  const firstPage = page(admin);
  const continuation = page(admin, "all", firstPage.nextId);
  sql(`insert into public.vendors(organization_id,display_name) values(${org},'A vendor added ahead of the cursor');`);
  const afterInsert = page(admin, "all", firstPage.nextId);
  assert.deepEqual(afterInsert.items, continuation.items);
  assert.equal(afterInsert.summary.all, counts.all + 1);
  const activeAnchor = page(admin, "active", null, 5).nextId;
  sql(`update public.vendors set status='inactive' where organization_id=${org} and id=${quote(activeAnchor)};`);
  const stale = page(admin, "active", activeAnchor);
  assert.equal(stale.invalidCursor, true);
  assert.deepEqual(stale.items, []);
  assert.equal(stale.nextId, null);

  console.log(JSON.stringify({ postgres, migrations, totalVendors: counts.all, pageSizes, counts, exactArchivedDetail: true,
    tiedOrdering: true, filterAndForeignCursorRecovery: true, tenantAndRoleChecks: true, assignmentPickerPreserved: true }));
});
