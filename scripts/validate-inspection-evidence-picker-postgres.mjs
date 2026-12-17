import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { seedOperatorResidentDirectoryTenancies } from "./operator-resident-directory-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const title = "Move-out evidence";
const nullable = (value) => value === null ? "null" : quote(value);
const checklist = quote(JSON.stringify([{ label: "Bathroom floor", condition: "good" }])) + "::jsonb";
const hash = (filename) => createHash("sha256").update(filename).digest("hex");
const empty = { canAttach: false, items: [], total: 0, nextId: null, selected: null, invalidCursor: false };

await withLocalPostgres(async ({ psql, postgres }) => {
  const database = "crecy_inspection_evidence_picker";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const fixture = prepareMaintenancePostgresFixture(psql, database);
  const { sql, actor, command, org, property, primaryProperty, separateProperty, admin, predecessor, successor, resident, episode } = fixture;
  const tenancy = episode.tenancyId;
  const [sibling] = seedOperatorResidentDirectoryTenancies(fixture, property, 1, "Other household");
  const [outside] = seedOperatorResidentDirectoryTenancies(fixture, quote(separateProperty), 1, "Other property");
  const unitId = (id) => sql(`select unit_id from public.tenancies where id=${quote(id)};`);
  const ownUnit = unitId(tenancy);
  const siblingUnit = unitId(sibling.tenancyId);

  const inspector = randomUUID();
  const reader = { id: randomUUID() };
  sql(`insert into auth.users(id,email,email_confirmed_at) values
       (${quote(reader.id)},'inspection-read-only@example.invalid',now());
    insert into public.role_permissions(role_code,permission_code) values
       ('read_only_auditor','lease.read'),('read_only_auditor','documents.read') on conflict do nothing;
    insert into public.organization_memberships(id,organization_id,user_id,role_code,status)
       values(${quote(inspector)},${org},${quote(reader.id)},'read_only_auditor','active');
    insert into public.membership_property_scopes(organization_id,membership_id,property_id)
       values(${org},${quote(inspector)},${property});`);

  const otherOrganization = quote(JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(
    ${quote(admin.id)},'Other inspection workspace',${quote(`other-inspection-workspace-${admin.id.slice(0, 8)}`)},
    'self_managing','US','en-US','America/New_York','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',
    ${quote(randomUUID())});`)).organizationId);
  const foreignBook = command(admin, `create_operating_entity_and_book(${otherOrganization},'Other inspection LLC',
    'Other inspection entity','US','company','USD','Other inspection book',${quote(randomUUID())})`);
  const foreignProperty = command(admin, `create_property(${otherOrganization},${quote(foreignBook.operatingEntityId)},
    ${quote(foreignBook.accountingBookId)},'US_NATIONAL','Other inspection property','single_family','52 Fixture Lane',null,
    'Richmond','VA','23220','US','America/New_York',${quote(randomUUID())})`).propertyId;

  const inspection = randomUUID();
  const siblingInspection = randomUUID();
  const outsideInspection = randomUUID();
  const save = (inspectionId, tenancyId, expected = 0, finalize = false, who = predecessor) =>
    command(who, `save_tenancy_condition_inspection(${org},${quote(tenancyId)},${quote(inspectionId)},${expected},${quote(randomUUID())},
      'move_out',(now() at time zone 'America/New_York')::date,${checklist},'Synthetic evidence draft',${finalize})`, "aal1");
  assert.equal(save(inspection, tenancy).version, 1);
  assert.equal(save(siblingInspection, sibling.tenancyId).version, 1);
  assert.equal(save(outsideInspection, outside.tenancyId, 0, false, successor).version, 1);

  const request = ({ workspace = org, tenancyId = tenancy, inspectionId = inspection, query = "", after = null, selected = null, limit = 25 } = {}) =>
    `get_condition_inspection_evidence_page(${workspace},${quote(tenancyId)},${quote(inspectionId)},${quote(query)},
      ${nullable(after)},${nullable(selected)},${limit})`;
  const read = (args, who = predecessor) => command(who, request(args), "aal1");
  const legacy = (query = "", who = predecessor) => command(who,
    `get_condition_inspection_evidence(${org},${quote(tenancy)},${quote(inspection)},${quote(query)})`, "aal1");

  function versionSql({ workspace, documentId, versionId, version, filename, uploadStatus, mime }) {
    return `insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
        size_bytes,sha256_hex,original_filename,upload_status) values
      (${quote(versionId)},${workspace},${quote(documentId)},${version},'private-documents',${quote(`fixtures/opaque/${versionId}`)},
        ${quote(mime)},124,${quote(hash(filename))},${quote(filename)},${quote(uploadStatus)});`;
  }
  function source({ workspace = org, propertyId = primaryProperty, unit = null, tenancyId = null, filename,
    uploadStatus = "clean", mime = "application/pdf", status = "active" }) {
    const documentId = randomUUID();
    const versionId = randomUUID();
    sql(`insert into public.documents(id,organization_id,property_id,unit_id,tenancy_id,document_type,title,status)
      values(${quote(documentId)},${workspace},${quote(propertyId)},${nullable(unit)},${nullable(tenancyId)},
        'deposit_evidence',${quote(title)},${quote(status)});
      ${versionSql({ workspace, documentId, versionId, version: 1, filename, uploadStatus, mime })}`);
    return { documentId, versionId, title, version: 1, filename };
  }
  const attachCall = (versionId, tenancyId = tenancy, inspectionId = inspection) =>
    `attach_condition_inspection_evidence(${org},${quote(tenancyId)},${quote(inspectionId)},${quote(versionId)})`;
  const attach = (versionId, tenancyId, inspectionId, who = predecessor) => actor(who,
    `select public.${attachCall(versionId, tenancyId, inspectionId)};`, "aal1");
  const items = Array.from({ length: 52 }, (_, index) => source({
    filename: `inspection-photo-${String(index + 1).padStart(2, "0")}.pdf`, unit: index % 2 ? ownUnit : null,
  }));
  const earlier = items[0];
  const newer = { ...earlier, versionId: randomUUID(), version: 2, filename: "newer-rerender.pdf" };
  sql(versionSql({ workspace: org, ...newer, uploadStatus: "clean", mime: "application/pdf" }));
  items.push(newer);
  const quarantined = source({ filename: "Pending restricted scan.pdf", uploadStatus: "quarantined" });
  const wrongMime = source({ filename: "Wrong format.doc", mime: "application/msword" });
  const archived = source({ filename: "Archived evidence.pdf", status: "archived" });
  const foreign = source({ workspace: otherOrganization, propertyId: foreignProperty, filename: "Foreign workspace private.pdf" });
  const wrongProperty = source({ propertyId: separateProperty, filename: "Foreign property private.pdf" });
  const wrongUnit = source({ unit: siblingUnit, filename: "Wrong unit private.pdf" });
  const otherTenancy = source({ tenancyId: sibling.tenancyId, filename: "Other tenancy private.pdf" });
  const boundElsewhere = source({ filename: "Permanently bound to other tenancy.pdf" });
  attach(boundElsewhere.versionId, sibling.tenancyId, siblingInspection);

  const expectOrder = items.toSorted((left, right) => right.version - left.version || left.versionId.localeCompare(right.versionId));
  const omitted = expectOrder.at(-1);
  const oldChoices = legacy(title).choices;
  assert.equal(oldChoices.length, 30);
  assert.deepEqual(oldChoices.map(({ versionId }) => versionId), expectOrder.slice(0, 30).map(({ versionId }) => versionId));
  assert.ok(!oldChoices.some(({ versionId }) => versionId === omitted.versionId));
  assert.deepEqual(legacy(omitted.filename).choices, []);

  const seen = [];
  let next = null;
  let pages = 0;
  do {
    const page = read({ query: title, after: next });
    assert.equal(page.canAttach, true);
    assert.equal(page.total, items.length);
    assert.equal(page.invalidCursor, false);
    assert.ok(page.items.length > 0 && page.items.length <= 25);
    seen.push(...page.items);
    next = page.nextId;
    pages += 1;
  } while (next && pages < 4);
  assert.equal(next, null);
  assert.equal(pages, 3);
  const toChoice = ({ versionId, title, version, filename }) => ({ versionId, title, version, filename });
  assert.deepEqual(seen, expectOrder.map(toChoice));
  const exact = read({ query: "no matching title", selected: omitted.versionId });
  assert.deepEqual(exact, { ...empty, canAttach: true, selected: toChoice(omitted) });
  assert.deepEqual(read({ query: ` ${omitted.filename.toUpperCase()} ` }).items, [toChoice(omitted)]);
  assert.deepEqual(read({ selected: earlier.versionId }).selected, toChoice(earlier));
  assert.equal(actor(predecessor, `begin read only; select public.${request({ selected: omitted.versionId })}
    -> 'selected' ->> 'versionId'; commit;`, "aal1"), omitted.versionId);

  for (const { versionId } of [quarantined, wrongMime, archived, foreign, wrongProperty, wrongUnit, otherTenancy, boundElsewhere]) {
    assert.deepEqual(read({ selected: versionId, after: versionId }), {
      ...empty, canAttach: true, total: items.length, invalidCursor: true,
    });
  }
  assert.deepEqual(read({ query: "rerender", after: earlier.versionId }), { ...empty, canAttach: true, total: 1, invalidCursor: true });
  assert.deepEqual(read({ selected: omitted.versionId }, reader), empty);
  assert.throws(() => read({}, successor), /INSPECTION_NOT_FOUND/);
  assert.throws(() => read({ tenancyId: outside.tenancyId, inspectionId: outsideInspection }), /INSPECTION_NOT_FOUND/);
  assert.throws(() => read({ tenancyId: sibling.tenancyId }), /INSPECTION_NOT_FOUND/);
  assert.throws(() => read({}, resident), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => read({ workspace: quote(randomUUID()) }, admin), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => actor(admin, `begin; select set_config('crecy.active_organization_id',${org},true);
    select public.${request({ workspace: otherOrganization })}; rollback;`, "aal1"), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => read({ limit: 0 }), /INVALID_INSPECTION_EVIDENCE_PAGE/);
  for (const role of ["anon", "service_role"]) {
    assert.throws(() => sql(`set role ${role}; select public.${request()};`), /permission denied/);
  }

  const anchor = read().nextId;
  attach(anchor);
  assert.deepEqual(read({ after: anchor, selected: anchor }), { ...empty, canAttach: true, total: items.length - 1, invalidCursor: true });
  assert.throws(() => attach(omitted.versionId, tenancy, inspection, reader), /INSPECTION_EVIDENCE_DENIED/);
  attach(omitted.versionId);
  attach(omitted.versionId);
  attach(earlier.versionId);
  assert.equal(read({ selected: omitted.versionId }).selected, null);
  assert.equal(sql(`select evidence_sha256 from private.condition_inspection_evidence where inspection_id=${quote(inspection)}
    and evidence_version_id=${quote(omitted.versionId)};`), hash(omitted.filename));
  const attached = legacy().attached;
  assert.ok(attached.some((file) => file.documentId === omitted.documentId && file.versionId === omitted.versionId && file.available));
  assert.deepEqual(legacy("", reader).attached, attached);
  const alreadyAttached = new Set(attached.map(({ versionId }) => versionId));
  const remaining = expectOrder.filter(({ versionId }) => !alreadyAttached.has(versionId));
  for (const { versionId } of remaining.slice(0, 12 - attached.length)) attach(versionId);
  const full = legacy().attached;
  assert.equal(full.length, 12);
  const thirteenth = remaining[12 - attached.length];
  assert.throws(() => attach(thirteenth.versionId), /INSPECTION_EVIDENCE_LIMIT/);
  assert.equal(save(inspection, tenancy, 1, true).version, 2);
  assert.deepEqual(read({ selected: thirteenth.versionId }), empty);
  assert.deepEqual(legacy("", reader).attached, full);
  assert.throws(() => attach(thirteenth.versionId), /INSPECTION_FINALIZED/);

  console.log(JSON.stringify({ postgres, migrations, legacyChoices: oldChoices.length, eligibleVersions: items.length, pages,
    sameTitleAndDistinctFilenames: true, exactOlderVersionRecovered: true, historicalPinAndReadOnlyPreserved: true,
    closedOrCrossScopeChoicesDenied: true, originalAttachmentLimit: full.length }));
});
