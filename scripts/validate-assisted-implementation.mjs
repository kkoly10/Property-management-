import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function validateAssistedImplementation(db) {
  const [org, otherOrg, owner, otherOwner, operator, reviewer, reviewerActor, caseId, document, otherDocument,
    version, otherVersion, job, otherJob, claimKey, validationKey] = Array.from({ length: 16 }, () => randomUUID());
  const currentHash = "a".repeat(64);
  const changedHash = "b".repeat(64);
  const contact = `${owner}@example.invalid`;
  const result = async (sql, params) => (await db.query(sql, params)).rows[0].result;
  const claim = (organizationId = org) => result(
    "select public.claim_assisted_workspace($1,$2,$3) as result", [organizationId, caseId, claimKey]);
  const record = (inputJob = job, hash = currentHash, revision = 0, key = validationKey) => result(
    "select public.record_assisted_import_validation($1,$2,$3,$4,$5,$6) as result", [org, caseId, revision, inputJob, hash, key]);
  const workspace = (organizationId = org) => result("select public.get_assisted_workspace_case($1) as result", [organizationId]);
  const progress = () => result("select public.get_assessment_workspace_progress($1) as result", [caseId]);
  const actor = (id, aal = "aal2") => db.exec(
    `reset role; set role authenticated; set request.jwt.claim.sub='${id}'; set request.jwt.claim.aal='${aal}'; reset crecy.active_organization_id`,
  );
  const expectError = async (operation, pattern) => {
    await db.exec("savepoint assisted_expected_error");
    try {
      await assert.rejects(operation, pattern);
    } finally {
      await db.exec("rollback to savepoint assisted_expected_error; release savepoint assisted_expected_error");
    }
  };

  await db.exec("reset role; reset request.jwt.claims; begin");
  try {
    await db.query(`insert into auth.users(id,email,email_confirmed_at) values
      ($1,$2,now()),($3,'other@example.invalid',now()),($4,'manager@example.invalid',now()),($5,'reviewer@example.invalid',now())`,
    [owner, contact, otherOwner, operator, reviewer]);
    await db.query(`insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,created_by)
      values($1,'Synthetic assisted workspace',$1::uuid::text,'US','en-US','UTC','property_manager',$3),
        ($2,'Other workspace',$2::uuid::text,'US','en-US','UTC','property_manager',$4)`, [org, otherOrg, owner, otherOwner]);
    await db.query(`insert into public.organization_memberships(organization_id,user_id,role_code,status)
      values($1,$3,'org_owner','active'),($2,$3,'org_owner','active'),($2,$4,'org_owner','active'),($1,$5,'property_manager','active')`,
    [org, otherOrg, owner, otherOwner, operator]);
    await db.query("insert into private.platform_actors(id,user_id,platform_role) values($1,$2,'support_agent')", [reviewerActor, reviewer]);
    await db.query(`insert into private.enterprise_assessments(id,operation_key,request_hash,company_name,contact_name,contact_email,regions,
      unit_range,property_range,current_system,needs,assigned_actor_id,status,accepted_at,validation_handoff_at)
      values($1,gen_random_uuid(),'synthetic','Synthetic company','Synthetic contact',$2,array['US'],
        '500_to_999','10_to_49','property_software',array['migration'],$3,'validation_handoff',now(),now())`,
    [caseId, contact, reviewerActor]);
    for (const [organizationId, documentId, versionId, importJobId] of [
      [org, document, version, job], [otherOrg, otherDocument, otherVersion, otherJob],
    ]) {
      await db.query("insert into public.documents(id,organization_id,document_type,title) values($1,$2,'import_source','Synthetic import')",
        [documentId, organizationId]);
      await db.query(`insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,upload_status)
        values($1,$2,$3,1,'private-documents',$1::uuid::text,'text/csv',1,repeat('a',64),'fixture.csv','clean')`,
      [versionId, organizationId, documentId]);
      await db.query(`insert into public.import_jobs(id,organization_id,import_type,status,
          source_document_id,source_document_version_id,validation_hash,validated_at)
        values($1,$2,'combined','ready',$3,$4,$5,now())`, [importJobId, organizationId, documentId, versionId, currentHash]);
    }

    await actor(otherOwner);
    await expectError(() => claim(otherOrg), /ASSISTED_ASSESSMENT_UNAVAILABLE/);
    await actor(operator);
    await expectError(claim, /WORKSPACE_OWNER_REQUIRED/);
    await actor(owner, "aal1");
    await expectError(claim, /MFA_REQUIRED/);
    await actor(owner);
    await db.exec(`set crecy.active_organization_id='${otherOrg}'`);
    await expectError(claim, /ORGANIZATION_SCOPE_DENIED/);
    await actor(owner);
    assert.deepEqual(await workspace(), { workspaceCase: null });
    await expectError(record, /ASSISTED_ASSESSMENT_UNAVAILABLE/);

    const linked = await claim();
    assert.equal(linked.assessmentId, caseId);
    assert.deepEqual(await claim(), linked);
    await actor(owner);
    await expectError(() => claim(otherOrg), /ASSISTED_ASSESSMENT_UNAVAILABLE/);
    await actor(owner);
    await expectError(() => record(otherJob), /ASSISTED_IMPORT_VALIDATION_CHANGED/);
    await expectError(() => record(job, changedHash), /ASSISTED_IMPORT_VALIDATION_CHANGED/);
    const recorded = await record();
    assert.equal(recorded.revision, 1);
    assert.deepEqual(await record(), recorded);
    assert.equal((await workspace()).workspaceCase.latestValidation.current, true);
    await expectError(() => record(job, currentHash, 0, randomUUID()), /ASSISTED_VALIDATION_REVISION_CHANGED/);
    await expectError(() => record(job, currentHash, 1, validationKey), /IDEMPOTENCY_CONFLICT/);
    await expectError(progress, /NOT_PLATFORM_ACTOR/);

    await actor(reviewer);
    const milestone = await progress();
    assert.ok(Object.keys(milestone).every((key) => ["claimedAt", "cutoverReviewedAt", "validationCurrent", "validationRecordedAt"].includes(key)));
    assert.equal(milestone.cutoverReviewedAt ?? null, null);
    assert.equal(milestone.validationCurrent, true);
    await expectError(workspace, /ORGANIZATION_SCOPE_DENIED/);

    await db.exec("reset role");
    await db.query("update public.import_jobs set validation_hash=$1 where id=$2", [changedHash, job]);
    await actor(owner);
    const stale = (await workspace()).workspaceCase.latestValidation;
    assert.equal(stale.current, false);
    assert.equal(stale.validationHash, currentHash);
    await expectError(() => record(job, currentHash, 1, randomUUID()), /ASSISTED_IMPORT_VALIDATION_CHANGED/);
    assert.equal((await record(job, changedHash, 1, randomUUID())).revision, 2);

    await db.exec("reset role");
    await db.query("update private.enterprise_assessments set status='closed' where id=$1", [caseId]);
    await actor(owner);
    const history = (await workspace()).workspaceCase;
    assert.equal(history.acceptingValidation, false);
    assert.equal(history.latestValidation.validationHash, changedHash);
    await expectError(() => record(job, changedHash, 2, randomUUID()), /ASSISTED_ASSESSMENT_UNAVAILABLE/);

    await db.exec("reset role");
    assert.deepEqual((await db.query("select status,committed_at from public.import_jobs where id=$1", [job])).rows[0],
      { status: "ready", committed_at: null });
    assert.equal((await db.query("select count(*)::int as total from private.assisted_validation_receipts where assessment_id=$1", [caseId])).rows[0].total, 2);
    assert.equal((await db.query("select count(*)::int as total from private.outbox_events where aggregate_id=$1", [caseId])).rows[0].total, 3);
    return { exactEmail: true, ownerMfa: true, selectedWorkspace: true, exactValidation: true, durableReceipts: true,
      noImportCommit: true, privateReviewerProjection: true };
  } finally {
    await db.exec("rollback; reset role; reset request.jwt.claim.sub; reset request.jwt.claim.aal; reset crecy.active_organization_id");
  }
}
