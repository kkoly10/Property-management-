import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function validateOnboardingSetup(db) {
  const [owner, outsider, unverified] = Array.from({ length: 3 }, randomUUID);
  const readIntent = "select public.get_signup_pricing_intent($1) as result";
  const readDraft = "select public.get_workspace_book_setup($1) as result";
  const saveDraft = "select public.save_workspace_book_setup_draft($1,$2,$3::jsonb) as result";
  const complete = "select public.complete_workspace_book_setup($1,$2,$3,$4,'US','company','USD',$5,$6) as result";
  const result = async (sql, params = []) => (await db.query(sql, params)).rows[0].result;
  const actor = async (id) => {
    await db.exec("reset role; set role authenticated");
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
  };
  const expectError = async (sql, params, pattern) => {
    await db.exec("savepoint setup_rejection");
    try {
      await assert.rejects(result(sql, params), pattern);
    } finally {
      await db.exec("rollback to savepoint setup_rejection; release savepoint setup_rejection");
    }
  };

  await db.exec("reset role; begin");
  try {
    await db.query(
      "insert into auth.users(id,email_confirmed_at) values ($1,now()),($2,now()),($3,null)",
      [owner, outsider, unverified],
    );
    await db.exec("set role service_role");
    const createIntent = "select public.create_signup_pricing_intent($1,'property_manager','pro','CA','annual') as result";
    const intent = await result(createIntent, [owner]);
    const unverifiedIntent = await result(createIntent, [unverified]);
    await actor(unverified);
    assert.equal(await result(readIntent, [unverifiedIntent]), null);
    await actor(outsider);
    assert.equal(await result(readIntent, [intent]), null);
    await actor(owner);
    assert.deepEqual(await result(readIntent, [intent]), {
      customerPath: "property_manager", country: "CA", period: "annual", plan: "pro", organizationId: null,
    });

    await db.exec("reset role; set role service_role");
    const workspace = "select public.create_organization_from_signup_intent($1::uuid,$2,$3,$4,'property_manager','US','en-US','America/New_York','fixture-consent-version',$1::uuid::text) as result";
    const workspaceArgs = [intent, owner, "Synthetic management company", `onboarding-${owner}`];
    await expectError(workspace, [intent, outsider, ...workspaceArgs.slice(2)], /SIGNUP_INTENT_UNAVAILABLE/);
    const receipt = await result(workspace, workspaceArgs);
    assert.deepEqual(await result(workspace, workspaceArgs), receipt);
    assert.equal(receipt.trial.planCode, "growth");

    const organizationId = receipt.organizationId;
    await actor(outsider);
    await expectError(readDraft, [organizationId], /WORKSPACE_SETUP_UNAVAILABLE/);
    await expectError(saveDraft, [organizationId, 0, "{}"], /WORKSPACE_SETUP_UNAVAILABLE/);
    await actor(owner);
    const savedPricing = await result("select public.get_workspace_setup_pricing($1) as result", [organizationId]);
    assert.deepEqual(savedPricing, { country: "CA", period: "annual", plan: "pro" });
    assert.deepEqual(await result(readDraft, [organizationId]), { revision: 0, fields: {}, receipt: null });
    const fields = { legalName: "Partially entered legal name", countryCode: "US", entityType: "company" };
    assert.deepEqual(await result(saveDraft, [organizationId, 0, JSON.stringify(fields)]), { revision: 1 });
    assert.deepEqual(await result(readDraft, [organizationId]), { revision: 1, fields, receipt: null });
    await expectError(saveDraft, [organizationId, 0, "{}"], /WORKSPACE_SETUP_REVISION_CHANGED/);
    await expectError(saveDraft, [organizationId, 1, '{"unrecognizedField":"value"}'], /INVALID_WORKSPACE_SETUP_DRAFT/);

    const operation = randomUUID();
    const bookArgs = [organizationId, 1, "Synthetic original legal name", "Synthetic display", "Operating book", operation];
    await expectError(complete, [organizationId, 0, ...bookArgs.slice(2)], /WORKSPACE_SETUP_REVISION_CHANGED/);
    const book = await result(complete, bookArgs);
    assert.match(book.accountingBookId, /^[a-f0-9-]{36}$/);
    await expectError(complete, [...bookArgs.slice(0, 4), "Changed book input", operation], /IDEMPOTENCY_CONFLICT/);
    await expectError(complete, [...bookArgs.slice(0, 5), randomUUID()], /WORKSPACE_BOOK_ALREADY_SETUP/);

    await db.exec("reset role");
    await db.query("delete from private.idempotency_records where organization_id=$1 and route='CreateOperatingEntityAndBook'", [organizationId]);
    await actor(owner);
    assert.deepEqual(await result(complete, bookArgs), book);
    assert.deepEqual(await result(readDraft, [organizationId]), { revision: 2, fields: {}, receipt: book });
    await db.exec("reset role");
    const count = await result("select count(*)::integer as result from public.accounting_books where organization_id=$1", [organizationId]);
    assert.equal(count, 1);
    await db.query("insert into public.organization_memberships(organization_id,user_id,role_code,status) values($1,$2,'org_owner','active')", [organizationId, outsider]);
    await db.query("update public.organization_memberships set status='revoked' where organization_id=$1 and user_id=$2", [organizationId, owner]);
    await actor(owner);
    await expectError(readDraft, [organizationId], /WORKSPACE_SETUP_UNAVAILABLE/);
    await expectError(complete, bookArgs, /WORKSPACE_SETUP_UNAVAILABLE/);
    return { verifiedPricingIntent: true, staleRevisionBlocked: true, durableBookReceipt: true, revokedSetupBlocked: true };
  } finally {
    await db.exec("reset role; rollback");
  }
}
