import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

export async function validatePortfolioExport(db) {
  const [organizationId, otherId, ownerId, otherOwnerId, scopedId, documentId, otherDocumentId, versionId, pendingId, otherVersionId] =
    Array.from({ length: 10 }, () => randomUUID());
  const prepare = (id = organizationId, includeOriginals = true) => db.query(
    "select public.prepare_portfolio_export($1,$2) as result", [id, includeOriginals]);
  const authorize = (receipt, hash = receipt.snapshotSha256) => db.query(
    "select public.authorize_portfolio_export_download($1,$2,$3) as result", [organizationId, receipt.exportId, hash]);
  const setActor = (actor, aal = "aal2") => db.exec(
    `reset role; set role authenticated; set request.jwt.claim.sub='${actor}'; set request.jwt.claim.aal='${aal}'; reset crecy.active_organization_id;`,
  );
  const expectError = async (operation, pattern) => {
    await db.exec("savepoint expected_rejection");
    try {
      await assert.rejects(operation, pattern);
    } finally {
      await db.exec("rollback to savepoint expected_rejection; release savepoint expected_rejection");
    }
  };
  await db.exec("reset role; reset request.jwt.claims; begin");
  try {
    await db.query("insert into auth.users(id) values ($1),($2),($3)", [ownerId, otherOwnerId, scopedId]);
    await db.query(`insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,
        default_time_zone,customer_path,status,settings,created_by)
      values($1,'Local portfolio',$1::uuid::text,'US','en-US','UTC','property_manager','closed','{"privateNote":"do-not-export"}',$3),
        ($2,'Unrelated portfolio',$2::uuid::text,'US','en-US','UTC','property_manager','active','{}',$4)`,
    [organizationId, otherId, ownerId, otherOwnerId]);
    await db.query(`insert into public.organization_memberships(organization_id,user_id,role_code,status)
      values($1,$2,'org_owner','active'),($1,$3,'property_manager','active'),($4,$5,'org_owner','active')`,
    [organizationId, ownerId, scopedId, otherId, otherOwnerId]);
    await db.query(`insert into public.documents(id,organization_id,document_type,title)
      values($1,$2,'lease','Historical lease'),($3,$4,'lease','Foreign lease')`, [documentId, organizationId, otherDocumentId, otherId]);
    await db.query(`insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,upload_status)
      values($1,$4,$5,1,'private-documents','synthetic/original.pdf','application/pdf',5,repeat('a',64),'original.pdf','clean'),
        ($2,$4,$5,2,'private-documents','synthetic/quarantine.pdf','application/pdf',5,repeat('b',64),'pending.pdf','quarantined'),
        ($3,$6,$7,1,'private-documents','foreign/secret.pdf','application/pdf',5,repeat('c',64),'secret.pdf','clean')`,
    [versionId, pendingId, otherVersionId, organizationId, documentId, otherId, otherDocumentId]);

    await db.exec("set role anon");
    await expectError(prepare, /permission denied/);
    await setActor(scopedId);
    await expectError(prepare, /WORKSPACE_OWNER_REQUIRED/);
    await setActor(ownerId, "aal1");
    await expectError(prepare, /MFA_REQUIRED/);
    await setActor(otherOwnerId);
    await expectError(prepare, /ORGANIZATION_SCOPE_DENIED/);
    await setActor(ownerId);
    await db.exec(`set crecy.active_organization_id='${otherId}'`);
    await expectError(prepare, /ORGANIZATION_SCOPE_DENIED/);
    await setActor(ownerId);

    const receipt = (await prepare()).rows[0].result;
    assert.equal(receipt.snapshotSha256, createHash("sha256").update(receipt.snapshotText).digest("hex"));
    const snapshot = JSON.parse(receipt.snapshotText);
    assert.equal(snapshot.exportId, receipt.exportId);
    assert.equal(snapshot.organizationId, organizationId);
    assert.equal(snapshot.datasets.organization[0].status, "closed");
    assert.deepEqual(snapshot.datasets.documents.map((row) => row.id), [documentId]);
    assert.deepEqual(snapshot.datasets.document_versions.map((row) => row.id).sort(), [pendingId, versionId].sort());
    assert.equal(snapshot.datasets.document_versions.find((row) => row.id === pendingId).original_included, false);
    assert.equal(receipt.files.length, 1);
    assert.equal(receipt.files[0].versionId, versionId);
    assert.doesNotMatch(receipt.snapshotText, /do-not-export|synthetic\/original\.pdf|Foreign lease|foreign\/secret\.pdf/);
    await expectError(prepare, /PORTFOLIO_EXPORT_RATE_LIMITED/);
    assert.equal((await authorize(receipt)).rows[0].result, true);
    assert.equal((await authorize(receipt, "0".repeat(64))).rows[0].result, false);

    await db.exec("reset role");
    await db.query("update public.document_versions set upload_status='rejected' where id=$1", [versionId]);
    await setActor(ownerId);
    assert.equal((await authorize(receipt)).rows[0].result, false);
    await db.exec("reset role");
    await db.query("update public.organization_memberships set status='suspended' where organization_id=$1 and user_id=$2",
      [organizationId, ownerId]);
    await setActor(ownerId);
    await expectError(() => authorize(receipt), /ORGANIZATION_SCOPE_DENIED/);

    await setActor(otherOwnerId);
    const dataOnly = (await prepare(otherId, false)).rows[0].result;
    assert.deepEqual(dataOnly.files, []);
    assert.equal(JSON.parse(dataOnly.snapshotText).datasets.document_versions[0].original_included, false);

    await db.exec("reset role");
    const audit = await db.query(`select after_data from audit.audit_events
      where organization_id=$1 and action_code='portfolio_export.snapshot_prepared'`, [organizationId]);
    assert.equal(audit.rows.length, 1);
    assert.deepEqual(audit.rows[0].after_data.versionIds, [versionId]);
    assert.equal(audit.rows[0].after_data.snapshotSha256, receipt.snapshotSha256);
    return { selectedOwnerOnly: true, closedWorkspace: true, exactOriginals: true, digest: true, revocation: true, scanRecheck: true };
  } finally {
    await db.exec("rollback; reset role; reset request.jwt.claim.sub; reset request.jwt.claim.aal; reset crecy.active_organization_id");
  }
}
