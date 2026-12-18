/**
 * Rent roll and receivable aging. The invariant that matters: for every tenancy, the aging buckets add
 * up to exactly what the ledger says is owed, so the report can never disagree with a resident's ledger.
 * Runs in one rolled-back transaction.
 */
export async function validateRentRoll(db, {
  assert, expectDatabaseError, organizationId, otherOrganizationId, tenancyId, admin, coordinator, resident, ownerA,
}) {
  const as = (user) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${user}'; set request.jwt.claim.aal='aal2'`);
  const result = async (sql, params = []) => (await db.query(sql, params)).rows[0].result;
  const report = async (user = admin, org = organizationId) => (await as(user), await result(
    "select public.get_operator_rent_roll($1) as result", [org]));
  let refusals = 0;
  const refuse = async (label, thunk, message) => {
    await db.exec("savepoint roll_refusal");
    try { await expectDatabaseError(thunk, message); } catch (error) { throw new Error(`${label}: ${error.message}`); }
    finally { await db.exec("rollback to savepoint roll_refusal; release savepoint roll_refusal"); }
    refusals += 1;
  };
  const bucketSum = (tenancy) => Object.values(tenancy.aging).reduce((sum, value) => sum + Number(value), 0);
  const findTenancy = (roll) => roll.units.find((row) => row.tenancy?.tenancyId === tenancyId)?.tenancy;

  await db.exec("reset role; begin");
  try {
    const before = await report();
    const tenancies = [...before.units.map((row) => row.tenancy).filter(Boolean), ...before.formerTenancies.map((row) => row.tenancy)];
    assert(tenancies.length > 0 && before.units.length >= tenancies.length - before.formerTenancies.length,
      "The rent roll returned no tenancies for a workspace that has them.");
    for (const tenancy of tenancies) {
      assert(bucketSum(tenancy) === Number(tenancy.balanceMinor),
        `Aging buckets (${bucketSum(tenancy)}) disagree with the ledger balance (${tenancy.balanceMinor}) for ${tenancy.tenancyId}.`);
    }
    assert(before.formerTenancies.every((row) => row.tenancy.status === "closed"), "A current tenancy was listed as a former one.");
    assert(before.units.every((row) => !row.tenancy || row.tenancy.status !== "closed"), "A closed tenancy was listed on a unit.");

    const start = findTenancy(before);
    assert(start, "The fixture tenancy is missing from the rent roll.");
    const ledger = await result("select public.get_operator_tenancy_ledger($1,$2,10) as result", [organizationId, tenancyId]);
    assert(Number(ledger.balanceMinor) === Number(start.balanceMinor), "The rent roll balance differs from the tenancy ledger page.");
    const deposit = await result("select public.get_tenancy_deposit($1,$2) as result", [organizationId, tenancyId]);
    assert(Number(deposit.heldMinor) === Number(start.depositHeldMinor), "The rent roll deposit differs from the deposit register.");
    assert(start.rentMinor > 0 && start.rentCadence && start.householdName && start.currencyCode === "USD",
      "The rent roll line is missing rent, cadence, household or currency.");

    // Charges 45 and 100 days late, and one not yet due, land in the matching buckets.
    const asOf = before.units.find((row) => row.tenancy?.tenancyId === tenancyId).asOf;
    const shift = (days) => new Date(Date.parse(`${asOf}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    await as(admin);
    for (const [key, amount, due] of [["roll-charge-0045", 4500, shift(-45)], ["roll-charge-0100", 10000, shift(-100)], ["roll-charge-0005", 500, shift(5)]]) {
      await result("select public.post_tenancy_charge($1,$2,'late_fee','Aging check',$3,$4::date,$5) as result",
        [organizationId, tenancyId, amount, due, key]);
    }
    const after = findTenancy(await report());
    assert(after.aging.days31To60Minor - start.aging.days31To60Minor === 4500, "A 45-day-old charge did not land in 31-60 days.");
    assert(after.aging.over90Minor - start.aging.over90Minor === 10000, "A 100-day-old charge did not land in over 90 days.");
    assert(after.aging.notDueMinor - start.aging.notDueMinor === 500, "A charge due in 5 days did not land in not yet due.");
    assert(after.balanceMinor - start.balanceMinor === 15000 && bucketSum(after) === Number(after.balanceMinor),
      "New charges broke the match between aging and the ledger balance.");
    assert(after.oldestDaysLate >= 100, "The oldest late charge was not reported.");

    // Maintenance staff, owners, residents, signed-out callers and other workspaces see nothing.
    await refuse("Maintenance staff read the rent roll", () => report(coordinator), "FINANCE_SCOPE_DENIED");
    await refuse("An owner read the rent roll", () => report(ownerA), "ORGANIZATION_SCOPE_DENIED");
    await refuse("A resident read the rent roll", () => report(resident), "ORGANIZATION_SCOPE_DENIED");
    const localAdmin = "c9400000-0000-4000-8000-000000000095";
    await db.exec("reset role");
    await db.query("insert into auth.users(id,email,email_confirmed_at) values ($1,'roll-admin@example.test',now())", [localAdmin]);
    await db.query("insert into public.organization_memberships(organization_id,user_id,role_code,status) values ($1,$2,'accountant','active')",
      [organizationId, localAdmin]);
    assert(findTenancy(await report(localAdmin)), "An accountant could not read the rent roll.");
    await refuse("An accountant read another workspace's rent roll", () => report(localAdmin, otherOrganizationId), "ORGANIZATION_SCOPE_DENIED");
    await refuse("A signed-out caller", () => db.exec("reset role; set role anon").then(() => db.query(
      "select public.get_operator_rent_roll($1)", [organizationId])), "permission denied");

    return { tenancies: tenancies.length, formerTenancies: before.formerTenancies.length, refusals };
  } finally {
    await db.exec("rollback; reset role");
  }
}
