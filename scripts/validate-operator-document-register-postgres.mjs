import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const nullable = (value) => value ? quote(value) : "null";

await withLocalPostgres(async ({ psql, postgres }) => {
  const database = "crecy_operator_document_register";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const seeded = prepareMaintenancePostgresFixture(psql, database, null, { successorRole: "maintenance_coordinator" });
  const { sql, command, org, admin, predecessor, successor, resident, primaryProperty, separateProperty } = seeded;
  const older = randomUUID();
  const cleanElsewhere = randomUUID();
  const pendingElsewhere = randomUUID();
  const organizationDocument = randomUUID();
  const photo = randomUUID();
  const missingVersion = randomUUID();
  const spec = [
    [older, primaryProperty, "signed_lease", "Older exact record", "-2 days"],
    [cleanElsewhere, separateProperty, "policy", "Other property clean", "-3 days"],
    [pendingElsewhere, separateProperty, "policy", "Other property pending", "-3 days"],
    [organizationDocument, null, "policy", "Organization-wide file", "-3 days"],
    [photo, primaryProperty, "rental_listing_photo", "Public listing photo", "-1 hour"],
    [missingVersion, primaryProperty, "property_record", "File with no versions", "-1 hour"],
  ];
  const fields = (id, property, type, title, created) =>
    `(${quote(id)},${org},${nullable(property)},${quote(type)},${quote(title)},now()+${quote(created)}::interval)`;
  sql(`insert into public.documents(id,organization_id,property_id,document_type,title,created_at) values
    ${spec.map((row) => fields(...row)).join(",")};
    with new_documents as (
      insert into public.documents(organization_id,property_id,document_type,title,created_at)
      select ${org},${quote(primaryProperty)},'property_record','Tied record '||sequence,now()-interval '1 day'
      from generate_series(1,1200) as series(sequence) returning id,title
    )
    insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,upload_status)
    select ${org},id,1,'private-documents','fixture-private/'||id,'application/pdf',32,repeat('a',64),'fixture.pdf',
      (array['clean','quarantined','scanning','rejected'])[(split_part(title,' ',3)::integer-1)%4+1]
    from new_documents;
    insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,upload_status)
    select ${org},${quote(older)},n,'private-documents','fixture-private/'||${quote(older)}||'/'||n,
      'application/pdf',32,repeat('b',64),'revision-'||n||'.pdf','clean'
      from generate_series(1,1040) as series(n);`);
  for (const [id, upload] of [[cleanElsewhere, "clean"], [pendingElsewhere, "quarantined"],
    [organizationDocument, "clean"], [photo, "clean"]]) {
    sql(`insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,upload_status)
      values(${org},${quote(id)},1,'private-documents',${quote(`fixture-private/${id}`)},
        'application/pdf',32,repeat('c',64),'fixture.pdf',${quote(upload)});`);
  }

  const register = (actor, view = "all", afterId = null, documentId = null, limit = 50, workspace = org) => command(actor,
    `get_operator_document_register_page(${workspace},${quote(view)},${nullable(afterId)},${nullable(documentId)},${limit})`, "aal1");
  const expectedIds = JSON.parse(sql(`select jsonb_agg(id order by created_at desc,id desc) from public.documents d
    where d.organization_id=${org} and d.property_id=${quote(primaryProperty)} and d.title<>'Public listing photo'
      and exists(select 1 from public.document_versions v where v.document_id=d.id);`));
  const seen = [];
  let after = null;
  let pages = 0;
  do {
    const response = register(predecessor, "all", after);
    assert.deepEqual(response.summary, { stored: 1202, clean: 302, pending: 600, rejected: 300 });
    assert.equal(response.invalidCursor, false);
    assert.ok(response.items.length > 0 && response.items.length <= 50);
    assert.ok(response.items.every(({ propertyId, canManage }) => propertyId === primaryProperty && canManage));
    assert.doesNotMatch(JSON.stringify(response), /fixture-private\/|storagePath|storageBucket/);
    seen.push(...response.items.map(({ id }) => id));
    after = response.nextId;
    pages += 1;
  } while (after && pages < 26);
  assert.equal(after, null);
  assert.equal(pages, 25);
  assert.deepEqual(seen, expectedIds);
  assert.equal(seen.at(-1), older);

  const exact = register(predecessor, "all", null, older).items;
  assert.equal(exact.length, 1);
  assert.equal(exact[0].originalFilename, "revision-1040.pdf");
  assert.equal(exact[0].versionNumber, 1040);
  assert.equal(exact[0].versionId, sql(`select id from public.document_versions where document_id=${quote(older)} and version_number=1040;`));
  assert.deepEqual(register(predecessor, "all", null, cleanElsewhere).items, []);
  assert.deepEqual(register(predecessor, "all", null, organizationDocument).items, []);
  assert.deepEqual(register(admin, "all", null, photo).items, []);
  assert.deepEqual(register(admin, "all", null, missingVersion).items, []);
  assert.equal(register(admin, "all", null, organizationDocument).items.length, 1);
  assert.deepEqual(register(admin).summary, { stored: 1205, clean: 304, pending: 601, rejected: 300 });

  const readOnly = register(successor);
  assert.deepEqual(readOnly.summary, { stored: 2, clean: 1, pending: 1, rejected: 0 });
  assert.equal(readOnly.items.length, 2);
  assert.ok(readOnly.items.every(({ propertyId, canManage }) => propertyId === separateProperty && !canManage));
  assert.equal(register(predecessor, "all", cleanElsewhere).invalidCursor, true);
  const pending = register(predecessor, "pending");
  assert.ok(pending.items.every(({ uploadStatus }) => ["quarantined", "scanning"].includes(uploadStatus)));
  assert.equal(register(predecessor, "clean", pending.nextId).invalidCursor, true);
  sql(`update public.document_versions set upload_status='clean' where document_id=${quote(pending.nextId)};`);
  assert.equal(register(predecessor, "pending", pending.nextId).invalidCursor, true);
  assert.ok(register(predecessor, "rejected").items.every(({ uploadStatus }) => uploadStatus === "rejected"));
  assert.throws(() => register(resident), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => register(predecessor, "all", null, null, 50, quote(randomUUID())), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => register(admin, "invalid"), /INVALID_DOCUMENT_REGISTER_REQUEST/);

  console.log(JSON.stringify({ postgres, migrations, scopedDocuments: seen.length, pages, olderVersion: exact[0].versionNumber,
    stableTies: true, totalsIndependentOfPage: true, exactVersionAndScope: true,
    mismatchedAndStaleCursorRejected: true, residentAccessDenied: true }));
});
