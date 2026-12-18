/**
 * Maintenance requests get a named owner, and operational outbox events become email jobs.
 *
 * Runs inside one rolled-back transaction so the requests, charges and jobs it makes never reach later
 * assertions. Synthetic outbox rows are written as the superuser, which is exactly how the trigger sees
 * a webhook or a scheduled job: no auth.uid().
 */
export async function validateOperationalNotifications(db, {
  assert, expectDatabaseError, organizationId, propertyId, tenancyId, admin, resident, coordinator, coordinatorMembershipId,
  ownerUser, ownerEntityId,
}) {
  const as = (user) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${user}'; set request.jwt.claim.aal='aal2'`);
  // Reads the private queue as the superuser; callers re-enter a role afterwards when they need one.
  const jobs = async (template, recipient) => (await db.exec("reset role"), await db.query(
    `select id,payload,locale,channel from private.notification_jobs
      where organization_id=$1 and template_code=$2 and recipient_user_id=$3 order by created_at,id`,
    [organizationId, template, recipient])).rows;
  // An expected error aborts the surrounding transaction, so each refusal gets its own savepoint.
  const refuse = async (thunk, message) => {
    await db.exec("savepoint ops_refusal");
    try {
      await expectDatabaseError(thunk, message);
    } finally {
      await db.exec("rollback to savepoint ops_refusal; release savepoint ops_refusal");
    }
  };
  const outbox = async (eventType, aggregateType, aggregateId, payload) => {
    // No signed-in actor: the trigger must see what a webhook or scheduled job sees.
    await db.exec("reset role; set request.jwt.claim.sub=''");
    return (await db.query(
      `insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
        values ($1,$2,$3,$4,gen_random_uuid(),$5::jsonb) returning id`,
      [organizationId, eventType, aggregateType, aggregateId, JSON.stringify(payload)])).rows[0].id;
  };

  await db.exec("reset role; begin");
  try {
    const adminMembershipId = (await db.query(
      "select id from public.organization_memberships where organization_id=$1 and user_id=$2 and status='active'",
      [organizationId, admin])).rows[0].id;

    // Categories: owner mail is silenceable by topic; invitations never are.
    const categories = (await db.query(`select
      private.notification_template_category('owner_statement_ready') as statement,
      private.notification_template_category('owner_remittance_recorded') as remittance,
      private.notification_template_category('owner_approval_requested') as approval,
      private.notification_template_category('payment_due') as due,
      private.notification_template_category('maintenance_request_update') as update,
      private.notification_template_category('owner_invitation') as invitation`)).rows[0];
    assert(categories.statement === "documents" && categories.remittance === "documents" && categories.approval === "maintenance"
      && categories.due === "payments" && categories.update === "maintenance" && categories.invitation === null,
      "Operational templates landed in the wrong preference category, or invitations became silenceable.");

    // A new request is assigned on intake to the coordinator scoped to the property, and that person is emailed.
    await as(resident);
    const submitted = (await db.query(`select public.submit_maintenance_request(
      '${tenancyId}','plumbing','Bathroom tap will not shut off','The cold tap in the bathroom keeps running after it is closed.','medium',
      null,'[]'::jsonb,array[]::uuid[],'ops-notify-maint-0001') as result`)).rows[0].result;
    await db.exec("reset role");
    const stored = (await db.query("select assigned_membership_id,assigned_at,version from public.maintenance_requests where id=$1",
      [submitted.maintenanceRequestId])).rows[0];
    assert(stored.assigned_membership_id === coordinatorMembershipId && stored.assigned_at,
      "A new maintenance request was not assigned to the coordinator scoped to its property.");
    const intake = await jobs("maintenance_request_submitted_operator", coordinator);
    assert(intake.length === 1 && intake[0].channel === "email"
      && intake[0].payload.requestId === submitted.maintenanceRequestId && intake[0].payload.publicReference === submitted.publicReference,
      "The assigned coordinator was not emailed about the new maintenance request.");
    assert((await jobs("maintenance_request_submitted_operator", admin)).length === 0,
      "The new-request email went to someone other than the assignee.");

    // Candidates: who may take it.
    await as(admin);
    const candidates = (await db.query("select public.list_maintenance_assignees($1,$2) as result",
      [organizationId, submitted.maintenanceRequestId])).rows[0].result;
    assert(candidates.canAssign === true && candidates.assigneeMembershipId === coordinatorMembershipId
      && candidates.items[0].membershipId === coordinatorMembershipId
      && candidates.items.some((item) => item.membershipId === adminMembershipId && item.isMe === true),
      "Assignee candidates did not rank the scoped coordinator first or omitted the organization owner.");

    // Reassigning to yourself changes the record but emails nobody.
    const toSelf = (await db.query("select public.assign_maintenance_request($1,$2,$3,$4,'ops-assign-self-01') as result",
      [organizationId, submitted.maintenanceRequestId, adminMembershipId, stored.version])).rows[0].result;
    assert(toSelf.changed === true && toSelf.version === stored.version + 1 && toSelf.assigneeMembershipId === adminMembershipId,
      "Reassigning a maintenance request did not change the assignee and version.");
    const replay = (await db.query("select public.assign_maintenance_request($1,$2,$3,$4,'ops-assign-self-01') as result",
      [organizationId, submitted.maintenanceRequestId, adminMembershipId, stored.version])).rows[0].result;
    assert(JSON.stringify(replay) === JSON.stringify(toSelf), "An assignment replay did not return the stored response.");
    await refuse(() => db.query("select public.assign_maintenance_request($1,$2,$3,$4,'ops-assign-stale-1')",
      [organizationId, submitted.maintenanceRequestId, coordinatorMembershipId, stored.version]), "VERSION_CONFLICT");
    await refuse(() => db.query("select public.assign_maintenance_request($1,$2,$3,$4,'ops-assign-ghost-1')",
      [organizationId, submitted.maintenanceRequestId, "e0000000-0000-4000-8000-0000000000ee", toSelf.version]), "MAINTENANCE_ASSIGNEE_NOT_ELIGIBLE");
    assert((await jobs("maintenance_request_assigned", admin)).length === 0, "Assigning a request to yourself emailed you.");

    // Handing it to the coordinator emails the coordinator, once.
    await as(admin);
    const back = (await db.query("select public.assign_maintenance_request($1,$2,$3,$4,'ops-assign-back-01') as result",
      [organizationId, submitted.maintenanceRequestId, coordinatorMembershipId, toSelf.version])).rows[0].result;
    const handed = await jobs("maintenance_request_assigned", coordinator);
    assert(back.changed === true && handed.length === 1 && handed[0].payload.requestId === submitted.maintenanceRequestId,
      "The coordinator was not emailed when the request was handed to them.");
    const trace = (await db.query(`select
      (select count(*)::int from audit.audit_events where resource_id=$1 and action_code='maintenance_request.assigned') as audits,
      (select count(*)::int from private.outbox_events where aggregate_id=$1 and event_type='maintenance_request.assigned') as events`,
      [submitted.maintenanceRequestId])).rows[0];
    assert(trace.audits === 2 && trace.events === 2, "Each real reassignment must write exactly one audit row and one outbox event.");

    // The operator read shows the assignee.
    await as(admin);
    const detail = (await db.query("select public.get_operator_maintenance_detail($1,$2) as result",
      [organizationId, submitted.maintenanceRequestId])).rows[0].result.items[0];
    assert(detail.assignee?.membershipId === coordinatorMembershipId && detail.assignee.isMe === false
      && detail.assignee.active === true && detail.version === back.version,
      "The operator maintenance read did not show the current assignee and version.");

    // A resident cannot assign, and an outsider cannot list candidates.
    await as(resident);
    await refuse(() => db.query("select public.assign_maintenance_request($1,$2,$3,$4,'ops-assign-resi-01')",
      [organizationId, submitted.maintenanceRequestId, adminMembershipId, back.version]), "PROPERTY_SCOPE_DENIED");
    await refuse(() => db.query("select public.list_maintenance_assignees($1,$2)",
      [organizationId, submitted.maintenanceRequestId]), "ORGANIZATION_SCOPE_DENIED");

    // The resident hears when work is arranged or the request is closed.
    await outbox("maintenance_request.closed_without_work_order", "maintenance_request", submitted.maintenanceRequestId, {});
    const update = await jobs("maintenance_request_update", resident);
    assert(update.length === 1 && update[0].payload.stage === "closed" && update[0].payload.requestId === submitted.maintenanceRequestId,
      "The resident was not told their maintenance request was closed.");

    // Payments: receipts and failures go to the residents of the paying tenancy.
    const payment = (await db.query("select id,public_reference from public.payments where organization_id=$1 and tenancy_id=$2 order by created_at limit 1",
      [organizationId, tenancyId])).rows[0];
    assert(payment, "Fixture: the tenancy has no payment to receipt.");
    const receiptDocumentId = "e0000000-0000-4000-8000-0000000000d1";
    await outbox("receipt.generated", "payment", payment.id, { paymentId: payment.id, documentId: receiptDocumentId });
    await outbox("payment.failed", "payment", payment.id, { paymentId: payment.id, failureCode: "insufficient_funds" });
    // Earlier steps in this chain already produced real receipts after the migration; look only at ours.
    const receipt = (await jobs("payment_receipt", resident)).filter((job) => job.payload.documentId === receiptDocumentId);
    const failed = (await jobs("payment_failed", resident)).filter((job) => job.payload.paymentReference === payment.public_reference);
    assert(receipt.length === 1 && receipt[0].payload.documentId === receiptDocumentId && receipt[0].payload.paymentReference === payment.public_reference,
      "The resident was not emailed their receipt.");
    assert(failed.length === 1 && failed[0].payload.documentId === null, "The resident was not told a payment failed.");

    // A malformed event never undoes the command that wrote it.
    const malformed = await outbox("receipt.generated", "payment", payment.id, { paymentId: "not-a-uuid", documentId: receiptDocumentId });
    assert(malformed && (await jobs("payment_receipt", resident)).filter((job) => job.payload.documentId === receiptDocumentId).length === 1,
      "A malformed operational event either blocked the outbox write or produced mail.");

    // Rent: a charge posted for today is news; a backdated one is not. Charges are inserted with
    // triggers off, so only this test's own outbox rows exercise the consumer.
    const template = (await db.query("select * from public.charges where organization_id=$1 and tenancy_id=$2 and charge_type='rent' limit 1",
      [organizationId, tenancyId])).rows[0];
    assert(template, "Fixture: the tenancy has no rent charge to copy.");
    const insertCharge = async (id, dueDateSql) => {
      await db.exec("reset role; set session_replication_role = replica");
      await db.query(`insert into public.charges(id,organization_id,accounting_book_id,receivable_account_id,tenancy_id,charge_type,description,
          due_date,amount_minor,currency_code,status,journal_transaction_id)
        values ($1,$2,$3,$4,$5,'rent','Rent',${dueDateSql},150000,$6,'open',$7)`,
        [id, organizationId, template.accounting_book_id, template.receivable_account_id, tenancyId, template.currency_code, template.journal_transaction_id]);
      await db.exec("set session_replication_role = origin");
    };
    const dueToday = "e0000000-0000-4000-8000-0000000000c1";
    const backdated = "e0000000-0000-4000-8000-0000000000c2";
    const overdue = "e0000000-0000-4000-8000-0000000000c3";
    await insertCharge(dueToday, "current_date");
    await insertCharge(backdated, "current_date-30");
    await insertCharge(overdue, "current_date-4");
    await outbox("charge.posted", "charge", dueToday, { chargeId: dueToday });
    await outbox("charge.posted", "charge", backdated, { chargeId: backdated });
    const due = (await jobs("payment_due", resident)).filter((job) => job.payload.amountMinor === 150000);
    assert(due.length === 1, "Rent due today did not email the resident exactly once.");

    await db.exec("reset role; set role service_role");
    const firstSweep = (await db.query("select public.queue_overdue_rent_reminders(500) as count")).rows[0].count;
    const secondSweep = (await db.query("select public.queue_overdue_rent_reminders(500) as count")).rows[0].count;
    await db.exec("reset role");
    const reminders = (await jobs("payment_overdue", resident)).filter((job) => job.payload.chargeId === overdue);
    assert(firstSweep >= 1 && secondSweep === 0 && reminders.length === 1 && reminders[0].payload.amountMinor === 150000,
      "The overdue sweep did not send exactly one reminder for rent four days late.");
    assert((await jobs("payment_overdue", resident)).every((job) => job.payload.chargeId !== backdated),
      "The overdue sweep reminded a resident about rent thirty days late, outside its window.");
    await as(resident);
    await refuse(() => db.query("select public.queue_overdue_rent_reminders(10)"), "permission denied");
    await db.exec("reset role");

    // Owners: statements, remittances and approvals.
    const ownerLinked = (await db.query(`select count(*)::int as n from public.user_relationships
      where organization_id=$1 and relationship_type='owner_entity' and relationship_id=$2 and user_id=$3 and status='active'`,
      [organizationId, ownerEntityId, ownerUser])).rows[0].n;
    if (!ownerLinked) {
      await db.query(`insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status)
        values ($1,$2,'owner_entity',$3,'active')`, [ownerUser, organizationId, ownerEntityId]);
    }
    const snapshotId = "e0000000-0000-4000-8000-0000000000a1";
    await outbox("owner_statement.finalized", "owner_statement_snapshot", snapshotId, {
      snapshotId, ownerId: ownerEntityId, propertyId, period: { start: "2026-11-01", end: "2026-11-30" },
    });
    await outbox("owner_remittance.recorded", "owner_remittance", "e0000000-0000-4000-8000-0000000000a2", {
      remittanceId: "e0000000-0000-4000-8000-0000000000a2", ownerId: ownerEntityId, propertyId, amountMinor: 98000, currency: "USD",
    });
    const statement = (await jobs("owner_statement_ready", ownerUser)).filter((job) => job.payload.snapshotId === snapshotId);
    const remittance = (await jobs("owner_remittance_recorded", ownerUser)).filter((job) => job.payload.amountMinor === 98000);
    assert(statement.length === 1 && statement[0].payload.snapshotId === snapshotId && statement[0].payload.periodEnd === "2026-11-30"
      && statement[0].payload.propertyName, "The owner was not emailed when their statement was finalized.");
    assert(remittance.length === 1 && remittance[0].payload.amountMinor === 98000 && remittance[0].payload.currencyCode === "USD",
      "The owner was not emailed when a remittance was recorded.");

    const approval = (await db.query(`select id,work_order_id,approval_round from public.owner_approval_requests
      where organization_id=$1 and owner_entity_id=$2 order by approval_round desc,id limit 1`, [organizationId, ownerEntityId])).rows[0];
    if (approval) {
      await db.exec("set session_replication_role = replica");
      await db.query("update public.owner_approval_requests set status='pending',decided_at=null where id=$1", [approval.id]);
      await db.exec("set session_replication_role = origin");
      await outbox("owner_approval.requested", "work_order", approval.work_order_id, { workOrderId: approval.work_order_id, round: approval.approval_round });
      const asked = await jobs("owner_approval_requested", ownerUser);
      assert(asked.some((job) => job.payload.approvalId === approval.id), "The owner was not emailed an approval request.");
    }

    // Every job this file produced is one the worker can render: no template code outside the set.
    const codes = (await db.query(`select distinct template_code from private.notification_jobs
      where organization_id=$1 and (idempotency_key like 'ops:%' or idempotency_key like 'rent-overdue:%')`, [organizationId])).rows
      .map((row) => row.template_code).sort();
    const known = ["maintenance_request_assigned", "maintenance_request_submitted_operator", "maintenance_request_update",
      "owner_approval_requested", "owner_remittance_recorded", "owner_statement_ready", "payment_due", "payment_failed",
      "payment_overdue", "payment_receipt"];
    assert(codes.every((code) => known.includes(code)), `Operational jobs used an unknown template: ${codes.join(",")}`);
    return { assigned: true, jobs: codes.length, overdueReminders: firstSweep };
  } finally {
    await db.exec("rollback");
    await db.exec("reset role");
  }
}
