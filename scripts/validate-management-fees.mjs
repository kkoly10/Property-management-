/**
 * Management fees. The invariants: a posted fee is a balanced DR 3905 / CR 4100 pair on the property;
 * owner statements show it as the management fee, split across co-owners, and the owners' combined net
 * drops by exactly the fee; a reversal puts every statement number back. Runs in one rolled-back
 * transaction against the owner statement fixture (two owners at 50/50, August 2026 income).
 */
export async function validateManagementFees(db, {
  assert, expectDatabaseError, organizationId, otherOrganizationId, bookId, propertyId, ownerEntityA, ownerEntityB,
  admin, coordinator, resident, ownerA,
}) {
  const as = (user) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${user}'; set request.jwt.claim.aal='aal2'`);
  const result = async (sql, params = []) => (await db.query(sql, params)).rows[0].result;
  const read = async (start, end, user = admin, org = organizationId) => (await as(user), await result(
    "select public.get_property_management_fee($1,$2,$3::date,$4::date) as result", [org, propertyId, start, end]));
  const setPolicy = async (kind, rate, flat, version, key, user = admin) => (await as(user), await result(
    "select public.set_management_fee_policy($1,$2,$3,$4,$5,$6,$7) as result", [organizationId, propertyId, kind, rate, flat, version, key]));
  const post = async (start, end, amount, key, user = admin, org = organizationId) => (await as(user), await result(
    "select public.post_management_fee($1,$2,$3::date,$4::date,$5,$6) as result", [org, propertyId, start, end, amount, key]));
  const reverse = async (postingId, reason, key, user = admin) => (await as(user), await result(
    "select public.reverse_management_fee($1,$2,$3,$4) as result", [organizationId, postingId, reason, key]));
  const draft = async (ownerEntityId) => (await as(admin), await result(
    "select public.get_owner_statement_draft($1,$2,$3,$4,'2026-08-01','2026-08-31') as result",
    [organizationId, bookId, ownerEntityId, propertyId]));
  const both = async () => { const a = await draft(ownerEntityA); const b = await draft(ownerEntityB); return { a, b,
    income: a.incomeMinor + b.incomeMinor, fee: a.managementFeeMinor + b.managementFeeMinor, net: a.netOwnerPositionMinor + b.netOwnerPositionMinor }; };
  let refusals = 0;
  const refuse = async (label, thunk, message) => {
    await db.exec("savepoint fee_refusal");
    try { await expectDatabaseError(thunk, message); } catch (error) { throw new Error(`${label}: ${error.message}`); }
    finally { await db.exec("rollback to savepoint fee_refusal; release savepoint fee_refusal"); }
    refusals += 1;
  };

  await db.exec("reset role; begin");
  try {
    // Later fixtures add two 0.01% owners for all of 2026 without rebalancing; start them in September
    // (inside this rolled-back transaction) so August is the clean 50/50 split this test reasons about.
    await db.query(`update public.ownership_interests set effective_from='2026-09-01'
      where property_id=$1 and owner_entity_id not in ($2,$3) and effective_from<='2026-08-31'
        and coalesce(effective_to,'9999-12-31')>='2026-09-01'`, [propertyId, ownerEntityA, ownerEntityB]);
    const locked = (await db.query(`select count(*)::int as n from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='private' and c.relname in ('management_fee_policies','management_fee_postings') and c.relrowsecurity
        and not has_table_privilege('authenticated',c.oid,'SELECT') and not has_table_privilege('anon',c.oid,'SELECT')`)).rows[0].n;
    assert(locked === 2, "The management fee tables are readable by a browser role or lack row-level security.");
    const empty = await read("2026-08-01", "2026-08-31");
    assert(empty.policy === null && empty.quote.postable === false && empty.quote.blockedReason === "no_policy" && empty.canManage,
      "A property with no fee policy offered a fee to post.");
    await refuse("Posting without a policy", () => post("2026-08-01", "2026-08-31", 100, "fee-post-0000"), "NO_MANAGEMENT_FEE_POLICY");

    const policy = await setPolicy("percent_of_income", 800, null, 0, "fee-policy-0001");
    assert(policy.version === 1, "Setting the first fee policy did not create version 1.");
    const replayPolicy = await setPolicy("percent_of_income", 800, null, 0, "fee-policy-0001");
    assert(JSON.stringify(replayPolicy) === JSON.stringify(policy), "Replaying the policy change did not return the saved answer.");
    await refuse("A stale policy version", () => setPolicy("flat_per_period", null, 100, 0, "fee-policy-0002"), "VERSION_CONFLICT");
    await refuse("A 60% fee", () => setPolicy("percent_of_income", 6000, null, 1, "fee-policy-0003"), "INVALID_MANAGEMENT_FEE_POLICY");
    await refuse("A percent policy with a flat amount", () => setPolicy("percent_of_income", 800, 100, 1, "fee-policy-0004"), "INVALID_MANAGEMENT_FEE_POLICY");

    const before = await both();
    const quote = (await read("2026-08-01", "2026-08-31")).quote;
    const expected = Math.round(before.income * 0.08);
    assert(quote.basisMinor === before.income && quote.amountMinor === expected && quote.postable,
      `The 8% quote (${quote.amountMinor} on ${quote.basisMinor}) does not match the statement income (${before.income}).`);
    await refuse("An amount the person did not see", () => post("2026-08-01", "2026-08-31", expected + 1, "fee-post-0001"), "MANAGEMENT_FEE_CHANGED");
    await refuse("A period that has not ended", () => post("2026-12-01", "2026-12-31", expected, "fee-post-0002"), "MANAGEMENT_FEE_PERIOD_NOT_OVER");
    await refuse("A period over a year long", () => post("2025-01-01", "2026-08-31", expected, "fee-post-0006"), "INVALID_MANAGEMENT_FEE_PERIOD");

    const posted = await post("2026-08-01", "2026-08-31", expected, "fee-post-0003");
    const replay = await post("2026-08-01", "2026-08-31", expected, "fee-post-0003");
    assert(posted.amountMinor === expected && JSON.stringify(replay) === JSON.stringify(posted), "Posting or replaying the fee failed.");
    await db.exec("reset role");
    const legs = (await db.query(`select a.account_code,e.debit_minor::bigint as debit,e.credit_minor::bigint as credit,e.property_id
      from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id
      where e.journal_transaction_id=$1 order by a.account_code`, [posted.journalTransactionId])).rows;
    assert(legs.length === 2 && legs[0].account_code === "3905" && Number(legs[0].debit) === expected
      && legs[1].account_code === "4100" && Number(legs[1].credit) === expected && legs.every((leg) => leg.property_id === propertyId),
      `The fee did not post as DR 3905 / CR 4100 on the property: ${JSON.stringify(legs)}`);
    const traces = (await db.query(`select
      (select count(*)::int from audit.audit_events where action_code='management_fee.posted' and resource_id=$1) as audits,
      (select count(*)::int from private.outbox_events where event_type='management_fee.posted' and aggregate_id=$1) as events`, [propertyId])).rows[0];
    assert(traces.audits === 1 && traces.events === 1, `Expected one audit row and one event for one fee, got ${JSON.stringify(traces)}.`);

    const after = await both();
    assert(after.fee - before.fee === expected && before.net - after.net === expected && after.income === before.income,
      "Owner statements did not show the fee as the management fee and lower the owners' net by exactly the fee.");
    assert(Math.abs((after.a.managementFeeMinor - before.a.managementFeeMinor) - (after.b.managementFeeMinor - before.b.managementFeeMinor)) <= 1,
      "The fee was not split evenly between the two 50/50 owners.");

    const blocked = (await read("2026-08-15", "2026-09-15")).quote;
    assert(blocked.postable === false && blocked.blockedReason === "already_posted" && blocked.overlappingPosting.postingId === posted.postingId,
      "An overlapping period was offered for posting.");
    await refuse("An overlapping period", () => post("2026-08-15", "2026-09-15", 1, "fee-post-0004"), "MANAGEMENT_FEE_PERIOD_OVERLAP");
    await refuse("The same key for a different period", () => post("2026-07-01", "2026-07-31", expected, "fee-post-0003"), "IDEMPOTENCY_CONFLICT");

    // Who may do what: accountants post, property managers only read, maintenance staff, owners,
    // residents, other workspaces and signed-out callers get nothing.
    const accountant = "c9400000-0000-4000-8000-000000000096";
    const manager = "c9400000-0000-4000-8000-000000000097";
    await db.exec("reset role");
    await db.query("insert into auth.users(id,email,email_confirmed_at) values ($1,'fee-accountant@example.test',now()),($2,'fee-manager@example.test',now())", [accountant, manager]);
    await db.query(`insert into public.organization_memberships(organization_id,user_id,role_code,status)
      values ($1,$2,'accountant','active'),($1,$3,'property_manager','active')`, [organizationId, accountant, manager]);
    assert((await read("2026-08-01", "2026-08-31", manager)).canManage === false, "A property manager was offered fee changes.");
    await refuse("A property manager posted a fee", () => post("2026-07-01", "2026-07-31", 1, "fee-post-0101", manager), "PROPERTY_SCOPE_DENIED");
    await refuse("A property manager changed the policy", () => setPolicy("none", null, null, 1, "fee-policy-0101", manager), "PROPERTY_SCOPE_DENIED");
    await refuse("Maintenance staff read fees", () => read("2026-08-01", "2026-08-31", coordinator), "PROPERTY_SCOPE_DENIED");
    await refuse("An owner read fees", () => read("2026-08-01", "2026-08-31", ownerA), "PROPERTY_SCOPE_DENIED");
    await refuse("A resident posted a fee", () => post("2026-07-01", "2026-07-31", 1, "fee-post-0102", resident), "PROPERTY_SCOPE_DENIED");
    await refuse("A fee in another workspace", () => post("2026-07-01", "2026-07-31", 1, "fee-post-0103", accountant, otherOrganizationId), "PROPERTY_NOT_FOUND");
    await refuse("A signed-out caller", () => db.exec("reset role; set role anon").then(() => db.query(
      "select public.post_management_fee($1,$2,'2026-07-01','2026-07-31',1,'fee-post-0104')", [organizationId, propertyId])), "permission denied");

    await refuse("A reversal with no reason", () => reverse(posted.postingId, "   ", "fee-reverse-0000", accountant), "INVALID_MANAGEMENT_FEE_REVERSAL");
    const reversed = await reverse(posted.postingId, "Charged the wrong rate", "fee-reverse-0001", accountant);
    assert(reversed.reversedAt && reversed.reversalReason === "Charged the wrong rate", "The reversal was not recorded.");
    await refuse("Reversing twice", () => reverse(posted.postingId, "Again", "fee-reverse-0002", accountant), "MANAGEMENT_FEE_ALREADY_REVERSED");
    const restored = await both();
    // Every amount goes back; the statement fingerprint differs only because two reversal lines now exist.
    const amounts = (s) => [s.a, s.b].map((d) => [d.incomeMinor, d.expenseMinor, d.managementFeeMinor, d.netOwnerPositionMinor]);
    assert(JSON.stringify(amounts(restored)) === JSON.stringify(amounts(before)),
      `Reversing the fee did not put the owner statements back: ${JSON.stringify(amounts(before))} vs ${JSON.stringify(amounts(restored))}`);

    // After a reversal the period can be charged again, here as a flat fee.
    const flat = await setPolicy("flat_per_period", null, 25000, 1, "fee-policy-0005", accountant);
    const flatQuote = (await read("2026-08-01", "2026-08-31", accountant)).quote;
    assert(flat.version === 2 && flatQuote.amountMinor === 25000 && flatQuote.basisMinor === null && flatQuote.postable,
      "A flat fee policy did not quote its flat amount for a period whose fee was reversed.");
    await post("2026-08-01", "2026-08-31", 25000, "fee-post-0005", accountant);
    assert((await both()).fee - before.fee === 25000, "The flat fee did not reach the owner statements.");

    return { posted: 2, reversed: 1, refusals };
  } finally {
    await db.exec("rollback; reset role");
  }
}
