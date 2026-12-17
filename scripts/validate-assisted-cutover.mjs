import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function validateAssistedCutover(db) {
  const [org, owner, other, staff, platform, caseId, entity, book, documentId, versionId, reviewKey] =
    Array.from({ length: 11 }, () => randomUUID());
  const email = `${owner}@example.invalid`;
  const result = async (sql, values) => (await db.query(sql, values)).rows[0].result;
  const state = () => result("select public.get_assisted_cutover_review($1) as result", [org]);
  const record = (receiptId, proof, confirmed = true, operationKey = reviewKey) => result(
    "select public.record_assisted_cutover_review($1,$2,$3,$4,$5,$6) as result",
    [org, caseId, receiptId, proof, confirmed, operationKey]);
  const actor = (id, aal = "aal2") => db.exec(
    `reset role; set role authenticated; set request.jwt.claim.sub='${id}'; set request.jwt.claim.aal='${aal}'; reset crecy.active_organization_id`,
  );
  const expectError = async (operation, pattern) => {
    await db.exec("savepoint cutover_expected_error");
    try {
      await assert.rejects(operation, pattern);
    } finally {
      await db.exec("rollback to savepoint cutover_expected_error; release savepoint cutover_expected_error");
    }
  };

  await db.exec("reset role; reset request.jwt.claims; begin");
  try {
    await db.query(`insert into auth.users(id,email,email_confirmed_at)
      values($1,$2,now()),($3,'other@example.invalid',now()),($4,'staff@example.invalid',now())`,
    [owner, email, other, staff]);
    await db.query(`insert into public.organizations(id,display_name,slug,headquarters_country_code,
        default_locale,default_time_zone,customer_path,created_by)
      values($1,'Synthetic cutover workspace',$1::uuid::text,'US','en-US','UTC','property_manager',$2)`, [org, owner]);
    await db.query("insert into public.organization_memberships(organization_id,user_id,role_code,status) values($1,$2,'org_owner','active')", [org, owner]);
    await db.query(`insert into public.organization_subscriptions(organization_id,plan_code,country_price_book,status)
      values($1,'growth','US','active')`, [org]);
    await db.query(`insert into public.operating_entities(id,organization_id,legal_name,display_name,country_code,entity_type,status,created_by)
      values($1,$2,'Synthetic entity','Synthetic entity','US','company','active',$3)`, [entity, org, owner]);
    await db.query(`insert into public.accounting_books(id,organization_id,operating_entity_id,name,functional_currency_code)
      values($1,$2,$3,'Opening book','USD')`, [book, org, entity]);
    await db.query("insert into private.platform_actors(id,user_id,platform_role) values($1,$2,'support_agent')", [platform, staff]);
    await db.query(`insert into private.enterprise_assessments(id,operation_key,request_hash,company_name,contact_name,contact_email,
      regions,unit_range,property_range,current_system,needs,assigned_actor_id,status,accepted_at,validation_handoff_at)
      values($1,gen_random_uuid(),'synthetic','Synthetic company','Synthetic contact',$2,array['US'],
        '500_to_999','10_to_49','property_software',array['migration'],$3,'validation_handoff',now(),now())`, [caseId, email, platform]);
    await db.query("insert into public.documents(id,organization_id,document_type,title) values($1,$2,'portfolio_import','Synthetic import')",
      [documentId, org]);
    await db.query(`insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,upload_status)
      values($1,$2,$3,1,'private-documents',$1::uuid::text,'text/csv',512,repeat('a',64),'portfolio.csv','clean')`,
    [versionId, org, documentId]);

    await actor(owner);
    await result("select public.claim_assisted_workspace($1,$2,$3) as result", [org, caseId, randomUUID()]);
    const sample = { Property: "Synthetic Terrace", Type: "multifamily", Address: "500 Fixture Avenue", City: "Norfolk", State: "VA",
      Postal: "23510", Country: "US", TZ: "America/New_York", Unit: "1A", First: "Test", Last: "Resident",
      Start: "2026-08-01", Rent: "135000", Freq: "monthly", Currency: "USD", Opening: "90000" };
    const rows = [sample, { ...sample, Unit: "2A", First: "Second", Opening: "0" }];
    const mapping = { propertyName: "Property", propertyType: "Type", addressLine1: "Address", locality: "City", subdivisionCode: "State",
      postalCode: "Postal", countryCode: "Country", timeZone: "TZ", unitCode: "Unit", primaryFirstName: "First",
      primaryLastName: "Last", leaseStartDate: "Start", rentAmountMinor: "Rent", rentFrequency: "Freq", currencyCode: "Currency",
      openingBalanceMinor: "Opening" };
    const created = await result("select public.create_import_job($1,'combined',$2,$3,$4::jsonb,$5::jsonb,$6) as result",
      [org, documentId, versionId, JSON.stringify(Object.keys(sample)), JSON.stringify(rows), randomUUID()]);
    const validated = await result("select public.validate_combined_import($1,$2::jsonb,$3::jsonb) as result",
      [created.importJobId, JSON.stringify(mapping), JSON.stringify({ dedupeMode: "strict", dateLocale: "en-US" })]);
    assert.equal(validated.status, "ready", JSON.stringify(validated));
    const receipt = await result("select public.record_assisted_import_validation($1,$2,0,$3,$4,$5) as result",
      [org, caseId, created.importJobId, validated.validationHash, randomUUID()]);
    assert.deepEqual(await state(), { proof: null, latestReview: null });
    await expectError(() => record(receipt.receiptId, "0".repeat(64)), /ASSISTED_CUTOVER_PROOF_CHANGED/);

    const committed = await result("select public.commit_combined_import($1,$2) as result", [created.importJobId, validated.validationHash]);
    assert.equal(committed.status, "completed", JSON.stringify(committed));
    const proof = (await state()).proof;
    assert.ok(proof, "Expected an exact committed-import proof");
    assert.equal(proof.validationReceiptId, receipt.receiptId);
    assert.equal(proof.reportDocumentId, committed.reportDocumentId);
    assert.equal(proof.sourceVersionId, versionId);
    assert.equal(proof.tenancies, 2);
    assert.equal(proof.properties, 1);
    assert.equal(proof.openingBalances, 1);
    assert.equal(proof.cleanAgreements, 0);
    await expectError(() => record(receipt.receiptId, proof.proofHash, false), /ASSISTED_CUTOVER_REVIEW_CONFIRMATION_REQUIRED/);
    await expectError(() => record(receipt.receiptId, "0".repeat(64)), /ASSISTED_CUTOVER_PROOF_CHANGED/);

    await actor(owner, "aal1");
    await expectError(() => record(receipt.receiptId, proof.proofHash), /MFA_REQUIRED/);
    await actor(other);
    await expectError(state, /ORGANIZATION_SCOPE_DENIED/);
    await actor(owner);
    const saved = await record(receipt.receiptId, proof.proofHash);
    assert.deepEqual(await record(receipt.receiptId, proof.proofHash), saved);
    assert.equal((await state()).latestReview.current, true);
    await actor(staff);
    const milestone = await result("select public.get_assessment_workspace_progress($1) as result", [caseId]);
    assert.equal(milestone.cutoverReviewedAt, saved.recordedAt);
    assert.equal(Object.hasOwn(milestone, "proofHash"), false);
    assert.equal(Object.hasOwn(milestone, "organizationId"), false);

    await db.exec("reset role");
    await db.query(`update public.tenancies t set status='notice_given'
      from private.import_rows r where r.import_job_id=$1 and r.committed_resource_id=t.id and r.row_number=1`,
    [created.importJobId]);
    await actor(owner);
    const next = await state();
    assert.equal(next.latestReview.current, false);
    assert.notEqual(next.proof.proofHash, proof.proofHash);
    await expectError(() => record(receipt.receiptId, proof.proofHash, true, randomUUID()), /ASSISTED_CUTOVER_PROOF_CHANGED/);

    await db.exec("reset role");
    await db.query("update public.document_versions set upload_status='rejected' where id=$1", [versionId]);
    await actor(owner);
    assert.equal((await state()).proof, null);
    await db.exec("reset role");
    assert.equal((await db.query("select count(*)::int as count from private.assisted_cutover_reviews where assessment_id=$1", [caseId])).rows[0].count, 1);
    assert.equal((await db.query("select count(*)::int as count from public.tenancies where organization_id=$1", [org])).rows[0].count, 2);
    return { actualCombinedImport: true, versionedPortfolioProof: true, balancedOpeningReceipt: true, ownerMfa: true,
      durableReplay: true, staleCurrentLeaseContext: true, sourceScanRecheck: true, reviewerMilestoneOnly: true };
  } finally {
    await db.exec("rollback; reset role; reset request.jwt.claim.sub; reset request.jwt.claim.aal; reset crecy.active_organization_id");
  }
}
