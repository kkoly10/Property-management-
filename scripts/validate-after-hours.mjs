// After-hours repairs: a resident can report an emergency, it pages whoever is on call for the property
// (a property shift beats an all-properties shift) through channels preferences cannot silence, the
// on-call person takes the request, and an unanswered page escalates once to the property's managers.
export async function validateAfterHours(db, { assert, expectDatabaseError, organizationId, propertyId, tenancyId, admin, coordinator, resident }) {
  const as = (user) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${user}'; set request.jwt.claim.aal='aal2'`);
  const asServer = () => db.exec("reset role; set role service_role; set request.jwt.claim.sub=''");
  const result = async (sql, params = []) => (await db.query(sql, params)).rows[0].result;
  // Raw table reads run as the superuser: browser and worker roles cannot see the private schema.
  const count = async (sql, params = []) => { await db.exec("reset role"); return Number((await db.query(sql, params)).rows[0].n); };
  const refuse = async (thunk, message) => {
    await db.exec("savepoint after_hours_refusal");
    try { await expectDatabaseError(thunk, message); } finally {
      await db.exec("rollback to savepoint after_hours_refusal; release savepoint after_hours_refusal");
    }
  };
  let keyCounter = 0;
  const key = (label) => `after-hours-${label}-${(keyCounter += 1).toString().padStart(4, "0")}`;
  const submit = async (actor, priority, title) => {
    await as(actor);
    return result(`select public.submit_maintenance_request($1,'plumbing',$2,'Water is coming through the ceiling fast.',$3,null,'[]'::jsonb,'{}'::uuid[],$4) as result`,
      [tenancyId, title, priority, key("submit")]);
  };
  const schedule = (membership, property, startsSql, endsSql, idem = key("shift")) => result(
    `select public.schedule_on_call_shift($1,$2,$3,now()+$4::interval,now()+$5::interval,$6) as result`,
    [organizationId, membership, property, startsSql, endsSql, idem]);
  const page = async (requestId) => {
    await db.exec("reset role");
    return (await db.query("select * from private.maintenance_pages where maintenance_request_id=$1", [requestId])).rows[0];
  };
  const pageJobs = (requestId, user, stage, channel = "email") => count(
    "select count(*) as n from private.notification_jobs where idempotency_key=$1 and channel=$2 and template_code='urgent_repair_page'",
    [`page:${requestId}:${user}:${stage}`, channel]);

  await db.exec("reset role; begin");
  try {
    const membership = async (user) => (await db.query(
      "select id from public.organization_memberships where organization_id=$1 and user_id=$2 and status='active'", [organizationId, user])).rows[0].id;
    const adminMembership = await membership(admin);
    const coordinatorMembership = await membership(coordinator);
    // Earlier checks filed requests for this resident today; move them out of the daily limits.
    await db.query("update public.maintenance_requests set created_at=created_at-interval '2 days' where reported_by_user_id=$1", [resident]);
    // Preferences cannot silence a page: switch off every maintenance channel for the coordinator.
    await db.query(`insert into public.notification_preferences(user_id,category,channel,enabled) values
      ($1,'maintenance','email',false) on conflict (user_id,category,channel) do update set enabled=false`, [coordinator]);
    assert((await db.query("select private.notification_template_category('urgent_repair_page') as c")).rows[0].c === null,
      "A page has a category, so a preference could silence it.");

    // 1. Nobody on call: the responsible person is paged, and the request starts at emergency priority.
    const first = await submit(resident, "emergency", "Ceiling leak");
    await db.exec("reset role");
    const firstRow = (await db.query("select priority::text as priority,priority_requested,assigned_membership_id from public.maintenance_requests where id=$1",
      [first.maintenanceRequestId])).rows[0];
    assert(firstRow.priority === "emergency" && firstRow.priority_requested === "emergency", "An emergency did not start at emergency priority.");
    assert(firstRow.assigned_membership_id === coordinatorMembership, "The scoped coordinator is not responsible for the emergency.");
    const firstPage = await page(first.maintenanceRequestId);
    assert(firstPage && !firstPage.on_call && firstPage.paged_user_ids.length === 1 && firstPage.paged_user_ids[0] === coordinator,
      "Without an on-call shift the responsible person was not paged.");
    assert(await pageJobs(first.maintenanceRequestId, coordinator, "paged") === 1, "The page email was not queued despite the person's preferences.");
    assert(await pageJobs(first.maintenanceRequestId, coordinator, "paged", "push") === 0, "A push was queued for a person with no device.");
    const ordinary = await submit(resident, "medium", "Dripping tap");
    assert(!(await page(ordinary.maintenanceRequestId)), "An ordinary request paged someone.");

    // 2. Scheduling: managers only, sane windows, people who can take requests.
    await as(resident);
    await refuse(() => schedule(adminMembership, propertyId, "-1 minute", "12 hours"), "SCOPE_DENIED");
    await as(coordinator);
    await refuse(() => schedule(coordinatorMembership, null, "-1 minute", "12 hours"), "ORGANIZATION_SCOPE_DENIED");
    await as(admin);
    await refuse(() => schedule(adminMembership, propertyId, "1 hour", "1 hour"), "ON_CALL_SHIFT_LENGTH_INVALID");
    await refuse(() => schedule(adminMembership, propertyId, "-1 minute", "15 days"), "ON_CALL_SHIFT_LENGTH_INVALID");
    await refuse(() => schedule(adminMembership, propertyId, "-2 days", "-1 day"), "ON_CALL_SHIFT_WINDOW_INVALID");
    await refuse(() => schedule("77700000-0000-4000-8000-000000000009", propertyId, "-1 minute", "12 hours"), "ON_CALL_MEMBER_NOT_ELIGIBLE");
    const everywhere = await schedule(coordinatorMembership, null, "-1 minute", "12 hours", "after-hours-shift-everywhere");
    const replay = await schedule(coordinatorMembership, null, "-1 minute", "12 hours", "after-hours-shift-everywhere");
    assert(replay.shiftId === everywhere.shiftId, "Scheduling the same shift twice did not replay.");
    const here = await schedule(adminMembership, propertyId, "-1 minute", "12 hours");
    const later = await schedule(adminMembership, propertyId, "2 days", "3 days");
    const schedule1 = await result("select public.list_on_call_shifts($1) as result", [organizationId]);
    assert(schedule1.shifts.length === 3 && schedule1.shifts.filter((s) => s.onCallNow).length === 2 && schedule1.canScheduleAllProperties,
      "The schedule does not show who is on call now and later.");
    assert(schedule1.people.some((p) => p.membershipId === coordinatorMembership), "The coordinator cannot be put on call.");
    await as(resident);
    await refuse(() => result("select public.list_on_call_shifts($1) as result", [organizationId]), "ORGANIZATION_SCOPE_DENIED");

    // 3. A property shift beats an all-properties shift, and the on-call person takes the request.
    const second = await submit(resident, "emergency", "No heat, freezing");
    const secondPage = await page(second.maintenanceRequestId);
    assert(secondPage.on_call && secondPage.paged_user_ids.length === 1 && secondPage.paged_user_ids[0] === admin,
      "The property's on-call person was not the one paged.");
    assert((await db.query("select assigned_membership_id from public.maintenance_requests where id=$1", [second.maintenanceRequestId])).rows[0]
      .assigned_membership_id === adminMembership, "The on-call person did not become responsible for the emergency.");
    assert(await count(`select count(*) as n from audit.audit_events where resource_id=$1 and action_code='maintenance_request.assigned'
      and after_data->>'reason'='on_call'`, [second.maintenanceRequestId]) === 1, "Handing the emergency to the on-call person left no audit row.");

    // 4. Acknowledging stops the clock; residents cannot do it; it happens once.
    await as(resident);
    await refuse(() => result("select public.acknowledge_maintenance_page($1,$2,$3) as result", [organizationId, second.maintenanceRequestId, key("ack")]),
      "PROPERTY_SCOPE_DENIED");
    await refuse(() => result("select public.get_maintenance_page($1,$2) as result", [organizationId, second.maintenanceRequestId]), "PROPERTY_SCOPE_DENIED");
    await as(admin);
    const ack = await result("select public.acknowledge_maintenance_page($1,$2,'after-hours-ack-second') as result", [organizationId, second.maintenanceRequestId]);
    const ackReplay = await result("select public.acknowledge_maintenance_page($1,$2,'after-hours-ack-second') as result", [organizationId, second.maintenanceRequestId]);
    assert(ack.acknowledged && ackReplay.acknowledged, "Acknowledging did not replay.");
    await refuse(() => result("select public.acknowledge_maintenance_page($1,$2,$3) as result", [organizationId, second.maintenanceRequestId, key("ack")]),
      "MAINTENANCE_PAGE_ALREADY_ACKNOWLEDGED");
    const seen = await result("select public.get_maintenance_page($1,$2) as result", [organizationId, second.maintenanceRequestId]);
    assert(seen.paged && seen.onCall && seen.acknowledgedAt && seen.pagedNames.length === 1, "The page state is not shown to staff.");

    // 5. Escalation: only unanswered, untriaged pages past the window, once, to people not already paged.
    await db.exec("reset role");
    await db.query("update private.maintenance_pages set paged_at=now()-interval '30 minutes'");
    await as(admin);
    await refuse(() => result("select public.escalate_maintenance_pages(20,50) as result"), "permission denied");
    await asServer();
    const escalated = await result("select public.escalate_maintenance_pages(20,50) as result");
    assert(escalated.escalated === 1, `Expected one escalation, got ${escalated.escalated}.`);
    assert(await pageJobs(first.maintenanceRequestId, admin, "escalated") === 1, "The manager was not paged when nobody answered.");
    assert(await pageJobs(first.maintenanceRequestId, coordinator, "escalated") === 0, "The person already paged was paged again on escalation.");
    assert(await pageJobs(second.maintenanceRequestId, coordinator, "escalated") === 0, "An acknowledged page escalated.");
    assert((await result("select public.escalate_maintenance_pages(20,50) as result")).escalated === 0, "A page escalated twice.");

    // 6. Staff on call filing a phoned-in emergency themselves: already handled, nobody else woken.
    const own = await submit(admin, "emergency", "Burst pipe reported by phone");
    const ownPage = await page(own.maintenanceRequestId);
    assert(ownPage.acknowledged_by === admin && ownPage.paged_user_ids.length === 0, "A self-filed emergency woke someone else.");

    // 7. Devices and confirmed numbers get the page too.
    await db.query(`insert into private.push_subscriptions(user_id,endpoint,p256dh,auth_secret,origin)
      values ($1,'https://fcm.googleapis.com/fcm/send/after-hours-admin',$2,$3,'https://app.crecyos.com')`, [admin, "B" + "a".repeat(86), "c".repeat(22)]);
    const third = await submit(resident, "emergency", "Sewage backing up");
    assert(await pageJobs(third.maintenanceRequestId, admin, "paged", "push") === 1, "The on-call person's phone did not get the page.");

    // 8. A fourth emergency in a day is recorded but does not wake anyone again.
    const fourth = await submit(resident, "emergency", "Another emergency");
    assert(!(await page(fourth.maintenanceRequestId)), "A resident could page the on-call person without limit.");

    // 9. Cancelling: within scope, once.
    await as(coordinator);
    await refuse(() => result("select public.cancel_on_call_shift($1,$2,$3) as result", [organizationId, everywhere.shiftId, key("cancel")]),
      "SCOPE_DENIED");
    await as(admin);
    await result("select public.cancel_on_call_shift($1,$2,$3) as result", [organizationId, later.shiftId, key("cancel")]);
    await refuse(() => result("select public.cancel_on_call_shift($1,$2,$3) as result", [organizationId, later.shiftId, key("cancel")]),
      "ON_CALL_SHIFT_ALREADY_ENDED");
    await result("select public.cancel_on_call_shift($1,$2,$3) as result", [organizationId, here.shiftId, key("cancel")]);
    // With the property shift gone, the all-properties shift covers the property.
    await db.exec("reset role");
    await db.query("update public.maintenance_requests set created_at=created_at-interval '2 days' where reported_by_user_id=$1", [resident]);
    await db.query("update private.maintenance_pages set paged_at=paged_at-interval '2 days'");
    const fifth = await submit(resident, "emergency", "Front door will not lock");
    const fifthPage = await page(fifth.maintenanceRequestId);
    assert(fifthPage.on_call && fifthPage.paged_user_ids[0] === coordinator, "The all-properties shift did not cover the property.");

    await db.exec("reset role; set role anon");
    await refuse(() => result("select public.list_on_call_shifts($1) as result", [organizationId]), "permission denied");
  } finally {
    await db.exec("rollback; reset role");
  }
  return { residentsReportEmergencies: true, propertyShiftWins: true, pagesIgnorePreferences: true, escalatesOnce: true };
}
