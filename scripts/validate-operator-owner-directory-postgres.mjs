import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_operator_owner_directory";
const pageSize = 25;
const seededOwners = 1105;

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, actor, command, org, admin, predecessor, ownerA, ownerB, resident, owners } = prepareMaintenancePostgresFixture(psql, database);
  const nullableUuid = (id) => id ? quote(id) : "null";
  const page = (who, view = "all", after = null, size = pageSize, organization = org) => command(who,
    `get_operator_owner_directory_page(${organization},${quote(view)},${nullableUuid(after)},${size})`);
  const projected = (who, expression) => JSON.parse(actor(who, `select coalesce(jsonb_agg(to_jsonb(row)),'[]'::jsonb)
    from public.${expression} row;`));

  sql(`insert into public.owner_entities(organization_id,display_name,entity_type,status)
    select ${org},'Synthetic owner '||lpad(((n-1)/3+1)::text,4,'0'),'person',
      case n%5 when 0 then 'archived' when 1 then 'inactive' else 'active' end
    from generate_series(1,${seededOwners}) fixture(n);`);
  const canonical = JSON.parse(sql(`select jsonb_agg(jsonb_build_object('id',id,'name',display_name,'status',status) order by display_name,id)
    from public.owner_entities where organization_id=${org};`));
  const active = canonical.filter(({ status }) => status === "active");
  const history = canonical.filter(({ status }) => status !== "active");
  const summary = { all: 1107, active: 665, history: 442 };
  assert.deepEqual([canonical.length,active.length,history.length], Object.values(summary));

  function traverse(view, expected) {
    const seen = new Set();
    let after = null;
    for (let start = 0; start < expected.length; start += pageSize) {
      const current = page(admin, view, after);
      const expectedPage = expected.slice(start, start + pageSize);
      assert.deepEqual(current.summary, summary);
      assert.deepEqual(current.items.map(({ owner_entity_id: id, display_name: name, status }) => ({ id, name, status })), expectedPage);
      for (const { owner_entity_id: id } of current.items) {
        assert(!seen.has(id), "An owner repeated after advancing a cursor.");
        seen.add(id);
      }
      after = current.nextId;
      assert.equal(after, start + pageSize < expected.length ? expectedPage.at(-1).id : null);
    }
    assert.equal(seen.size, expected.length);
    return Math.ceil(seen.size / pageSize);
  }
  const allPages = traverse("all", canonical);
  assert.equal(canonical[pageSize - 1].name, canonical[pageSize].name);
  const activePages = traverse("active", active);
  const historicalPages = traverse("history", history);
  const late = canonical.at(-1);
  const detail = projected(admin, `get_operator_owner_directory(${org},${quote(late.id)})`);
  assert.equal(detail.length, 1);
  assert.equal(detail[0].owner_entity_id, late.id);
  assert.equal(detail[0].display_name, late.name);
  assert.equal(detail[0].status, late.status);

  const firstPage = page(admin);
  const initialOwner = firstPage.items.find(({ owner_entity_id }) => owner_entity_id === owners[0].ownerEntityId);
  assert.equal(initialOwner.property_count, 1);
  assert.equal(projected(admin, `get_operator_owner_interests(${org},${quote(owners[0].ownerEntityId)})`).length, 1);
  assert.equal(projected(admin, `get_operator_owner_document_recipients(${org})`).length, 2);
  assert.equal(sql(`select has_table_privilege('authenticated','public.owner_entities','select')
    or has_table_privilege('authenticated','public.ownership_interests','select');`), "f");
  assert.deepEqual(page(predecessor), { summary: { all: 0, active: 0, history: 0 }, items: [], nextId: null });
  for (const who of [ownerA, resident]) assert.throws(() => page(who), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => sql(`set role service_role; select public.get_operator_owner_directory_page(${org},'all',null,25);`), /permission denied/);
  assert.throws(() => page(admin,"archived"), /INVALID_OWNER_DIRECTORY_PAGE/);
  assert.throws(() => page(admin,"all",null,51), /INVALID_OWNER_DIRECTORY_PAGE/);
  assert.throws(() => page(admin,"all",randomUUID()), /INVALID_OWNER_DIRECTORY_CURSOR/);
  assert.throws(() => page(admin,"active",history[0].id), /INVALID_OWNER_DIRECTORY_CURSOR/);
  assert.throws(() => page(admin,"history",active[0].id), /INVALID_OWNER_DIRECTORY_CURSOR/);

  const { organizationId: foreignId } = JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(
    ${quote(ownerB.id)},'Other local operator','other-local-operator','property_manager','US','en-US','America/New_York',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef','owner-directory-foreign-organization');`));
  const foreignOrg = quote(foreignId);
  const foreign = sql(`insert into public.owner_entities(organization_id,display_name,entity_type)
    values(${foreignOrg},'Other workspace owner','person') returning id;`);
  assert.equal(page(ownerB,"all",null,pageSize,foreignOrg).summary.all, 1);
  assert.throws(() => page(admin,"all",foreign), /INVALID_OWNER_DIRECTORY_CURSOR/);
  assert.throws(() => page(admin,"all",null,pageSize,foreignOrg), /ORGANIZATION_SCOPE_DENIED/);

  const nextBeforeInsert = page(admin,"all",firstPage.nextId);
  const inserted = sql(`insert into public.owner_entities(organization_id,display_name,entity_type)
    values(${org},'Additional owner before the cursor','person') returning id;`);
  const nextAfterInsert = page(admin,"all",firstPage.nextId);
  assert.deepEqual(nextAfterInsert.items,nextBeforeInsert.items);
  assert.equal(nextAfterInsert.summary.all,summary.all+1);
  assert.equal(page(admin).items[0].owner_entity_id, inserted);

  console.log(JSON.stringify({ postgres, migrations, completeTotals: summary, maxPageSize: pageSize,
    visited: { allPages, activePages, historicalPages }, equalNameBoundary: true, directDetailBeyondOriginalDataLimit: true,
    foreignAndWrongFilterCursorsDenied: true, lateInsertionPreservesCurrentContinuation: true,
    rawTablesAndPortalScopesPreserved: true, documentRecipients: 2 }));
});
