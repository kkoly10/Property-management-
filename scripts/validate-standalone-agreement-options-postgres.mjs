import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const configuredCap = Number(readFileSync(new URL("../supabase/config.toml", import.meta.url), "utf8").match(/^max_rows\s*=\s*(\d+)/m)?.[1]);
assert.equal(configuredCap, 1000);
const nullable = (value) => value === null ? "null" : quote(value);
const noScope = { items: [], total: 0, nextId: null, selected: null, invalidCursor: false, scopeUnavailable: true };
const pageSize = 25;

await withLocalPostgres(async ({ psql, postgres }) => {
  const database = "crecy_standalone_agreement_options";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, actor, command, org, book, primaryProperty, separateProperty, admin, predecessor, resident, episode } =
    prepareMaintenancePostgresFixture(psql, database);
  const primary = quote(primaryProperty);
  const second = quote(separateProperty);
  const lateProperty = { id: randomUUID(), name: "ZZ Exact Review Property" };
  const lateUnit = { id: randomUUID(), code: "ZZ-Exact-Review-Unit", propertyId: primaryProperty,
    property: sql(`select name from public.properties where id=${primary};`) };
  const otherUnitId = randomUUID();
  const caseTiedUnits = [randomUUID(), randomUUID()];
  const home = quote(JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(
    ${quote(admin.id)},'Self-managing agreement fixture',${quote(`self-agreement-picker-${admin.id.slice(0, 8)}`)},
    'self_managing','US','en-US','America/New_York','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',
    'standalone-agreement-picker-self-managing');`)).organizationId);
  const homeBook = command(admin, `create_operating_entity_and_book(
    ${home},'Agreement fixture LLC','Agreement fixture','US','company','USD','Self-managing agreement book',${quote(randomUUID())})`);
  const homePropertyId = command(admin, `create_property(${home},${quote(homeBook.operatingEntityId)},${quote(homeBook.accountingBookId)},
    'US_NATIONAL','Self-managed agreement home','single_family','71 Fixture Park',null,'Richmond','VA','23220','US','America/New_York',
    ${quote(randomUUID())})`).propertyId;
  const homeUnitId = command(admin, `create_unit(${home},${quote(homePropertyId)},null,'Home','Fixture rental',1,1,700,${quote(randomUUID())})`).unitId;

  sql(`insert into public.properties(id,organization_id,operating_entity_id,accounting_book_id,country_profile_id,
      name,property_type,country_code,address_line1,time_zone,status)
    select fixture.id,p.organization_id,p.operating_entity_id,p.accounting_book_id,p.country_profile_id,
      fixture.name,p.property_type,p.country_code,'42 Agreement Fixture Road',p.time_zone,p.status
    from public.properties p cross join (
      select gen_random_uuid() as id,'A Tied Review Property' as name from generate_series(1,51)
      union all select ${quote(lateProperty.id)}::uuid,${quote(lateProperty.name)}
    ) fixture where p.id=${primary};
    insert into public.units(organization_id,property_id,unit_code)
      select ${org},${primary},'A-'||lpad(n::text,4,'0') from generate_series(1,51) s(n);
    insert into public.units(id,organization_id,property_id,unit_code) values
      (${quote(lateUnit.id)},${org},${primary},${quote(lateUnit.code)}),
      (${quote(caseTiedUnits[0])},${org},${primary},'Same'),(${quote(caseTiedUnits[1])},${org},${primary},'same'),
      (${quote(otherUnitId)},${org},${second},'Private other property');
    with parents as (
      insert into public.documents(organization_id,property_id,unit_id,document_type,title)
        select ${org},${primary},${quote(lateUnit.id)},'rental_agreement_source','A Tied Agreement PDF' from generate_series(1,51)
      returning id
    ) insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,upload_status)
      select ${org},id,1,'private-documents','fixtures/opaque/'||id::text||'.pdf','application/pdf',124,repeat('a',64),
        'synthetic-tied.pdf','clean' from parents;
    with unrelated as (
      insert into public.documents(organization_id,property_id,document_type,title)
        select ${org},${second},'property_record','Unrelated property reference '||n from generate_series(1,${configuredCap}) s(n)
      returning id
    ) insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,upload_status)
      select ${org},id,v.number,'private-documents','fixtures/opaque/'||id::text||'-'||v.number||'.pdf','application/pdf',124,repeat('b',64),
        'unrelated-reference.pdf','clean' from unrelated cross join (values (1),(2)) v(number);`);

  function insertVersion(workspace, documentId, version, uploadStatus, mime = "application/pdf", filename = "fixture-agreement.pdf") {
    const id = randomUUID();
    sql(`insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
        size_bytes,sha256_hex,original_filename,upload_status)
      values(${quote(id)},${workspace},${quote(documentId)},${version},'private-documents',${quote(`fixtures/opaque/${id}`)},
        ${quote(mime)},124,repeat('c',64),${quote(filename)},${quote(uploadStatus)});`);
    return id;
  }
  function source({ workspace = org, propertyId = primaryProperty, unitId = lateUnit.id, type = "rental_agreement_source",
    status = "active", title, filename = "fixture-agreement.pdf", uploadStatus = "clean", mime = "application/pdf", tenancyId = null }) {
    const documentId = randomUUID();
    sql(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,status,tenancy_id)
      values(${quote(documentId)},${workspace},${quote(propertyId)},${nullable(unitId)},${quote(type)},${quote(title)},
        ${quote(status)},${nullable(tenancyId)});`);
    const id = insertVersion(workspace, documentId, 1, uploadStatus, mime, filename);
    return { id, documentId, propertyId, unitId, title, version: 1, filename };
  }
  const legacy = source({ unitId: null, title: "ZZ Exact Property-wide Agreement", filename: "Archived wording for review.pdf" });
  const unitSource = source({ title: "Unit-specific agreement PDF" });
  const modernHome = source({ workspace: home, propertyId: homePropertyId, unitId: homeUnitId, title: "Self-managed agreement PDF" });
  const superseded = source({ title: "Earlier clean agreement" });
  const current = insertVersion(org, superseded.documentId, 2, "quarantined");
  const otherProperty = source({ propertyId: separateProperty, unitId: otherUnitId, title: "Other property private agreement" });
  const otherUnit = source({ unitId: caseTiedUnits[0], title: "Other unit private agreement" });
  const wrongType = source({ type: "signed_lease", title: "Existing signed lease" });
  const wrongFormat = source({ mime: "image/jpeg", title: "Unusable format" });
  const archived = source({ status: "archived", title: "Archived agreement source" });
  const attached = source({ unitId: null, title: "Previously attached agreement source", tenancyId: episode.tenancyId });

  const request = (kind, { propertyId = null, unitId = null, query = "", after = null, selected = null, limit = pageSize, workspace = org } = {}) =>
    `get_standalone_agreement_issue_options_page(${workspace},${quote(kind)},${nullable(propertyId)},${nullable(unitId)},
      ${quote(query)},${nullable(after)},${nullable(selected)},${limit})`;
  const read = (kind, args, who = admin, level = "aal2") => command(who, request(kind, args), level);
  const unitScope = { propertyId: primaryProperty };
  const pdfScope = { ...unitScope, unitId: lateUnit.id };

  // The old version query ordered all workspace versions before filtering parents in the app.
  const oldVersionIds = actor(admin, `select id from public.document_versions where organization_id=${org}
    order by version_number desc limit ${configuredCap};`, "aal2").split("\n");
  assert.equal(oldVersionIds.length, configuredCap);
  assert.ok(!oldVersionIds.includes(legacy.id));
  assert.ok(!oldVersionIds.includes(unitSource.id));
  assert.equal(Number(actor(admin, `select count(*) from public.documents where organization_id=${org} and id=${quote(legacy.documentId)};`, "aal2")), 1);

  function walk(kind, args, expected) {
    const ids = [];
    let after = null;
    let pages = 0;
    do {
      const page = read(kind, { ...args, after });
      assert.equal(page.total, expected.length);
      assert.equal(page.scopeUnavailable, false);
      assert.equal(page.invalidCursor, false);
      assert.ok(page.items.length > 0 && page.items.length <= pageSize);
      ids.push(...page.items.map(({ id }) => id));
      after = page.nextId;
      pages += 1;
    } while (after && pages < 5);
    assert.equal(after, null);
    assert.deepEqual(ids, expected);
    return { count: ids.length, pages };
  }
  const properties = walk("properties", {}, sql(`select id from public.properties where organization_id=${org}
    order by lower(name),id;`).split("\n"));
  const units = walk("units", unitScope, sql(`select id from public.units where organization_id=${org}
    and property_id=${primary} order by lower(unit_code),id;`).split("\n"));
  const documents = walk("documents", pdfScope, sql(`select v.id from public.documents d join public.document_versions v on v.document_id=d.id
    where d.organization_id=${org} and (d.title='A Tied Agreement PDF' or d.id in (${quote(legacy.documentId)},${quote(unitSource.documentId)}))
    order by lower(d.title),v.id;`).split("\n"));
  const propertyPage = read("properties", { query: "Tied", selected: lateProperty.id });
  assert.equal(propertyPage.total, 51);
  assert.deepEqual(propertyPage.selected, lateProperty);
  const unitPage = read("units", { ...unitScope, query: "  SaMe  ", selected: lateUnit.id });
  assert.deepEqual(unitPage.items.map(({ id }) => id), caseTiedUnits.toSorted());
  assert.deepEqual(unitPage.selected, lateUnit);
  const page = read("documents", { ...pdfScope, query: "NO MATCH", selected: legacy.id });
  assert.deepEqual(page, { items: [], total: 0, nextId: null, selected: legacy, invalidCursor: false, scopeUnavailable: false });
  assert.deepEqual(read("documents", { ...pdfScope, query: " wording FOR review " }).items, [legacy]);
  assert.deepEqual(read("documents", { ...pdfScope, unitId: caseTiedUnits[1], query: "Exact Property" }).items, [legacy]);
  assert.deepEqual(read("documents", { ...pdfScope, query: "Exact Property", after: unitSource.id }), {
    items: [], total: 1, nextId: null, selected: null, invalidCursor: true, scopeUnavailable: false,
  });
  for (const { id } of [superseded, { id: current }, modernHome, otherProperty, otherUnit, wrongType, wrongFormat, archived, attached]) {
    assert.deepEqual(read("documents", { ...pdfScope, selected: id, after: id }), {
      items: [], total: documents.count, nextId: null, selected: null, invalidCursor: true, scopeUnavailable: false,
    });
  }
  assert.deepEqual(read("documents", { ...pdfScope, unitId: otherUnitId, selected: otherProperty.id }), noScope);
  assert.deepEqual(read("units", { propertyId: homePropertyId, selected: homeUnitId }), noScope);
  assert.deepEqual(read("documents", { workspace: home, propertyId: homePropertyId, unitId: homeUnitId }).items, [modernHome]);
  assert.equal(actor(admin, `begin read only; select public.${request("documents", { ...pdfScope, selected: legacy.id })}
    -> 'selected' ->> 'id'; commit;`, "aal2"), legacy.id);
  assert.throws(() => read("properties", {}, admin, "aal1"), /MFA_REQUIRED/);
  assert.throws(() => read("properties", {}, predecessor, "aal1"), /AGREEMENT_ISSUE_FORBIDDEN/);
  assert.throws(() => read("units", unitScope, predecessor), /AGREEMENT_ISSUE_FORBIDDEN/);
  assert.throws(() => read("properties", {}, resident), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => read("properties", { workspace: quote(randomUUID()) }), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => actor(admin, `begin; select set_config('crecy.active_organization_id',${org},true);
    select public.${request("properties", { workspace: home })}; commit;`, "aal2"), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => read("documents", unitScope), /INVALID_AGREEMENT_ISSUE_OPTIONS_REQUEST/);
  assert.throws(() => read("properties", { limit: 501 }), /INVALID_AGREEMENT_ISSUE_OPTIONS_REQUEST/);
  for (const role of ["anon", "service_role"]) {
    assert.throws(() => sql(`set role ${role}; select public.${request("properties")};`), /permission denied/);
  }

  // Issuance is separate from tenancy activation, with no accounting-book prerequisite.
  sql(`update public.accounting_books set status='restricted' where id=${book};`);
  assert.deepEqual(read("documents", { ...pdfScope, selected: legacy.id }).selected, legacy);
  const agreementId = randomUUID();
  const issue = `issue_rental_agreement(${org},${quote(agreementId)},${quote(lateUnit.id)},${quote(legacy.id)},
    array[${quote(resident.email)}]::text[],14,true)`;
  const mailCountBefore = sql(`select count(*) from private.notification_jobs where organization_id=${org};`);
  assert.deepEqual(command(admin, issue), { agreementId, status: "open", replayed: false });
  insertVersion(org, legacy.documentId, 2, "quarantined");
  assert.equal(read("documents", { ...pdfScope, selected: legacy.id }).selected, null);
  assert.deepEqual(command(admin, issue), { agreementId, status: "open", replayed: true });
  assert.equal(sql(`select source_version_id from private.rental_agreements where id=${quote(agreementId)};`), legacy.id);
  assert.equal(sql(`select count(*) from private.outbox_events where aggregate_id=${quote(agreementId)} and event_type='rental_agreement.issued';`), "1");
  assert.equal(sql(`select count(*) from private.notification_jobs where organization_id=${org};`), mailCountBefore);

  // Both property permissions remain necessary after the owner gate.
  sql(`insert into public.membership_property_scopes(organization_id,membership_id,property_id)
    select organization_id,id,${primary} from public.organization_memberships where organization_id=${org}
      and user_id=${quote(admin.id)} and role_code='org_owner';`);
  assert.deepEqual(read("properties").items.map(({ id }) => id), [primaryProperty]);
  assert.deepEqual(read("units", { propertyId: separateProperty, selected: otherUnitId }), noScope);
  assert.deepEqual(read("documents", { ...pdfScope, selected: unitSource.id }).selected, unitSource);
  sql(`delete from public.role_permissions where role_code='org_owner';
    insert into public.role_permissions(role_code,permission_code) values
      ('org_owner','property.read'),('org_owner','lease.manage'),('org_owner','documents.read');`);
  assert.deepEqual(read("documents", pdfScope), noScope);
  sql(`delete from public.role_permissions where role_code='org_owner' and permission_code='lease.manage';
    insert into public.role_permissions(role_code,permission_code) values ('org_owner','documents.manage');`);
  assert.deepEqual(read("documents", pdfScope), noScope);
  sql(`update auth.users set email_confirmed_at=null where id=${quote(admin.id)};`);
  assert.throws(() => read("properties"), /AGREEMENT_ISSUE_FORBIDDEN/);

  console.log(JSON.stringify({ postgres, migrations, originalVersionCap: oldVersionIds.length, properties, units, documents,
    unrelatedNewerVersionsHidEligibleV1: true, exactPropertyWideVersionAndNativeReplay: true, ownerVerificationAndMfa: true,
    independentPropertyPermissions: true, bothWorkspacePaths: true, noAccountingBookRequirement: true, newMailJobs: 0 }));
});
