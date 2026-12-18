/**
 * Assigning a work order to an outside vendor emails that vendor's contact address once.
 *
 * Drives the real command, then reads the queue. A vendor has no account, so the job is addressed to
 * the email on the vendor record; one with no address on file is told nothing, and an in-house work
 * order has no vendor to tell. Everything runs in one rolled-back transaction.
 */
export async function validateVendorAssignmentEmail(db, {
  assert, organizationId, tenancyId, vendorId, resident, coordinator,
}) {
  const as = (user) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${user}'; set request.jwt.claim.aal='aal2'`);
  const result = async (sql, params = []) => (await db.query(sql, params)).rows[0].result;
  const jobs = async () => (await db.exec("reset role"), await db.query(
    `select recipient_user_id,recipient_address,locale,payload,idempotency_key from private.notification_jobs
      where organization_id=$1 and template_code='work_order_vendor_assigned' order by created_at,id`, [organizationId])).rows;

  await db.exec("reset role; begin");
  try {
    // A resident may report ten problems a day and the earlier checks have used most of them.
    await db.query("update public.maintenance_requests set created_at=created_at-interval '2 days' where reported_by_user_id=$1", [resident]);
    const vendor = (await db.query("select email::text as email from public.vendors where id=$1", [vendorId])).rows[0];
    assert(vendor?.email, "Fixture: the vendor has no email address on file.");
    const submit = async (title, key) => {
      await as(resident);
      return (await result(`select public.submit_maintenance_request($1,'plumbing',$2,
        'Water is coming through the ceiling below the upstairs bathroom.','high',null,'[]'::jsonb,array[]::uuid[],$3) as result`,
      [tenancyId, title, key])).maintenanceRequestId;
    };
    const open = (requestId, key, vendor) => result(
      `select public.create_and_assign_work_order($1,$2,$3,'Find and stop the leak above the hallway.',
        '2026-12-28T15:00:00Z','2026-12-28T17:00:00Z',null,null,false,null,$4) as result`,
      [organizationId, requestId, vendor, key]);

    const first = await submit("Ceiling leak in the hallway", "vendor-mail-request-0001");
    await as(coordinator);
    const order = await open(first, "vendor-mail-order-0001", vendorId);
    assert(order.status === "assigned", "Fixture: the vendor work order was not assigned.");
    const sent = await jobs();
    assert(sent.length === 1, `Assigning a vendor queued ${sent.length} emails; expected 1.`);
    const [job] = sent;
    assert(job.recipient_user_id === null && job.recipient_address === vendor.email,
      `The vendor email was addressed to ${JSON.stringify([job.recipient_user_id, job.recipient_address])}.`);
    assert(job.idempotency_key === `work-order-vendor:${order.workOrderId}:${vendorId}`, "The vendor email is not keyed by its work order and vendor.");
    const facts = job.payload;
    assert(facts.publicReference === order.publicReference && facts.scope === "Find and stop the leak above the hallway."
      && facts.organizationName && facts.propertyName && facts.address && facts.timeZone
      && new Date(facts.scheduledStart).getTime() === Date.parse("2026-12-28T15:00:00Z"),
      `The vendor email is missing what a vendor needs: ${JSON.stringify(facts)}`);
    const carried = Object.keys(facts).sort().join(",");
    assert(carried === "address,organizationName,propertyName,publicReference,scheduledEnd,scheduledStart,scope,timeZone,unitCode",
      `The vendor email carries ${carried}; it must not carry the resident, the estimate or the owner.`);

    await as(coordinator);
    const replay = await open(first, "vendor-mail-order-0001", vendorId);
    assert(replay.workOrderId === order.workOrderId && (await jobs()).length === 1, "Replaying the assignment emailed the vendor twice.");

    const second = await submit("Hallway light flickers", "vendor-mail-request-0002");
    await as(coordinator);
    await open(second, "vendor-mail-order-0002", null);
    assert((await jobs()).length === 1, "An in-house work order emailed a vendor.");

    const third = await submit("Front door sticks", "vendor-mail-request-0003");
    await db.exec("reset role");
    await db.query("update public.vendors set email=null where id=$1", [vendorId]);
    await as(coordinator);
    const silent = await open(third, "vendor-mail-order-0003", vendorId);
    assert(silent.status === "assigned" && (await jobs()).length === 1, "A vendor with no email address on file was queued an email.");

    return { vendorEmails: 1, silentAssignments: 2 };
  } finally {
    await db.exec("rollback; reset role");
  }
}
