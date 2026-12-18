/**
 * A maintenance technician works the jobs assigned to them and nothing else.
 *
 * Drives the real commands as three technicians (assigned, same building but not assigned, and one
 * with no building at all) plus the coordinator who dispatches. Every refusal is asserted by its
 * error, because the technician path is an authorization rule: the page hiding a button proves
 * nothing. Everything runs in one rolled-back transaction.
 */
export async function validateMaintenanceTechnician(db, {
  assert, expectDatabaseError, organizationId, propertyId, otherOrganizationId, tenancyId, vendorId,
  resident, coordinator,
}) {
  const as = (user) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${user}'; set request.jwt.claim.aal='aal2'`);
  // Production's service-role client carries no user at all. The older harness left the previous
  // user's claim in place when it switched roles, which is how a session-based check hid in a
  // command that runs as service_role.
  const asWorker = () => db.exec("reset role; set role service_role; set request.jwt.claim.sub=''");
  const result = async (sql, params = []) => (await db.query(sql, params)).rows[0].result;
  let refusals = 0;
  const refuse = async (label, thunk, message) => {
    await db.exec("savepoint technician_refusal");
    try {
      await expectDatabaseError(thunk, message);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    } finally {
      await db.exec("rollback to savepoint technician_refusal; release savepoint technician_refusal");
    }
    refusals += 1;
  };
  const later = (days, hour) => {
    const at = new Date(Date.now() + days * 86_400_000);
    at.setUTCHours(hour, 0, 0, 0);
    return at.toISOString();
  };
  const assigned = "71000000-0000-4000-8000-000000000001";
  const colleague = "71000000-0000-4000-8000-000000000002";
  const unscoped = "71000000-0000-4000-8000-000000000003";
  const membership = { [assigned]: "72000000-0000-4000-8000-000000000001", [colleague]: "72000000-0000-4000-8000-000000000002", [unscoped]: "72000000-0000-4000-8000-000000000003" };

  await db.exec("reset role; begin");
  try {
    // A resident may report ten problems a day and the earlier checks have used most of them.
    await db.query("update public.maintenance_requests set created_at=created_at-interval '2 days' where reported_by_user_id=$1", [resident]);
    for (const user of [assigned, colleague, unscoped]) {
      await db.query("insert into auth.users(id) values ($1)", [user]);
      await db.query(`insert into public.organization_memberships(id,organization_id,user_id,role_code,status)
        values ($1,$2,$3,'maintenance_technician','active')`, [membership[user], organizationId, user]);
    }
    for (const user of [assigned, colleague]) {
      await db.query(`insert into public.membership_property_scopes(organization_id,membership_id,property_id)
        values ($1,$2,$3)`, [organizationId, membership[user], propertyId]);
    }
    const role = (await db.query(`select organization_wide_allowed,
        (select array_agg(permission_code order by permission_code) from public.role_permissions where role_code=d.code) as permissions
      from public.role_definitions d where code='maintenance_technician'`)).rows[0];
    assert(role && role.organization_wide_allowed === false
      && JSON.stringify(role.permissions) === JSON.stringify(["maintenance.read", "maintenance.work"]),
      `The technician role is not maintenance.read + maintenance.work, property-scoped: ${JSON.stringify(role)}`);

    const submit = async (title, key) => {
      await as(resident);
      return (await result(`select public.submit_maintenance_request($1,'plumbing',$2,
        'The tap in the kitchen will not stop dripping overnight.','medium',null,'[]'::jsonb,array[]::uuid[],$3) as result`,
      [tenancyId, title, key])).maintenanceRequestId;
    };
    const detail = async (requestId) => (await result(
      "select public.get_operator_maintenance_detail($1,$2) as result", [organizationId, requestId])).items[0];
    const mine = async () => result("select public.get_operator_maintenance_page($1,'mine',null,25) as result", [organizationId]);
    const assign = async (requestId, to, key) => {
      const version = (await detail(requestId)).version;
      return result("select public.assign_maintenance_request($1,$2,$3,$4,$5) as result",
        [organizationId, requestId, membership[to] ?? to, version, key]);
    };
    const open = (requestId, key, extra = {}) => result(
      `select public.create_and_assign_work_order($1,$2,$3,'Replace the kitchen tap cartridge.',null,null,$4,$5,$6,$7,$8) as result`,
      [organizationId, requestId, extra.vendorId ?? null, extra.estimate ?? null, extra.currency ?? null,
        extra.approval ?? false, extra.priority ?? null, key]);
    const move = (workOrderId, version, transition, key, extra = {}) => result(
      "select public.transition_work_order($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as result",
      [workOrderId, version, transition, extra.reason ?? null, extra.start ?? null, extra.end ?? null,
        extra.cost ?? null, extra.summary ?? null, extra.evidence ?? null, key]);

    // ---- 1. A new request never lands on a technician by default ------------------------------------
    const requestId = await submit("Kitchen tap drips", "technician-request-0001");
    await db.exec("reset role");
    const defaulted = (await db.query(`select m.role_code from public.maintenance_requests mr
      join public.organization_memberships m on m.id=mr.assigned_membership_id where mr.id=$1`, [requestId])).rows[0];
    assert(defaulted && defaulted.role_code !== "maintenance_technician",
      `A new request defaulted to ${defaulted?.role_code}; a technician cannot dispatch it.`);

    // ---- 2. Before it is theirs: they can read it and do nothing to it ------------------------------
    await as(assigned);
    const before = await detail(requestId);
    assert(before && before.canManage === false && before.canWork === false,
      `An unassigned technician's flags were ${JSON.stringify({ canManage: before?.canManage, canWork: before?.canWork })}.`);
    assert((await mine()).items.length === 0, "A technician's own queue listed a request that is not theirs.");
    await refuse("open before assignment", () => open(requestId, "technician-early-0001"), "PROPERTY_SCOPE_DENIED");

    // ---- 3. The coordinator can hand it to a technician, and the technician hears about it ----------
    await as(coordinator);
    const picker = await result("select public.list_maintenance_assignees($1,$2) as result", [organizationId, requestId]);
    const offered = picker.items.filter((item) => item.roleCode === "maintenance_technician").map((item) => item.membershipId).sort();
    assert(JSON.stringify(offered) === JSON.stringify([membership[assigned], membership[colleague]].sort()),
      `The picker offered technicians ${JSON.stringify(offered)}; the one with no building must not appear.`);
    assert(picker.items.at(-1).roleCode === "maintenance_technician" && picker.items[0].roleCode !== "maintenance_technician",
      "Technicians are not listed after the people who dispatch.");
    await refuse("assign to a technician with no building", () => assign(requestId, unscoped, "technician-assign-unscoped"), "MAINTENANCE_ASSIGNEE_NOT_ELIGIBLE");
    const handed = await assign(requestId, assigned, "technician-assign-0001");
    assert(handed.changed === true, "The coordinator could not assign the request to a technician.");
    await db.exec("reset role");
    const told = (await db.query(`select count(*)::int as n from private.notification_jobs
      where organization_id=$1 and template_code='maintenance_request_assigned' and recipient_user_id=$2
        and payload->>'requestId'=$3`, [organizationId, assigned, requestId])).rows[0].n;
    assert(told === 1, `The technician was emailed ${told} times about the assignment.`);

    // ---- 4. Theirs: an in-house work order, and only that ---------------------------------------------
    await as(assigned);
    const now = await detail(requestId);
    assert(now.canWork === true && now.canManage === false, "The assigned technician was not offered their own job.");
    const queue = await mine();
    assert(queue.items.length === 1 && queue.items[0].maintenanceRequestId === requestId && queue.summary.mine === 1,
      `The technician's queue was ${JSON.stringify(queue.summary)} with ${queue.items.length} items.`);
    await refuse("open with a vendor", () => open(requestId, "technician-vendor-0001", { vendorId }), "MAINTENANCE_ROLE_DENIED");
    await refuse("open with an estimate", () => open(requestId, "technician-estimate-0001", { estimate: 5000, currency: "USD" }), "MAINTENANCE_ROLE_DENIED");
    await refuse("open with a currency", () => open(requestId, "technician-currency-0001", { currency: "USD" }), "MAINTENANCE_ROLE_DENIED");
    await refuse("open asking for owner approval", () => open(requestId, "technician-approval-0001", { approval: true }), "MAINTENANCE_ROLE_DENIED");
    await refuse("open changing the priority", () => open(requestId, "technician-priority-0001", { priority: "emergency" }), "MAINTENANCE_ROLE_DENIED");
    const order = await open(requestId, "technician-open-0001");
    assert(order.status === "draft" && order.ownerApprovalStatus === null, `The technician's work order opened as ${JSON.stringify(order)}.`);
    const replay = await open(requestId, "technician-open-0001");
    assert(replay.workOrderId === order.workOrderId, "Replaying the technician's work order created a second one.");
    const workOrderId = order.workOrderId;

    await refuse("reassign their own request", () => assign(requestId, colleague, "technician-reassign-0001"), "PROPERTY_SCOPE_DENIED");
    await refuse("cancel", () => move(workOrderId, 1, "cancel", "technician-cancel-0001", { reason: "Not needed after all." }), "MAINTENANCE_ROLE_DENIED");
    await refuse("accept for a vendor", () => move(workOrderId, 1, "accept", "technician-accept-0001"), "MAINTENANCE_ROLE_DENIED");
    await refuse("record a cost", () => result("select public.record_work_order_cost($1,$2,5000,'USD','Parts',$3) as result",
      [organizationId, workOrderId, "technician-cost-0001"]), "PROPERTY_SCOPE_DENIED");

    const taken = await move(workOrderId, 1, "assign_in_house", "technician-take-0001");
    assert(taken.status === "accepted", "The technician could not take the job in-house.");
    const booked = await move(workOrderId, 2, "schedule", "technician-schedule-0001", { start: later(2, 14), end: later(2, 16) });
    assert(booked.status === "scheduled", "The technician could not book the visit.");
    const started = await move(workOrderId, 3, "start", "technician-start-0001");
    assert(started.status === "in_progress", "The technician could not start the job.");
    await refuse("complete with a cost", () => move(workOrderId, 4, "complete", "technician-complete-cost", {
      cost: 4200, summary: "Replaced the cartridge and tested the tap.", evidence: [],
    }), "MAINTENANCE_ROLE_DENIED");

    // ---- 5. Completion photos: upload, finalize as the worker does, read the scan state ---------------
    const grant = await result(`select public.create_document_upload_grant($1,'work_order',$2,'work_order_evidence',
      'Completed repair','tap.jpg','image/jpeg',100,'technician-grant-0001') as result`, [organizationId, workOrderId]);
    await asWorker();
    const document = await result("select public.finalize_document($1,$2,$3,'technician-finalize-0001') as result",
      [assigned, grant.grantId, "a".repeat(64)]);
    assert(document.documentId, "The technician's completion photo could not be finalized by the worker.");
    // The rule this replaced asked the session, which the worker does not have: both halves of the
    // old test are false for a coordinator here, and the new rule is true.
    await db.exec("reset role; set request.jwt.claim.sub=''");
    const old = (await db.query(`select private.has_property_access($1,'maintenance.manage') as session_rule,
      private.user_can_manage_document_parent($2,$3,'property',$1) as documents_rule,
      private.user_can_manage_document_parent($2,$3,'work_order',$4) as new_rule`,
    [propertyId, coordinator, organizationId, workOrderId])).rows[0];
    assert(old.session_rule === false && old.documents_rule === false && old.new_rule === true,
      `A coordinator's photo finalize as the worker: ${JSON.stringify(old)}.`);
    await as(assigned);
    const scan = await result("select public.get_uploaded_document_scan_states($1) as result", [[document.documentId]]);
    assert(scan.length === 1 && scan[0].documentId === document.documentId && scan[0].uploadStatus === "quarantined",
      `The uploader's scan state was ${JSON.stringify(scan)}.`);
    const direct = (await db.query("select count(*)::int as n from public.document_versions where document_id=$1", [document.documentId])).rows[0].n;
    assert(direct === 0, "A technician read document versions directly; the scan-state read is what they are meant to use.");
    await as(colleague);
    const peeked = await result("select public.get_uploaded_document_scan_states($1) as result", [[document.documentId]]);
    assert(peeked.length === 0, "Someone else's upload was visible through the scan-state read.");
    await refuse("a colleague's upload grant", () => result(`select public.create_document_upload_grant($1,'work_order',$2,
      'work_order_evidence','Completed repair','other.jpg','image/jpeg',100,'technician-grant-other') as result`,
    [organizationId, workOrderId]), "PARENT_SCOPE_DENIED");
    await db.exec("reset role");
    await db.query("update public.document_versions set upload_status='clean' where document_id=$1", [document.documentId]);

    await as(assigned);
    const done = await move(workOrderId, 4, "complete", "technician-complete-0001", {
      summary: "Replaced the cartridge and tested the tap.", evidence: [document.documentId],
    });
    assert(done.status === "completed", `The technician's completion ended as ${done.status}.`);
    const noted = await result("select public.set_work_order_resident_note($1,$2,'All fixed. Run the tap for a minute before drinking.','technician-note-0001') as result",
      [organizationId, workOrderId]);
    assert(noted && noted.changed !== false, "The technician could not leave the resident a note.");
    await refuse("close", () => move(workOrderId, 5, "close", "technician-close-0001"), "MAINTENANCE_ROLE_DENIED");
    assert((await mine()).items.length === 0, "A completed job stayed in the technician's queue.");
    await db.exec("reset role");
    const trace = (await db.query(`select count(*)::int as n from audit.audit_events
      where organization_id=$1 and resource_id=$2 and actor_user_id=$3 and action_code in ('work_order.created','work_order.status_changed')`,
    [organizationId, workOrderId, assigned])).rows[0].n;
    assert(trace === 5, `The technician's work left ${trace} audit rows; expected 5 (opened, taken, booked, started, completed).`);

    // ---- 6. Same building, not their job ----------------------------------------------------------------
    await as(colleague);
    const seen = await detail(requestId);
    assert(seen && seen.canWork === false && seen.canManage === false, "A colleague was offered someone else's job.");
    await refuse("a colleague's note", () => result("select public.set_work_order_resident_note($1,$2,'Not mine.','technician-note-other') as result",
      [organizationId, workOrderId]), "PROPERTY_SCOPE_DENIED");
    await refuse("a colleague's close", () => move(workOrderId, 5, "close", "technician-close-other"), "PROPERTY_SCOPE_DENIED");

    // ---- 6b. The coordinator closes the job with the cost the technician could not enter ---------------
    await as(assigned);
    await refuse("close with a cost", () => move(workOrderId, 5, "close", "technician-close-cost", { cost: 4500 }), "MAINTENANCE_ROLE_DENIED");
    await db.exec("reset role");
    const closeVersion = (await db.query("select version from public.work_orders where id=$1", [workOrderId])).rows[0].version;
    await db.query("update public.organizations set settings=settings||'{\"work_order_owner_approval_threshold_minor\":\"1000\"}'::jsonb where id=$1",
      [organizationId]);
    await as(coordinator);
    await refuse("close with a cost above the owner threshold and no approval",
      () => move(workOrderId, closeVersion, "close", "technician-close-over", { cost: 4500 }), "ACTUAL_COST_NEEDS_APPROVAL");
    await db.exec("reset role");
    await db.query("update public.organizations set settings=settings-'work_order_owner_approval_threshold_minor' where id=$1", [organizationId]);
    await db.exec("savepoint recorded_cost");
    await db.query("update public.work_orders set actual_cost_minor=100 where id=$1", [workOrderId]);
    await as(coordinator);
    await expectDatabaseError(() => move(workOrderId, closeVersion, "close", "technician-close-twice", { cost: 4500 }), "ACTUAL_COST_ALREADY_RECORDED");
    await db.exec("rollback to savepoint recorded_cost; release savepoint recorded_cost");
    refusals += 1;
    await as(coordinator);
    const closedWithCost = await move(workOrderId, closeVersion, "close", "technician-close-coordinator", { cost: 4500 });
    await db.exec("reset role");
    const closedRow = (await db.query("select status, actual_cost_minor::int as cost, currency_code from public.work_orders where id=$1", [workOrderId])).rows[0];
    assert(closedWithCost.status === "closed" && closedRow.status === "closed" && closedRow.cost === 4500 && closedRow.currency_code === "USD",
      `Closing with a cost left ${JSON.stringify(closedRow)}.`);

    // ---- 7. No building: nothing at all -----------------------------------------------------------------
    await as(unscoped);
    const nothing = await result("select public.get_operator_maintenance_detail($1,$2) as result", [organizationId, requestId]);
    assert(nothing.items.length === 0, "A technician with no building read a request.");
    const empty = await result("select public.get_operator_maintenance_page($1,'open',null,25) as result", [organizationId]);
    assert(empty.items.length === 0 && empty.summary.open === 0, "A technician with no building saw the open queue.");

    // ---- 8. Reassigning the request ends the technician's access at once -------------------------------
    const second = await submit("Bathroom fan rattles", "technician-request-0002");
    await as(coordinator);
    await assign(second, assigned, "technician-assign-0002");
    await as(assigned);
    const secondOrder = await open(second, "technician-open-0002");
    await as(coordinator);
    const coordinatorMembership = (await db.query(`select id from public.organization_memberships
      where organization_id=$1 and user_id=$2`, [organizationId, coordinator])).rows[0]?.id
      ?? (await result("select public.list_maintenance_assignees($1,$2) as result", [organizationId, second])).items.find((item) => item.isMe).membershipId;
    await assign(second, coordinatorMembership, "technician-assign-back-0002");
    await as(assigned);
    await refuse("work a job that was taken back", () => move(secondOrder.workOrderId, 1, "assign_in_house", "technician-taken-back"), "PROPERTY_SCOPE_DENIED");

    // ---- 9. A vendor's job stays the coordinator's even when the technician is responsible -------------
    const third = await submit("Water heater pilot is out", "technician-request-0003");
    await as(coordinator);
    const vendorOrder = await open(third, "technician-vendor-order-0003", { vendorId });
    await assign(third, assigned, "technician-assign-0003");
    await as(assigned);
    assert((await detail(third)).canWork === true, "Fixture: the vendor job is not assigned to the technician.");
    await refuse("accept a vendor's job", () => move(vendorOrder.workOrderId, 1, "accept", "technician-vendor-accept"), "MAINTENANCE_ROLE_DENIED");
    await refuse("note on a vendor's job", () => result("select public.set_work_order_resident_note($1,$2,'Vendor job.','technician-vendor-note') as result",
      [organizationId, vendorOrder.workOrderId]), "PROPERTY_SCOPE_DENIED");
    await refuse("photos on a vendor's job", () => result(`select public.create_document_upload_grant($1,'work_order',$2,
      'work_order_evidence','Completed repair','vendor.jpg','image/jpeg',100,'technician-vendor-grant') as result`,
    [organizationId, vendorOrder.workOrderId]), "PARENT_SCOPE_DENIED");

    // ---- 10. Nothing outside maintenance, and nothing outside the workspace -----------------------------
    const outside = (await db.query(`select
      (select count(*)::int from public.payments) as payments,
      (select count(*)::int from public.journal_transactions) as journals,
      (select count(*)::int from public.tenancies) as tenancies,
      (select count(*)::int from public.documents) as documents,
      (select count(*)::int from public.maintenance_requests) as requests`)).rows[0];
    assert(outside.payments === 0 && outside.journals === 0 && outside.tenancies === 0 && outside.documents === 0,
      `A technician read outside maintenance: ${JSON.stringify(outside)}.`);
    assert(outside.requests >= 3, "A technician could not read maintenance requests at their own building.");
    if (otherOrganizationId) {
      await refuse("another workspace's queue", () => result(
        "select public.get_operator_maintenance_page($1,'open',null,25) as result", [otherOrganizationId]), "ORGANIZATION_SCOPE_DENIED");
    }

    return { technicianSteps: 5, refusals, queueViews: 3 };
  } finally {
    await db.exec("rollback; reset role");
  }
}
