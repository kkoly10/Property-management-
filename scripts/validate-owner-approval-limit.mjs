/**
 * The owner approval limit can be read by maintenance staff, set only by workspace admins, and it
 * changes which new work orders need the owner's approval. Runs in one rolled-back transaction.
 */
export async function validateOwnerApprovalLimit(db, {
  assert, expectDatabaseError, organizationId, otherOrganizationId, tenancyId, vendorId, admin, coordinator, resident, ownerA,
}) {
  const as = (user) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${user}'; set request.jwt.claim.aal='aal2'`);
  const result = async (sql, params = []) => (await db.query(sql, params)).rows[0].result;
  const read = async (user = admin, org = organizationId) => (await as(user), await result(
    "select public.get_owner_approval_limit($1) as result", [org]));
  const set = async (user, threshold, version, key, org = organizationId) => (await as(user), await result(
    "select public.set_owner_approval_limit($1,$2,$3,$4) as result", [org, threshold, version, key]));
  let refusals = 0;
  const refuse = async (label, thunk, message) => {
    await db.exec("savepoint limit_refusal");
    try { await expectDatabaseError(thunk, message); } catch (error) { throw new Error(`${label}: ${error.message}`); }
    finally { await db.exec("rollback to savepoint limit_refusal; release savepoint limit_refusal"); }
    refusals += 1;
  };
  let order = 0;
  const workOrderWithEstimate = async (estimate) => {
    order += 1;
    // Filed by staff: the resident's own daily request limit is already used up by earlier fixtures.
    await as(admin);
    const request = await result(`select public.submit_maintenance_request($1,'general','Approval limit check ${order}',
      'A fixture request used to check the owner approval limit.','low',null,'[]'::jsonb,array[]::uuid[],
      'limit-request-${String(order).padStart(4, "0")}') as result`, [tenancyId]);
    await as(admin);
    return result(`select public.create_and_assign_work_order($1,$2,$3,'Fixture repair.',null,null,$4,'USD',false,null,
      'limit-order-${String(order).padStart(4, "0")}') as result`, [organizationId, request.maintenanceRequestId, vendorId, estimate]);
  };

  await db.exec("reset role; begin");
  try {
    const start = await read();
    assert(start.canManage === true && start.currencyCode && Number.isInteger(start.version),
      "An admin could not read the owner approval limit.");
    const staffView = await read(coordinator);
    assert(staffView.canManage === false && staffView.thresholdMinor === start.thresholdMinor,
      "Maintenance staff did not see the limit read-only.");

    const saved = await set(admin, 50000, start.version, "approval-limit-0001");
    assert(saved.changed && saved.thresholdMinor === 50000 && saved.version === start.version + 1,
      "Setting the limit did not store it and bump the workspace version.");
    const replay = await set(admin, 50000, start.version, "approval-limit-0001");
    assert(JSON.stringify(replay) === JSON.stringify(saved), "Replaying the same request did not return the saved answer.");
    await db.exec("reset role");
    const stored = (await db.query("select settings->>'work_order_owner_approval_threshold_minor' as v from public.organizations where id=$1",
      [organizationId])).rows[0].v;
    assert(stored === "50000", `The limit was not stored where the approval rules read it (got ${stored}).`);
    const audits = (await db.query(`select count(*)::int as n from audit.audit_events
      where resource_id=$1 and action_code='organization.owner_approval_limit_set'`, [organizationId])).rows[0].n;
    assert(audits === 1, `Expected one audit row for one change, got ${audits}.`);

    const above = await workOrderWithEstimate(60000);
    const below = await workOrderWithEstimate(40000);
    assert(above.ownerApprovalStatus === "pending" && below.ownerApprovalStatus !== "pending",
      "The limit did not decide which new work orders need the owner's approval.");

    await refuse("Maintenance staff changed the limit", () => set(coordinator, 1, saved.version, "approval-limit-0101"), "ORGANIZATION_SCOPE_DENIED");
    await refuse("An owner changed the limit", () => set(ownerA, 1, saved.version, "approval-limit-0102"), "ORGANIZATION_SCOPE_DENIED");
    await refuse("A resident read the limit", () => read(resident), "ORGANIZATION_SCOPE_DENIED");
    // An admin of this workspace only (the fixture admin also runs the other workspace).
    const localAdmin = "c9400000-0000-4000-8000-000000000094";
    await db.exec("reset role");
    await db.query("insert into auth.users(id,email,email_confirmed_at) values ($1,'limit-admin@example.test',now())", [localAdmin]);
    await db.query("insert into public.organization_memberships(organization_id,user_id,role_code,status) values ($1,$2,'org_admin','active')",
      [organizationId, localAdmin]);
    assert((await read(localAdmin)).canManage === true, "Fixture: the local admin cannot manage this workspace.");
    await refuse("An admin changed another workspace's limit",
      () => set(localAdmin, 1, 1, "approval-limit-0103", otherOrganizationId), "ORGANIZATION_SCOPE_DENIED");
    await refuse("An admin read another workspace's limit", () => read(localAdmin, otherOrganizationId), "ORGANIZATION_SCOPE_DENIED");
    await refuse("A stale version", () => set(admin, 1, start.version, "approval-limit-0104"), "VERSION_CONFLICT");
    await refuse("A negative limit", () => set(admin, -1, saved.version, "approval-limit-0105"), "INVALID_OWNER_APPROVAL_LIMIT");
    await refuse("A different limit under a used key", () => set(admin, 70000, start.version, "approval-limit-0001"), "IDEMPOTENCY_CONFLICT");
    await refuse("A signed-out caller", () => db.exec("reset role; set role anon").then(() => db.query(
      "select public.set_owner_approval_limit($1,1,1,'approval-limit-0106')", [organizationId])), "permission denied");

    const same = await set(admin, 50000, saved.version, "approval-limit-0002");
    assert(same.changed === false && same.version === saved.version, "Saving the same limit again changed the workspace.");
    const cleared = await set(admin, null, saved.version, "approval-limit-0003");
    assert(cleared.changed && cleared.thresholdMinor === null && (await read()).thresholdMinor === null,
      "Clearing the limit did not remove it.");
    const unlimited = await workOrderWithEstimate(60000);
    assert(unlimited.ownerApprovalStatus !== "pending", "With no limit, a large estimate still asked the owner.");

    return { limitChanges: 2, refusals };
  } finally {
    await db.exec("rollback; reset role");
  }
}
