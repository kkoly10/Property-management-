import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const configuredCap = Number(readFileSync(new URL("../supabase/config.toml", import.meta.url), "utf8").match(/^max_rows\s*=\s*(\d+)/m)?.[1]);
assert.equal(configuredCap, 1000);
const nullable = (value) => value === null ? "null" : quote(value);
const noScope = { items: [], total: 0, nextId: null, selected: null, invalidCursor: false, scopeUnavailable: true };

await withLocalPostgres(async ({ psql, postgres }) => {
  const database = "crecy_professional_lease_options";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, actor, command, org, primaryProperty, separateProperty, admin, predecessor, successor, resident, episode } =
    prepareMaintenancePostgresFixture(psql, database, null, { successorRole: "maintenance_coordinator" });
  const primary = quote(primaryProperty);
  const second = quote(separateProperty);
  const lateProperty = randomUUID();
  const lateUnit = randomUUID();
  const sameSortUnits = [randomUUID(), randomUUID()];
  const otherUnit = randomUUID();
  const visibleProperty = { id: lateProperty, name: "ZZ Exact Older Property", currencyCode: "USD", organizationId: org.slice(1, -1) };
  const visibleUnit = { id: lateUnit, propertyId: primaryProperty, unitCode: "ZZ-Exact-Unit" };
  const home = quote(JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(
    ${quote(admin.id)},'Self-managing fixture',${quote(`self-managing-picker-${admin.id.slice(0, 8)}`)},
    'self_managing','US','en-US','America/New_York','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',
    'existing-lease-picker-self-managing');`)).organizationId);

  sql(`insert into public.properties(id,organization_id,operating_entity_id,accounting_book_id,country_profile_id,
      name,property_type,country_code,address_line1,time_zone,status)
    select fixture.id,p.organization_id,p.operating_entity_id,p.accounting_book_id,p.country_profile_id,
      fixture.name,p.property_type,p.country_code,'42 Synthetic Road',p.time_zone,p.status
    from public.properties p cross join (
      select gen_random_uuid() as id,'A Tied Property' as name from generate_series(1,1001)
      union all select ${quote(lateProperty)}::uuid,${quote(visibleProperty.name)}
    ) fixture where p.id=${primary};
    insert into public.units(organization_id,property_id,unit_code)
      select ${org},${primary},'A-'||lpad(n::text,4,'0') from generate_series(1,1001) s(n);
    insert into public.units(id,organization_id,property_id,unit_code) values
      (${quote(lateUnit)},${org},${primary},${quote(visibleUnit.unitCode)}),
      (${quote(sameSortUnits[0])},${org},${primary},'Same'),(${quote(sameSortUnits[1])},${org},${primary},'same'),
      (${quote(otherUnit)},${org},${second},'Other property private unit');
    with documents as (
      insert into public.documents(organization_id,property_id,unit_id,document_type,title)
        select ${org},${primary},${quote(lateUnit)},'signed_lease','A Tied Signed PDF' from generate_series(1,1001)
      returning id
    ) insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
        size_bytes,sha256_hex,original_filename,upload_status)
      select ${org},id,1,'private-documents','fixtures/opaque/'||id::text||'.pdf','application/pdf',124,repeat('a',64),
        'synthetic-tied.pdf','clean' from documents;`);

  function signedFile({ propertyId = primaryProperty, unitId = lateUnit, type = "signed_lease", status = "active",
    title, filename = "fixture-signed.pdf", uploadStatus = "clean", mime = "application/pdf", tenancyId = null }) {
    const doc = { id: randomUUID(), versionId: randomUUID(), versionNumber: 1, propertyId, unitId, title, filename };
    sql(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,status,tenancy_id)
      values(${quote(doc.id)},${org},${quote(propertyId)},${nullable(unitId)},${quote(type)},${quote(title)},${quote(status)},${nullable(tenancyId)});
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
        size_bytes,sha256_hex,original_filename,upload_status)
      values(${quote(doc.versionId)},${org},${quote(doc.id)},1,'private-documents',${quote(`fixtures/opaque/${doc.versionId}`)},
        ${quote(mime)},124,repeat('b',64),${quote(filename)},${quote(uploadStatus)});`);
    return doc;
  }
  const legacy = signedFile({ unitId: null, type: "lease", title: "ZZ Legacy Property Lease", filename: "Exact historical signed.pdf" });
  const active = signedFile({ title: "Unit-specific signed lease" });
  const superseded = signedFile({ title: "BB Existing scan superseded" });
  const currentVersion = randomUUID();
  sql(`insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
      size_bytes,sha256_hex,original_filename,upload_status,supersedes_version_id) values
    (${quote(currentVersion)},${org},${quote(superseded.id)},2,'private-documents',${quote(`fixtures/opaque/${currentVersion}`)},
      'application/pdf',124,repeat('c',64),'latest-quarantined.pdf','quarantined',${quote(superseded.versionId)});`);
  const separate = signedFile({ propertyId: separateProperty, unitId: otherUnit, title: "Other property private PDF" });
  const wrongUnit = signedFile({ unitId: sameSortUnits[0], title: "Same property different unit private PDF" });
  const notPdf = signedFile({ title: "Unusable format", mime: "image/jpeg" });
  const archived = signedFile({ title: "Archived signed source", status: "archived" });
  const attached = signedFile({ unitId: null, title: "Attached signed source", tenancyId: episode.tenancyId });

  const request = (kind, { propertyId = null, unitId = null, query = "", after = null, selected = null, limit = 50, workspace = org } = {}) =>
    `get_professional_existing_lease_options_page(${workspace},${quote(kind)},${nullable(propertyId)},${nullable(unitId)},
      ${quote(query)},${nullable(after)},${nullable(selected)},${limit})`;
  const read = (who, kind, args) => command(who, request(kind, args), "aal1");
  const unitScope = { propertyId: primaryProperty };
  const docScope = { ...unitScope, unitId: lateUnit };

  const oldIds = (who, table, filter, order) => new Set(actor(who, `select id from public.${table} where organization_id=${org}
    and ${filter} order by ${order} limit ${configuredCap};`, "aal1").split("\n"));
  const oldProperties = oldIds(admin, "properties", "status<>'archived'", "name");
  const oldUnits = oldIds(admin, "units", "operational_status='active'", "unit_code");
  const oldDocuments = oldIds(predecessor, "documents", "document_type in ('signed_lease','lease') and status='active' and tenancy_id is null", "title,id");
  for (const [legacyRead, omitted] of [[oldProperties, lateProperty], [oldUnits, lateUnit], [oldDocuments, legacy.id]]) {
    assert.equal(legacyRead.size, configuredCap);
    assert.equal(legacyRead.has(omitted), false);
  }

  function walk(who, kind, args, expected) {
    const ids = [];
    let after = null;
    let pages = 0;
    do {
      const page = read(who, kind, { ...args, after });
      assert.equal(page.total, expected.length);
      assert.equal(page.scopeUnavailable, false);
      assert.equal(page.invalidCursor, false);
      assert.ok(page.items.length > 0 && page.items.length <= 50);
      ids.push(...page.items.map((item) => kind === "documents" ? item.versionId : item.id));
      after = page.nextId;
      pages += 1;
    } while (after && pages < 25);
    assert.equal(after, null);
    assert.deepEqual(ids, expected);
    return { count: ids.length, pages };
  }
  const properties = walk(admin, "properties", {}, sql(`select id from public.properties where organization_id=${org}
    order by lower(name),id;`).split("\n"));
  const units = walk(predecessor, "units", unitScope, sql(`select id from public.units where organization_id=${org}
    and property_id=${primary} order by lower(unit_code),id;`).split("\n"));
  const documents = walk(predecessor, "documents", docScope, sql(`select v.id from public.documents d join public.document_versions v on v.document_id=d.id
    where d.organization_id=${org} and (d.title='A Tied Signed PDF' or d.id in (${quote(legacy.id)},${quote(active.id)}))
    order by lower(d.title),v.id;`).split("\n"));

  const propertiesPage = read(admin, "properties", { query: "Tied", selected: lateProperty });
  assert.equal(propertiesPage.total, 1001);
  assert.deepEqual(propertiesPage.selected, visibleProperty);
  assert.ok(!propertiesPage.items.some(({ id }) => id === lateProperty));
  const unitPage = read(predecessor, "units", { ...unitScope, query: "  SaMe  ", selected: lateUnit });
  assert.deepEqual(unitPage.items.map(({ id }) => id), sameSortUnits.toSorted());
  assert.deepEqual(unitPage.selected, visibleUnit);
  const documentPage = read(predecessor, "documents", { ...docScope, query: "later-not-a-match", selected: legacy.versionId });
  assert.deepEqual(documentPage, { items: [], total: 0, nextId: null, selected: legacy, invalidCursor: false, scopeUnavailable: false });
  assert.deepEqual(read(predecessor, "documents", { ...docScope, query: "historical SIGNED" }).items, [legacy]);
  assert.deepEqual(read(predecessor, "documents", { ...docScope, unitId: sameSortUnits[1], query: "Legacy" }).items, [legacy]);
  assert.deepEqual(read(predecessor, "documents", { ...docScope, query: "Legacy", after: active.versionId }), {
    items: [], total: 1, nextId: null, selected: null, invalidCursor: true, scopeUnavailable: false,
  });
  for (const { versionId } of [superseded, separate, wrongUnit, notPdf, archived, attached, { versionId: currentVersion }]) {
    const page = read(predecessor, "documents", { ...docScope, after: versionId, selected: versionId });
    assert.deepEqual(page, { items: [], total: documents.count, nextId: null, selected: null, invalidCursor: true, scopeUnavailable: false });
  }
  assert.deepEqual(read(predecessor, "documents", { ...docScope, unitId: otherUnit, selected: separate.versionId }), noScope);
  assert.deepEqual(read(predecessor, "units", { propertyId: separateProperty, selected: otherUnit }), noScope);
  assert.equal(read(predecessor, "properties", { selected: lateProperty }).selected, null);
  assert.deepEqual(read(successor, "properties").items, []);
  assert.deepEqual(read(successor, "units", { propertyId: separateProperty }), noScope);
  assert.deepEqual(read(admin, "properties", { workspace: home }), noScope);
  assert.equal(actor(predecessor, `begin read only; select public.${request("documents", { ...docScope, selected: legacy.versionId })}
    -> 'selected' ->> 'versionId'; commit;`, "aal1"), legacy.versionId);
  assert.throws(() => read(resident, "properties"), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => actor(admin, `begin; select set_config('crecy.active_organization_id',${org},true);
    select public.${request("properties", { workspace: home })}; commit;`, "aal1"), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => read(predecessor, "documents", unitScope), /INVALID_EXISTING_LEASE_OPTIONS_REQUEST/);
  assert.throws(() => read(admin, "properties", { limit: 501 }), /INVALID_EXISTING_LEASE_OPTIONS_REQUEST/);
  for (const role of ["anon", "service_role"]) {
    assert.throws(() => sql(`set role ${role}; select public.${request("properties")};`), /permission denied/);
  }

  // Leave the lease capability intact and verify the document lookup still requires document permission.
  sql(`delete from public.role_permissions where role_code='property_manager' and permission_code in ('documents.read','documents.manage');`);
  assert.deepEqual(read(predecessor, "units", { ...unitScope, selected: lateUnit }).selected, visibleUnit);
  assert.deepEqual(read(predecessor, "documents", { ...docScope, selected: legacy.versionId }), noScope);
  assert.deepEqual(read(admin, "documents", { ...docScope, selected: legacy.versionId }).selected, legacy);

  console.log(JSON.stringify({ postgres, migrations, originalCap: configuredCap, properties, units, documents,
    exactPropertyUnitAndLegacyPdfRecovered: true, newestQuarantinedVersionBlocksOlderClean: true,
    stableScopedPagingAndTiedLabels: true, checkedSearchAndScopedAnchors: true, propertyAndDocumentPermissions: true }));
});
