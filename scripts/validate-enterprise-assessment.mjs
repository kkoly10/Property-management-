import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

export async function validateEnterpriseAssessment(db) {
  const adminUser = randomUUID();
  const reviewerUser = randomUUID();
  const outsiderUser = randomUUID();
  const adminActor = randomUUID();
  const reviewerActor = randomUUID();
  const operationKey = randomUUID();
  const email = `assessment-${operationKey}@example.invalid`;
  const rateKey = createHash("sha256").update(email).digest("hex");
  const sourceKey = createHash("sha256").update(`test-${operationKey}`).digest("hex");
  const submit = "select public.submit_enterprise_assessment($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) as receipt";
  const update = "select public.update_enterprise_assessment($1,$2,$3,$4,$5) as result";
  const list = "select public.list_enterprise_assessments() as result";
  const detail = "select public.get_enterprise_assessment($1) as result";
  const input = [operationKey, "Synthetic Enterprise", "Test Contact", email, ["CA", "US"],
    "500_to_999", "10_to_49", "spreadsheets", ["migration"], rateKey, sourceKey];
  const user = async (id, aal = "aal2") => {
    await db.exec("reset role; set role authenticated;");
    await db.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.aal',$2,false)", [id, aal]);
  };

  // Roll back the standalone fixture so it cannot mutate authority state for later tests.
  await db.exec("reset role; begin;");
  try {
    const organizationCount = (await db.query("select count(*) as total from public.organizations")).rows[0].total;
    await db.query("insert into auth.users(id) values ($1),($2),($3)", [adminUser, reviewerUser, outsiderUser]);
    await db.query(`insert into private.platform_actors(id,user_id,platform_role,display_name)
      values ($1,$2,'platform_admin','Synthetic administrator'), ($3,$4,'support_agent','Synthetic reviewer')`,
    [adminActor, adminUser, reviewerActor, reviewerUser]);

    await db.exec("set role service_role;");
    const receipt = (await db.query(submit, input)).rows[0].receipt;
    assert.match(receipt.reference, /^[a-f0-9-]{36}$/);
    assert.deepEqual((await db.query(submit, input)).rows[0].receipt, receipt);

    const expectError = async (query, values, pattern) => {
      // PostgreSQL aborts a transaction on statement error, so keep expected rejections isolated.
      await db.exec("savepoint expected_failure;");
      try {
        await assert.rejects(db.query(query, values), pattern);
      } finally {
        await db.exec("rollback to savepoint expected_failure; release savepoint expected_failure;");
      }
    };
    await expectError(submit, [operationKey, "Different company", ...input.slice(2)], /IDEMPOTENCY_CONFLICT/);
    let expiringReference;
    for (let attempt = 0; attempt < 2; attempt++) {
      const next = [randomUUID(), ...input.slice(1)];
      expiringReference = (await db.query(submit, next)).rows[0].receipt.reference;
      assert.ok(expiringReference);
    }
    assert.equal((await db.query(submit, [randomUUID(), ...input.slice(1)])).rows[0].receipt.rateLimited, true);

    await db.exec("reset role; set role anon;");
    await expectError(submit, input, /permission denied/);
    await expectError(list, [], /permission denied/);

    await user(outsiderUser);
    await expectError(list, [], /NOT_PLATFORM_ACTOR/);
    await user(adminUser, "aal1");
    await expectError(detail, [receipt.reference], /MFA_STEP_UP_REQUIRED/);

    await user(reviewerUser);
    await expectError(detail, [receipt.reference], /ASSESSMENT_NOT_FOUND/);
    assert.equal((await db.query(list)).rows[0].result.items.length, 0);

    await user(adminUser);
    const item = (await db.query(list)).rows[0].result.items.find((row) => row.assessmentId === receipt.reference);
    assert.ok(item);
    assert.equal(item.status, "new");
    assert.equal(Object.hasOwn(item, "contactEmail"), false);
    const assign = [receipt.reference, 1, "assign", reviewerActor, randomUUID()];
    const assigned = (await db.query(update, assign)).rows[0].result;
    assert.equal(assigned.status, "reviewing");
    assert.equal(assigned.revision, 2);
    assert.deepEqual((await db.query(update, assign)).rows[0].result, assigned);
    await expectError(update, [receipt.reference, 1, "close", null, randomUUID()], /ASSESSMENT_REVISION_CHANGED/);

    await user(reviewerUser);
    const assignedDetails = (await db.query(detail, [receipt.reference])).rows[0].result;
    assert.equal(assignedDetails.contactEmail, email);
    assert.equal(assignedDetails.canAssign, false);
    await expectError(update, [receipt.reference, 2, "assign", adminActor, randomUUID()], /NOT_PLATFORM_ADMIN/);
    await expectError(update, [receipt.reference, 2, "handoff", null, randomUUID()], /ASSESSMENT_TRANSITION_UNAVAILABLE/);
    assert.equal((await db.query(update, [receipt.reference, 2, "contact", null, randomUUID()])).rows[0].result.status, "contacted");
    await expectError(update, [receipt.reference, 3, "accept", null, randomUUID()], /NOT_PLATFORM_ADMIN/);

    await user(adminUser);
    const accept = [receipt.reference, 3, "accept", null, randomUUID()];
    const accepted = (await db.query(update, accept)).rows[0].result;
    assert.equal(accepted.status, "accepted");
    assert.deepEqual((await db.query(update, accept)).rows[0].result, accepted);

    await user(reviewerUser);
    assert.equal((await db.query(update, [receipt.reference, 4, "handoff", null, randomUUID()])).rows[0].result.status, "validation_handoff");
    assert.equal((await db.query(update, [receipt.reference, 5, "close", null, randomUUID()])).rows[0].result.status, "closed");
    const closed = (await db.query(detail, [receipt.reference])).rows[0].result;
    assert.ok(closed.acceptedAt);
    assert.ok(closed.validationHandoffAt);
    assert.equal((await db.query(list)).rows[0].result.items.length, 0);
    assert.ok((await db.query("select public.list_enterprise_assessments(true) as result")).rows[0].result.items
      .some((row) => row.assessmentId === receipt.reference));

    await db.exec("reset role;");
    await db.query("update private.platform_actors set status='suspended' where id=$1", [reviewerActor]);
    await user(reviewerUser);
    await expectError(detail, [receipt.reference], /NOT_PLATFORM_ACTOR/);

    await db.exec("reset role;");
    await db.query("update private.enterprise_assessments set expires_at=now()-interval '1 second' where id=$1", [expiringReference]);
    await user(adminUser);
    assert.equal((await db.query(detail, [expiringReference])).rows[0].result.status, "expired");
    await expectError(update, [expiringReference, 1, "close", null, randomUUID()], /ASSESSMENT_NOT_OPEN/);
    await db.exec("reset role;");
    const evidence = (await db.query(`select
      (select count(*) from audit.audit_events where resource_id=$1 and action_code like 'enterprise_assessment.%')::int as audit_count,
      (select count(*) from private.outbox_events where aggregate_id=$1)::int as event_count,
      (select bool_and(organization_id is null and payload::text not like '%'||$2||'%')
        from private.outbox_events where aggregate_id=$1) as scoped`, [receipt.reference, email])).rows[0];
    assert.deepEqual(evidence, { audit_count: 8, event_count: 6, scoped: true });
    assert.equal((await db.query("select count(*) as total from public.organizations")).rows[0].total, organizationCount);
    return { replay: true, rateLimit: true, mfa: true, assignment: true, suspendRevocation: true, history: true, expiry: true, authorizedValidationHandoff: true };
  } finally {
    await db.exec("rollback; reset role; reset request.jwt.claim.sub; reset request.jwt.claim.aal;");
  }
}
