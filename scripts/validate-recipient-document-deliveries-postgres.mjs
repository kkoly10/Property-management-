import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_recipient_delivery_register";
const residentKind = "resident_person";
const ownerKind = "owner_entity";
const publishedDisclosure = "esign_consent@1.0.0#260463bcf84a7827";
const toLiteral = (value) => value === null ? "null" : quote(value);
const digest = (value) => createHash("sha256").update(value).digest("hex");

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const schema = replayCurrentSchema(psql, database);
  const primary = prepareMaintenancePostgresFixture(psql, database);
  const { sql, actor, command, admin, resident, ownerA, ownerB } = primary;

  const otherIdentities = Array.from({ length: 5 }, (_, index) => ({
    id: randomUUID(), email: `register-second-workspace-${index}@fixtures.example.invalid`,
  }));
  sql(`insert into auth.users(id,email,email_confirmed_at) values ${otherIdentities
    .map(({ id, email }) => `(${quote(id)},${quote(email)},now())`).join(",")};`);
  const secondary = prepareMaintenancePostgresFixture(psql, database, [...otherIdentities, resident, ownerA]);
  const relationId = (workspace, who, kind) => sql(`select relationship_id from public.user_relationships
    where organization_id=${workspace.org} and user_id=${quote(who.id)} and relationship_type=${quote(kind)};`);
  const seedVersion = (workspace, title) => {
    const documentId = randomUUID();
    const versionId = randomUUID();
    const sha = digest(title);
    sql(`insert into public.documents(id,organization_id,property_id,document_type,title,created_by)
      values(${quote(documentId)},${workspace.org},${workspace.property},'policy',${quote(title)},${quote(workspace.admin.id)});
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
      values(${quote(versionId)},${workspace.org},${quote(documentId)},1,'private-documents',${quote(`fixture/${documentId}.pdf`)},
        'application/pdf',128,${quote(sha)},'addressed-original.pdf',${quote(workspace.admin.id)},'clean');`);
    return { documentId, versionId, sha, title };
  };
  const deliver = (workspace, who, kind, file) => command(workspace.admin, `deliver_document_with_purpose(
    ${workspace.org},${quote(file.versionId)},${quote(kind)},${quote(relationId(workspace, who, kind))},
    'portal',null,${quote(randomUUID())},true)`).documentDeliveryId;
  const residentFile = seedVersion(primary, "Resident original");
  const ownerFile = seedVersion(primary, "Owner original");
  const retainedFile = seedVersion(secondary, "Retained other-workspace original");
  const oldResident = deliver(primary, resident, residentKind, residentFile);
  const oldOwner = deliver(primary, ownerA, ownerKind, ownerFile);
  const siblingOwner = deliver(primary, ownerB, ownerKind, ownerFile);
  const crossAudience = deliver(secondary, ownerA, residentKind, retainedFile);
  const retainedUnsigned = deliver(secondary, resident, residentKind, retainedFile);
  const retainedSigned = deliver(secondary, resident, residentKind, retainedFile);

  const acknowledged = command(resident, `acknowledge_document_delivery(${secondary.org},${quote(retainedUnsigned)},
    'received',${quote(retainedFile.sha)},null,${quote(randomUUID())})`);
  const signRetained = (id) => JSON.parse(sql(`set role service_role; select public.sign_reviewed_document(
    ${quote(resident.id)},${secondary.org},${quote(id)},${quote(retainedFile.versionId)},${quote(retainedFile.sha)},
    'Synthetic Resident',${quote(publishedDisclosure)},${quote(randomUUID())});`));
  const signed = signRetained(retainedSigned);
  assert.equal(signed.documentVersionId, retainedFile.versionId);
  sql(`update public.user_relationships set status='revoked'
    where organization_id=${secondary.org} and user_id=${quote(resident.id)} and relationship_type='resident_person';
    update public.document_deliveries set status='revoked',expires_at='2026-01-01T00:00:00Z' where id=${quote(retainedSigned)};
    update public.document_deliveries set delivered_at='2026-01-01T00:00:00Z'
      where id in (${[oldResident, oldOwner, retainedUnsigned, retainedSigned].map(quote).join(",")});
    insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
      size_bytes,sha256_hex,original_filename,uploaded_by,upload_status,supersedes_version_id)
    values(${primary.org},${quote(residentFile.documentId)},2,'private-documents','fixture/newer-undelivered.pdf','application/pdf',
      128,${quote(digest("newer not delivered"))},'newer-undelivered.pdf',${quote(admin.id)},'clean',${quote(residentFile.versionId)});`);

  function makePopulation(who, kind, file) {
    // Synthetic bulk records only. Six queued ties come first in the pre-existing ordering, with
    // enough other identical timestamps to cross multiple pages and the PostgREST 1,000-row cap.
    sql(`insert into public.document_deliveries(organization_id,document_version_id,recipient_user_id,recipient_relationship_type,
      recipient_relationship_id,delivery_channel,status,delivered_at)
      select ${primary.org},${quote(file.versionId)},${quote(who.id)},${quote(kind)},${quote(relationId(primary, who, kind))},
        case when n<=6 then 'email' else 'portal' end, case when n<=6 then 'queued' else 'delivered' end,
        case when n>6 then '2026-02-01T00:00:00Z'::timestamptz end from generate_series(1,1006) as n;`);
  }
  makePopulation(resident, residentKind, residentFile);
  makePopulation(ownerA, ownerKind, ownerFile);

  const request = (kind, { after = null, exact = null, limit = 25 } = {}) =>
    `get_recipient_document_delivery_page(${toLiteral(kind)},${toLiteral(after)},${toLiteral(exact)},${limit})`;
  const read = (who, kind, input) => command(who, request(kind, input), "aal1");
  const ids = (who, kind, range = "") => JSON.parse(actor(who, `select jsonb_agg(id) from (
    select id from public.document_deliveries where recipient_user_id=${quote(who.id)}
      and recipient_relationship_type=${quote(kind)} order by delivered_at desc nulls first,id desc ${range}
    ) sorted;`, "aal1"));

  function proveCollection(who, kind, old, total) {
    const legacyCapEquivalent = ids(who, kind, "limit 1000");
    assert.equal(legacyCapEquivalent.length, 1000);
    assert.ok(!legacyCapEquivalent.includes(old));

    const all = [];
    let after = null;
    let pages = 0;
    do {
      const page = read(who, kind, { after });
      assert.equal(page.total, total);
      assert.equal(page.invalidCursor, false);
      assert.ok(page.items.length > 0 && page.items.length <= 25);
      all.push(...page.items.map(({ deliveryId }) => deliveryId));
      if (page.nextId) assert.equal(page.nextId, page.items.at(-1).deliveryId);
      assert.ok(++pages <= Math.ceil(total / 25));
      after = page.nextId;
    } while (after);

    assert.deepEqual(all, ids(who, kind));
    assert.equal(new Set(all).size, total);
    assert.ok(all.includes(old));
    assert.equal(pages, Math.ceil(total / 25));

    const fromPendingAnchor = read(who, kind, { limit: 2, after: all[4] });
    assert.deepEqual(fromPendingAnchor.items.map(({ deliveryId }) => deliveryId), all.slice(5, 7));
    assert.equal(fromPendingAnchor.items[0].deliveredAt, null);
    assert.notEqual(fromPendingAnchor.items[1].deliveredAt, null);
    return { total, pages, legacyCapEquivalent: legacyCapEquivalent.length };
  }

  const residentResults = proveCollection(resident, residentKind, oldResident, 1009);
  const ownerResults = proveCollection(ownerA, ownerKind, oldOwner, 1007);
  const exactResident = read(resident, residentKind, { exact: oldResident });
  assert.equal(exactResident.total, null);
  assert.equal(exactResident.nextId, null);
  assert.equal(exactResident.items[0].title, residentFile.title);
  assert.equal(exactResident.items[0].deliveryId, oldResident);
  assert.equal(exactResident.items[0].versionNumber, 1);
  assert.equal(exactResident.items[0].sha256Hex, residentFile.sha);
  assert.equal(exactResident.items[0].uploadStatus, "clean");
  assert.equal(exactResident.items[0].activeRelationship, true);
  assert.equal(exactResident.items[0].signatureRequested, true);
  assert.equal(read(ownerA, ownerKind, { exact: oldOwner }).items[0].title, ownerFile.title);
  assert.equal(read(ownerA, residentKind, { exact: crossAudience }).items[0].title, retainedFile.title);
  assert.equal(read(ownerA, residentKind).total, 1);

  const retained = read(resident, residentKind, { exact: retainedUnsigned }).items[0];
  assert.equal(retained.activeRelationship, false);
  assert.equal(retained.signatureRequested, true);
  assert.equal(retained.sha256Hex, retainedFile.sha);
  assert.deepEqual(retained.acknowledgements, [{ type: "received", acknowledgedAt: acknowledged.acknowledgedAt }]);
  assert.throws(() => signRetained(retainedUnsigned), /DOCUMENT_DELIVERY_FORBIDDEN/);
  const historical = read(resident, residentKind, { exact: retainedSigned }).items[0];
  assert.equal(historical.activeRelationship, false);
  assert.equal(historical.status, "revoked");
  assert.equal(historical.uploadStatus, "clean");
  assert.equal(historical.signature.signatureId, signed.signatureId);
  assert.equal(historical.sha256Hex, retainedFile.sha);
  assert.deepEqual(Object.keys(historical.signature).sort(), ["signatureId", "signedAt", "verificationCode"]);
  const projectedFields = [
    "acknowledgements", "activeRelationship", "deliveredAt", "deliveryId", "documentStatus", "documentType", "expiresAt",
    "organizationId", "sha256Hex", "signature", "signatureRequested", "status", "title", "uploadStatus", "versionNumber",
  ];
  assert.deepEqual(Object.keys(historical).sort(), projectedFields);

  const empty = { items: [], total: null, nextId: null, invalidCursor: false };
  assert.deepEqual(read(resident, residentKind, { exact: crossAudience }), empty);
  assert.deepEqual(read(resident, residentKind, { exact: randomUUID() }), empty);
  assert.deepEqual(read(ownerA, ownerKind, { exact: siblingOwner }), empty);
  assert.deepEqual(read(admin, residentKind, { exact: oldResident }), empty);
  assert.deepEqual(read(ownerA, ownerKind, { exact: crossAudience }), empty);
  for (const after of [crossAudience, siblingOwner, randomUUID()]) {
    assert.deepEqual(read(ownerA, ownerKind, { after }), { ...empty, invalidCursor: true });
  }
  assert.equal(read(admin, residentKind).total, 0);
  assert.throws(() => read(resident, "vendor_contact"), /INVALID_RECIPIENT_DOCUMENT_PAGE/);
  assert.throws(() => read(resident, null), /INVALID_RECIPIENT_DOCUMENT_PAGE/);
  assert.throws(() => read(resident, residentKind, { limit: 51 }), /INVALID_RECIPIENT_DOCUMENT_PAGE/);
  assert.throws(() => read(resident, residentKind, { after: oldResident, exact: oldResident }), /INVALID_RECIPIENT_DOCUMENT_PAGE/);
  assert.throws(() => sql(`set role anon; select public.${request(residentKind)};`), /permission denied/);
  assert.equal(actor(resident, `begin read only; select public.${request(residentKind, { exact: oldResident })}
    ->'items'->0->>'deliveryId'; commit;`, "aal1"), oldResident);
  assert.equal(sql(`select count(*) from private.notification_jobs where template_code in ('document_delivered','document_signed');`), "0");

  console.log(JSON.stringify({
    postgres, schema, resident: residentResults, owner: ownerResults,
    nullTimestampBoundary: true, pinnedVersion: true, actorAndAudienceIsolation: true, crossWorkspaceHistory: true,
    canonicalAcknowledgement: true, signedRevokedHistory: true, freshRevokedRelationshipSignatureDenied: true,
    documentNotificationJobs: 0,
  }));
});
