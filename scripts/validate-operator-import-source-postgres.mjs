import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const nullable = (id) => id ? quote(id) : "null";
const xlsx = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const eligibleMime = ["text/csv", "application/vnd.ms-excel", xlsx].map(quote).join(",");

await withLocalPostgres(async ({ psql, postgres }) => {
  const database = "crecy_operator_import_source";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, actor, command, org, admin, predecessor, resident, primaryProperty, previousStaff } =
    prepareMaintenancePostgresFixture(psql, database);
  const old = randomUUID();
  const propertyDocument = randomUUID();
  const noCleanSheet = randomUUID();
  const foreign = randomUUID();
  const foreignWorkspace = quote(JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(
    ${quote(admin.id)},'Second Fixture Workspace',${quote(`second-workspace-${admin.id.slice(0, 8)}`)},'property_manager',
    'US','en-US','America/New_York','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',
    'second-source-workspace');`)).organizationId);

  sql(`insert into public.documents(id,organization_id,property_id,document_type,title,created_at) values
    (${quote(old)},${org},null,'property_record','Older eligible spreadsheet',now()-interval '9 days'),
    (${quote(propertyDocument)},${org},${quote(primaryProperty)},'property_record','Property source',now()),
    (${quote(noCleanSheet)},${org},null,'property_record','Pending or not tabular',now()),
    (${quote(foreign)},${foreignWorkspace},null,'property_record','Other workspace source',now());

    with documents as (
      insert into public.documents(organization_id,document_type,title,created_at)
      select ${org},'property_record','Tied source fixture '||n,now()-interval '2 days'
      from generate_series(1,1200) as series(n) returning id,title
    )
    insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,upload_status)
    select ${org},id,1,'private-documents','fixture-private/'||id,
      case when (split_part(title,' ',4))::int <= 57 then 'application/vnd.ms-excel' else 'application/pdf' end,
      32,repeat('a',64),'fixture-source.xls','clean' from documents;

    insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,upload_status)
    select ${org},${quote(old)},n,'private-documents','fixture-private/'||${quote(old)}||'/'||n,
      case when n in (1041,1044) then ${quote(xlsx)} when n=1043 then 'application/pdf' else 'text/csv' end,
      32,repeat('b',64),case when n=1041 then 'exact-source.xlsx' else 'revision-'||n end,
      case when n=1042 then 'quarantined' when n=1044 then 'rejected' else 'clean' end
    from generate_series(1,1044) as series(n);

    insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,upload_status) values
      (${org},${quote(propertyDocument)},1,'private-documents','fixture-private/property','text/csv',32,repeat('c',64),'property.csv','clean'),
      (${org},${quote(noCleanSheet)},1,'private-documents','fixture-private/pending','text/csv',32,repeat('c',64),'pending.csv','scanning'),
      (${foreignWorkspace},${quote(foreign)},1,'private-documents','fixture-private/foreign','text/csv',32,repeat('c',64),'foreign.csv','clean');`);

  const sourceRequest = (workspace, afterId, exactId, limit) =>
    `get_operator_import_source_page(${workspace},${nullable(afterId)},${nullable(exactId)},${limit})`;
  const sourcePage = (who, afterId = null, exactId = null, limit = 25, workspace = org) =>
    command(who, sourceRequest(workspace, afterId, exactId, limit), "aal1");

  const legacyDocumentPage = actor(admin, `select id from public.documents where organization_id=${org}
    and property_id is null order by created_at desc limit 1000;`, "aal1");
  assert.doesNotMatch(legacyDocumentPage, new RegExp(old));
  const expected = JSON.parse(sql(`select jsonb_agg(id order by created_at desc,id desc) from public.documents d
    where d.organization_id=${org} and d.property_id is null and exists (
      select 1 from public.document_versions v where v.document_id=d.id and v.upload_status='clean' and v.mime_type in (${eligibleMime})
    );`));

  const found = [];
  let afterId = null;
  let pages = 0;
  do {
    const page = sourcePage(admin, afterId);
    assert.equal(page.invalidCursor, false);
    assert.ok(page.items.length > 0 && page.items.length <= 25);
    assert.doesNotMatch(JSON.stringify(page), /fixture-private\/|storagePath|storageBucket/);
    found.push(...page.items.map(({ id }) => id));
    afterId = page.nextId;
    pages += 1;
  } while (afterId && pages < 4);
  assert.equal(afterId, null);
  assert.equal(pages, 3);
  assert.deepEqual(found, expected);
  assert.equal(found.at(-1), old);

  const exact = sourcePage(admin, null, old);
  const version = actor(admin, `select id from public.document_versions where document_id=${quote(old)}
    and upload_status='clean' and mime_type in (${eligibleMime}) order by version_number desc limit 1;`, "aal1");
  assert.deepEqual(exact, { items: [{ id: old, title: "Older eligible spreadsheet", filename: "exact-source.xlsx",
    versionId: version, versionNumber: 1041 }], nextId: null, invalidCursor: false });
  for (const id of [foreign, propertyDocument, noCleanSheet, randomUUID()]) {
    assert.deepEqual(sourcePage(admin, null, id), { items: [], nextId: null, invalidCursor: false });
    assert.deepEqual(sourcePage(admin, id), { items: [], nextId: null, invalidCursor: true });
  }
  assert.equal(sourcePage(admin, null, foreign, 25, foreignWorkspace).items[0].id, foreign);
  assert.throws(() => actor(admin, `begin; select set_config('crecy.active_organization_id',${org},true);
    select public.${sourceRequest(foreignWorkspace, null, foreign, 25)}; commit;`, "aal1"), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => sourcePage(resident), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => sourcePage(predecessor), /PROPERTY_SCOPE_DENIED/);
  assert.throws(() => sourcePage(admin, old, foreign), /INVALID_IMPORT_SOURCE_REQUEST/);
  assert.throws(() => sourcePage(admin, null, null, 51), /INVALID_IMPORT_SOURCE_REQUEST/);
  assert.throws(() => sql(`set role anon; select public.${sourceRequest(org, null, null, 25)};`), /permission denied/);
  assert.throws(() => sql(`set role service_role; select public.${sourceRequest(org, null, null, 25)};`), /permission denied/);
  assert.equal(sql("select has_schema_privilege('authenticated','private','usage');"), "f");

  const first = sourcePage(admin);
  sql(`update public.document_versions set upload_status='rejected' where document_id=${quote(first.nextId)};`);
  assert.equal(sourcePage(admin, first.nextId).invalidCursor, true);

  // The gateway can satisfy the portfolio gate but must still observe both table RLS policies.
  sql(`delete from public.membership_property_scopes where membership_id=${quote(previousStaff.membershipId)};`);
  assert.equal(sourcePage(predecessor, null, old).items[0].versionId, version);
  sql(`delete from public.role_permissions where role_code='property_manager' and permission_code in ('documents.read','documents.manage');`);
  assert.deepEqual(sourcePage(predecessor, null, old), { items: [], nextId: null, invalidCursor: false });
  assert.equal(sql("select count(*) from public.import_jobs;"), "0");

  console.log(JSON.stringify({ postgres, migrations, eligibleSources: found.length, pages, olderVersion: exact.items[0].versionNumber,
    legacyCapReproduced: true, stableTies: true, actorRls: true, noPrivateSchemaGrant: true,
    malformedOrStaleCursorDenied: true, crossWorkspaceAndPropertyScope: true, importWrites: 0 }));
});
