import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

await withLocalPostgres(async ({ psql, postgres }) => {
  const database = "crecy_operator_property_register";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, actor, command, org, book, admin, predecessor, successor, ownerA, resident, primaryProperty, separateProperty } =
    prepareMaintenancePostgresFixture(psql, database);

  const batchSize = 1200;
  sql(`update public.properties set status='active' where id=${quote(primaryProperty)};
    update public.properties set name='ZZZ Retained property',status='archived' where id=${quote(separateProperty)};
    insert into public.properties(organization_id,operating_entity_id,accounting_book_id,country_profile_id,
      name,property_type,country_code,locality,address_line1,time_zone,status)
    select organization_id,operating_entity_id,accounting_book_id,country_profile_id,
      'Portfolio fixture',property_type,country_code,locality,'Fixture Street '||n,time_zone,
      (case when n%2=0 then 'active' else 'archived' end)::public.property_status
    from public.properties cross join generate_series(1,${batchSize}) as sequence(n) where id=${quote(primaryProperty)};
    insert into public.units(organization_id,property_id,unit_code,operational_status)
    select ${org},${quote(primaryProperty)},'Fixture-'||n,
      (case when n<=1024 then 'active' else 'retired' end)::public.unit_operational_status
    from generate_series(1,1030) as sequence(n);`);

  const register = (who, view = "all", after = null, limit = 50, workspace = org) => command(who,
    `get_operator_property_register_page(${workspace},${quote(view)},${after ? quote(after) : "null"},${limit})`, "aal1");
  const expectedSummary = { all: 1202, active: 601, archived: 601 };
  const expectedIds = JSON.parse(sql(`select jsonb_agg(id order by name,id) from public.properties where organization_id=${org};`));
  const pageOne = register(admin);
  assert.deepEqual(pageOne.summary, expectedSummary);
  assert.equal(pageOne.items[0].id, primaryProperty);
  assert.equal(pageOne.items[0].unitCount, 1025);
  assert.equal(pageOne.items[0].currencyCode, "USD");
  assert.equal(pageOne.items[0].bookName, sql(`select name from public.accounting_books where id=${book};`));

  const seen = [];
  let page = pageOne;
  let pages = 0;
  for (;;) {
    assert.deepEqual(page.summary, expectedSummary);
    assert.equal(page.invalidCursor, false);
    seen.push(...page.items.map(({ id }) => id));
    pages += 1;
    if (!page.nextId) break;
    assert.ok(pages < 26);
    page = register(admin, "all", page.nextId);
  }
  assert.equal(pages, 25);
  assert.deepEqual(seen, expectedIds);
  assert.equal(page.items.at(-1).id, separateProperty);
  assert.equal(page.items.at(-1).name, "ZZZ Retained property");

  const primary = register(predecessor, "active");
  assert.deepEqual(primary.summary, { all: 1, active: 1, archived: 0 });
  assert.deepEqual(primary.items.map(({ id, unitCount }) => [id, unitCount]), [[primaryProperty, 1025]]);
  assert.deepEqual(register(predecessor, "archived").items, []);
  assert.equal(register(predecessor, "all", separateProperty).invalidCursor, true);
  const archive = register(successor, "archived");
  assert.deepEqual(archive.summary, { all: 1, active: 0, archived: 1 });
  assert.deepEqual(archive.items.map(({ id }) => id), [separateProperty]);
  assert.equal(register(successor, "active", separateProperty).invalidCursor, true);
  assert.equal(register(admin, "archived", primaryProperty).invalidCursor, true);
  const archivePage = register(admin, "archived");
  sql(`update public.properties set status='inactive' where id=${quote(archivePage.nextId)};`);
  assert.equal(register(admin, "archived", archivePage.nextId).invalidCursor, true);

  assert.throws(() => register(resident), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => register(ownerA), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => register(admin, "all", null, 50, quote(randomUUID())), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => actor(admin, `set crecy.active_organization_id=${org};
    select public.get_operator_property_register_page(${quote(randomUUID())},'all',null,25);`), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => register(admin, "all", null, 51), /INVALID_PROPERTY_REGISTER_REQUEST/);
  for (const role of ["anon", "service_role"]) {
    assert.throws(() => sql(`set role ${role}; select public.get_operator_property_register_page(${org},'all',null,25);`), /permission denied/);
  }
  console.log(JSON.stringify({ postgres, migrations, properties: seen.length, pages, unitCount: pageOne.items[0].unitCount,
    totals: expectedSummary, tiedNames: batchSize, exactPropertyScope: true, roleAndCursorChecks: true }));
});
