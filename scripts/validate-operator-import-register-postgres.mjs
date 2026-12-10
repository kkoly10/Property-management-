import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const nullable = (id) => id ? quote(id) : "null";

await withLocalPostgres(async ({ psql, postgres }) => {
  const database = "crecy_operator_import_register";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, actor, command, org, admin, predecessor, resident, previousStaff } = prepareMaintenancePostgresFixture(psql, database);
  const oldest = randomUUID();
  const oldestTitle = "Exact older import source";
  const olderDocument = randomUUID();
  const olderVersion = randomUUID();
  const commonDocument = randomUUID();
  const commonVersion = randomUUID();
  const foreignJob = randomUUID();
  const foreignDocument = randomUUID();
  const foreignVersion = randomUUID();
  const otherOrg = quote(JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(
    ${quote(admin.id)},'Second Import Register Fixture',${quote(`import-register-other-${admin.id.slice(0, 8)}`)},
    'property_manager','US','en-US','America/New_York','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',
    'second-import-register-workspace');`)).organizationId);
  const sources = [
    [olderDocument, olderVersion, org, oldestTitle, "-9 days"],
    [commonDocument, commonVersion, org, "Current import source", "-1 day"],
    [foreignDocument, foreignVersion, otherOrg, "Other workspace private source", "-1 day"],
  ];
  sql(`insert into public.documents(id,organization_id,document_type,title,created_at) values
     ${sources.map(([id, , workspace, title, time]) => `(${quote(id)},${workspace},'property_record',${quote(title)},now()+${quote(time)}::interval)`).join(",")};
     insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
       mime_type,size_bytes,sha256_hex,original_filename,upload_status) values
     ${sources.map(([id, version, workspace]) => `(${quote(version)},${workspace},${quote(id)},1,'private-documents',
       ${quote(`fixture-private/${id}`)},'text/csv',32,repeat('a',64),'fixture.csv','clean')`).join(",")};
     insert into public.documents(organization_id,document_type,title,created_at)
       select ${org},'property_record','Later unrelated document '||n,now() from generate_series(1,1200) as series(n);
     insert into public.import_jobs(id,organization_id,import_type,status,source_document_id,source_document_version_id,summary,created_at) values
       (${quote(oldest)},${org},'portfolio','completed',${quote(olderDocument)},${quote(olderVersion)},
        '{"totals":{"rows":4,"creates":3,"errors":1,"private":"NOT_IN_PROJECTION"},"sourceHeaders":["NOT_IN_PROJECTION"]}',now()-interval '8 days'),
       (${quote(foreignJob)},${otherOrg},'portfolio','ready',${quote(foreignDocument)},${quote(foreignVersion)},'{}',now());
     insert into public.import_jobs(organization_id,import_type,status,source_document_id,source_document_version_id,created_at)
       select ${org},'portfolio',(array['completed','mapping','failed','canceled']::public.import_status[])[(n-1)%4+1],
         ${quote(commonDocument)},${quote(commonVersion)},now()-interval '1 day' from generate_series(1,1200) as series(n);`);

  const request = (workspace, view, after, limit) => `get_operator_import_job_page(${workspace},${quote(view)},${nullable(after)},${limit})`;
  const register = (who, view = "all", after = null, limit = 50, workspace = org) =>
    command(who, request(workspace, view, after, limit), "aal1");
  assert.doesNotMatch(actor(admin, `select id from public.documents where organization_id=${org}
    and property_id is null order by created_at desc limit 1000;`, "aal1"), new RegExp(olderDocument));
  assert.doesNotMatch(actor(admin, `select id from public.import_jobs where organization_id=${org}
    order by created_at desc limit 1000;`, "aal1"), new RegExp(oldest));

  const authoritativeCounts = { total: 1201, completed: 301, attention: 600 };
  const expectedIds = JSON.parse(sql(`select jsonb_agg(id order by created_at desc,id desc) from public.import_jobs where organization_id=${org};`));
  const seen = [];
  let after = null;
  let pages = 0;
  do {
    const result = register(admin, "all", after);
    assert.deepEqual(result.summary, authoritativeCounts);
    assert.equal(result.invalidCursor, false);
    assert.ok(result.items.length > 0 && result.items.length <= 50);
    assert.doesNotMatch(JSON.stringify(result), /NOT_IN_PROJECTION|fixture-private|Other workspace private source/);
    seen.push(...result.items.map(({ id }) => id));
    after = result.nextId;
    pages += 1;
  } while (after && pages < 26);
  assert.equal(after, null);
  assert.equal(pages, 25);
  assert.deepEqual(seen, expectedIds);
  const oldPage = register(admin, "all", seen.at(-2));
  assert.deepEqual(oldPage.items, [{ id: oldest, sourceTitle: oldestTitle, status: "completed", totals: { rows: 4, creates: 3, errors: 1 } }]);
  assert.equal(command(admin, `get_import_job_detail(${org},${quote(oldest)})`, "aal1").sourceDocumentId, olderDocument);

  const completed = register(admin, "completed");
  assert.deepEqual(completed.summary, authoritativeCounts);
  assert.ok(completed.items.every(({ status }) => status === "completed"));
  const attention = register(admin, "attention");
  assert.deepEqual(attention.summary, authoritativeCounts);
  assert.ok(attention.items.every(({ status }) => ["mapping", "failed"].includes(status)));
  assert.deepEqual(register(admin, "completed", attention.nextId), { summary: authoritativeCounts, invalidCursor: true, items: [], nextId: null });
  assert.deepEqual(register(admin, "all", foreignJob), { summary: authoritativeCounts, invalidCursor: true, items: [], nextId: null });
  assert.deepEqual(register(admin, "all", null, 25, otherOrg).items.map(({ id }) => id), [foreignJob]);
  assert.throws(() => actor(admin, `begin; select set_config('crecy.active_organization_id',${org},true);
    select public.${request(otherOrg, "all", null, 25)}; commit;`, "aal1"), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => register(resident), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => register(predecessor), /PROPERTY_SCOPE_DENIED/);
  assert.throws(() => sql(`set role anon; select public.${request(org, "all", null, 25)};`), /permission denied/);
  assert.throws(() => sql(`set role service_role; select public.${request(org, "all", null, 25)};`), /permission denied/);

  sql(`update public.import_jobs set status='ready' where id=${quote(attention.nextId)};`);
  assert.deepEqual(register(admin, "attention", attention.nextId), {
    summary: { ...authoritativeCounts, attention: authoritativeCounts.attention - 1 }, invalidCursor: true, items: [], nextId: null,
  });
  sql(`delete from public.membership_property_scopes where membership_id=${quote(previousStaff.membershipId)};`);
  assert.equal(register(predecessor, "all", seen.at(-2)).items[0].sourceTitle, oldestTitle);
  sql(`delete from public.role_permissions where role_code='property_manager' and permission_code in ('documents.read','documents.manage');`);
  assert.deepEqual(register(predecessor, "all", seen.at(-2)).items,
    [{ id: oldest, sourceTitle: null, status: "completed", totals: { rows: 4, creates: 3, errors: 1 } }]);

  console.log(JSON.stringify({ postgres, migrations, ...authoritativeCounts, pages, tiedJobs: 1200, legacyCapsReproduced: true,
    exactOldTitle: true, scopedTitleFallback: true, stableStatusTotals: true, staleAndForeignCursorDenied: true,
    residentAndScopedActorDenied: true, exactDetail: true }));
});
