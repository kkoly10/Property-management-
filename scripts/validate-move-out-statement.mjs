/**
 * Move-out: the deposit deadline rule, the forwarding address, deadline reminders and the itemized
 * final statement. Runs inside one rolled-back transaction on an active tenancy, records its hand-back
 * through the real closeout command, and seeds deposit register rows directly (the register's own
 * commands are covered elsewhere).
 */
import { randomUUID } from "node:crypto";

export async function validateMoveOutStatement(db, {
  assert, expectDatabaseError, organizationId, tenancyId, admin, resident, coordinator,
}) {
  const as = (user) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${user}'; set request.jwt.claim.aal='aal2'`);
  const superuser = () => db.exec("reset role");
  const refuse = async (thunk, message) => {
    await db.exec("savepoint move_out_refusal");
    try {
      await expectDatabaseError(thunk, message);
    } finally {
      await db.exec("rollback to savepoint move_out_refusal; release savepoint move_out_refusal");
    }
  };
  const call = async (sql, params) => (await db.query(`select ${sql} as r`, params)).rows[0].r;
  const one = async (sql, params) => (await db.query(sql, params)).rows[0];

  await superuser();
  await db.exec("begin");
  try {
    const tenancy = await one(
      `select t.property_id,t.status,a.currency_code,(now() at time zone p.time_zone)::date::text as today
         from public.tenancies t join public.properties p on p.id=t.property_id
         join public.receivable_accounts a on a.id=t.receivable_account_id where t.id=$1`, [tenancyId]);
    await db.query("update public.tenancies set status='active' where id=$1", [tenancyId]);
    await db.query("update public.organizations set status='active' where id=$1", [organizationId]);

    // Nothing to show a resident who is not moving out.
    await as(resident);
    const before = await call("public.get_my_move_outs()");
    assert(Array.isArray(before) && !before.some((item) => item.tenancyId === tenancyId), "An active tenancy was listed as a move-out.");

    // The resident gives a forwarding address; staff outside the lease cannot.
    await refuse(() => call("public.set_tenancy_forwarding_address($1,$2,$3)", [tenancyId, "short", "forward-short-0001"]), "INVALID_FORWARDING_ADDRESS");
    const address = "  12 Harbor   Street\r\n\r\nApt 4\nSpringfield, IL 62701  ";
    const given = await call("public.set_tenancy_forwarding_address($1,$2,$3)", [tenancyId, address, "forward-resident-01"]);
    assert(given.providedByKind === "resident" && given.changed === true, "The resident's forwarding address was not saved.");
    const replay = await call("public.set_tenancy_forwarding_address($1,$2,$3)", [tenancyId, address, "forward-resident-01"]);
    assert(replay.changed === true && replay.firstProvidedAt === given.firstProvidedAt, "Replaying the address did not return the stored response.");
    await refuse(() => call("public.set_tenancy_forwarding_address($1,$2,$3)", [tenancyId, "1 Other Road, Town", "forward-resident-01"]), "IDEMPOTENCY_CONFLICT");
    await as(coordinator);
    await refuse(() => call("public.set_tenancy_forwarding_address($1,$2,$3)", [tenancyId, "1 Other Road, Town", "forward-coord-0001"]), "TENANCY_SCOPE_DENIED");
    await superuser();
    const stored = await one("select address,provided_by_kind from private.tenancy_forwarding_addresses where tenancy_id=$1", [tenancyId]);
    assert(stored.address === "12 Harbor Street\nApt 4\nSpringfield, IL 62701", `The address was not normalized: ${JSON.stringify(stored.address)}`);

    // The property rule, set by staff who manage the lease.
    await as(coordinator);
    await refuse(() => call("public.set_property_deposit_rule($1,$2,21,'move_out',$3)", [organizationId, tenancy.property_id, "deposit-rule-coord1"]), "PROPERTY_SCOPE_DENIED");
    await as(admin);
    await refuse(() => call("public.set_property_deposit_rule($1,$2,0,'move_out',$3)", [organizationId, tenancy.property_id, "deposit-rule-zero01"]), "INVALID_DEPOSIT_RETURN_DAYS");
    await refuse(() => call("public.set_property_deposit_rule($1,$2,21,'whenever',$3)", [organizationId, tenancy.property_id, "deposit-rule-clock1"]), "INVALID_DEPOSIT_CLOCK_START");
    const rule = await call("public.set_property_deposit_rule($1,$2,21,'later_of_move_out_and_address',$3)",
      [organizationId, tenancy.property_id, "deposit-rule-0000001"]);
    assert(rule.changed === true && rule.returnDays === 21, "The deposit rule was not saved.");
    const open = await call("public.get_tenancy_move_out($1,$2)", [organizationId, tenancyId]);
    assert(open.closeoutState === "open" && open.deadline === null && open.canIssue === false && open.preview === null
      && open.forwardingAddress?.providedByKind === "resident", "Before hand-back the move-out read is wrong.");
    await refuse(() => call("public.issue_tenancy_final_statement($1,$2,null,$3)", [organizationId, tenancyId, "statement-early-001"]), "MOVE_OUT_NOT_RECORDED");

    // Hand-back through the real closeout command.
    const handback = await call("public.transition_tenancy_closeout($1,$2,'record_return',0,$3::date,true,$4::uuid)",
      [organizationId, tenancyId, tenancy.today, randomUUID()]);
    assert(handback.state === "returned", "The hand-back was not recorded.");

    // A deposit of 1,500.00: 400.00 kept for cleaning, 1,100.00 refunded. A corrected entry is left out.
    await superuser();
    const receipt = randomUUID();
    const seed = (version, kind, amount, extra) => db.query(
      `insert into private.tenancy_deposit_entries(id,organization_id,tenancy_id,version,kind,amount_minor,currency_code,effective_on,
         target_id,reference,detail,custodian,actor_user_id,operation_key,request_hash)
       values ($1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10,$11,$12,$13,$14,'seed')`,
      [extra.id ?? randomUUID(), organizationId, tenancyId, version, kind, amount, tenancy.currency_code, tenancy.today,
        extra.target ?? null, extra.reference ?? null, extra.detail ?? null, extra.custodian ?? null, admin, randomUUID()]);
    await seed(1, "receipt", 150000, { id: receipt, reference: "DEP-1", custodian: "Operating bank" });
    await seed(2, "other", 40000, { target: receipt, reference: "CLEAN-1", detail: "Carpet cleaning" });
    await seed(3, "refund", 110000, { target: receipt, reference: "CHECK-1042" });
    const mistaken = randomUUID();
    await seed(4, "other", 5000, { id: mistaken, target: receipt, reference: "OOPS-1", detail: "Entered twice" });
    await seed(5, "correction", 0, { target: mistaken, detail: "Duplicate entry" });

    await as(admin);
    const returned = await call("public.get_tenancy_move_out($1,$2)", [organizationId, tenancyId]);
    const deposit = returned.preview?.deposit;
    assert(returned.closeoutState === "returned" && returned.canIssue === true, "After hand-back the statement cannot be issued.");
    assert(returned.deadline?.clockStart === "later_of_move_out_and_address" && returned.deadline.waitingForAddress === false
      && returned.daysLeft === 21, `The deadline is wrong: ${JSON.stringify(returned.deadline)} daysLeft=${returned.daysLeft}`);
    assert(Number(deposit.receivedMinor) === 150000 && Number(deposit.deductedMinor) === 40000 && Number(deposit.refundedMinor) === 110000
      && Number(deposit.heldMinor) === 0 && deposit.deductions.length === 1 && deposit.deductions[0].detail === "Carpet cleaning",
      `The statement preview does not itemize the deposit: ${JSON.stringify(deposit)}`);
    assert(returned.preview.forwardingAddress === stored.address && returned.preview.movedOutOn === tenancy.today,
      "The statement preview is missing the address or move-out date.");

    // Reminders go to whoever recorded the hand-back, once per stage, and stop once a statement is issued.
    const remind = async () => { await db.exec("reset role; set role service_role"); const n = await call("public.queue_deposit_deadline_reminders(200)"); await superuser(); return n; };
    assert(await remind() === 0, "A reminder was queued three weeks before the deadline.");
    await as(admin);
    await call("public.set_property_deposit_rule($1,$2,5,'later_of_move_out_and_address',$3)", [organizationId, tenancy.property_id, "deposit-rule-0000002"]);
    assert(await remind() === 1, "No reminder was queued five days before the deadline.");
    assert(await remind() === 0, "The same reminder was queued twice.");
    const reminder = await one("select recipient_user_id,payload from private.notification_jobs where template_code='deposit_return_due' and payload->>'tenancyId'=$1", [tenancyId]);
    assert(reminder.recipient_user_id === admin && reminder.payload.stage === "ahead", "The reminder went to the wrong person or stage.");

    await as(coordinator);
    await refuse(() => call("public.issue_tenancy_final_statement($1,$2,null,$3)", [organizationId, tenancyId, "statement-coord-01"]), "PROPERTY_SCOPE_DENIED");
    await as(admin);
    await refuse(() => call("public.issue_tenancy_final_statement($1,$2,$3,$4)", [organizationId, tenancyId, "x".repeat(1001), "statement-long-0001"]), "INVALID_STATEMENT_NOTE");
    const issued = await call("public.issue_tenancy_final_statement($1,$2,$3,$4)", [organizationId, tenancyId, "Refund mailed by check.", "statement-first-001"]);
    assert(issued.version === 1, "The first statement is not version 1.");
    const issuedReplay = await call("public.issue_tenancy_final_statement($1,$2,$3,$4)", [organizationId, tenancyId, "Refund mailed by check.", "statement-first-001"]);
    assert(issuedReplay.statementId === issued.statementId, "Replaying the statement issued a second one.");
    await refuse(() => call("public.issue_tenancy_final_statement($1,$2,null,$3)", [organizationId, tenancyId, "statement-first-001"]), "IDEMPOTENCY_CONFLICT");
    assert(await remind() === 0, "A reminder was queued after the statement was issued.");

    await superuser();
    const recipients = (await one("select count(*)::int as n from private.tenancy_statement_recipients($1,$2)", [organizationId, tenancyId])).n;
    const mailed = (await one("select count(*)::int as n from private.notification_jobs where template_code='deposit_final_statement' and payload->>'tenancyId'=$1", [tenancyId])).n;
    assert(mailed === recipients, `The statement emailed ${mailed} people, expected ${recipients}.`);
    await refuse(() => db.query("update private.tenancy_final_statements set statement='{}'::jsonb where id=$1", [issued.statementId]), "APPEND_ONLY_RECORD");

    // The resident sees the statement exactly as issued, if they can still open this home's finances.
    const canOpen = (await one("select private.can_access_tenancy_finances($1,$2) as ok", [tenancyId, resident])).ok;
    await as(resident);
    const mine = (await call("public.get_my_move_outs()")).filter((item) => item.tenancyId === tenancyId);
    assert(mine.length === (canOpen ? 1 : 0), "The resident's move-out list does not match their access.");
    if (canOpen) {
      assert(mine[0].statement?.statementId === issued.statementId && mine[0].statement.note === "Refund mailed by check."
        && mine[0].forwardingAddress === stored.address, "The resident does not see the issued statement.");
    }

    await as(admin);
    const second = await call("public.issue_tenancy_final_statement($1,$2,null,$3)", [organizationId, tenancyId, "statement-second-01"]);
    const listed = await call("public.get_tenancy_move_out($1,$2)", [organizationId, tenancyId]);
    assert(second.version === 2 && listed.statements.length === 2 && listed.latestStatement.version === 2, "A corrected statement did not become version 2.");

    await superuser();
    const trace = await one(
      `select (select count(*)::int from audit.audit_events where resource_id=$1 and action_code='tenancy.final_statement_issued') as issued,
              (select count(*)::int from audit.audit_events where resource_id=$1 and action_code='tenancy.forwarding_address_set') as addresses,
              (select count(*)::int from audit.audit_events where resource_id=$2 and action_code='property.deposit_rule_changed') as rules`,
      [tenancyId, tenancy.property_id]);
    assert(trace.issued === 2 && trace.addresses === 1 && trace.rules === 2, `Wrong audit trail: ${JSON.stringify(trace)}`);

    return { statementsIssued: 2, reminders: 1, statementEmails: mailed, residentSeesStatement: canOpen };
  } finally {
    await db.exec("rollback");
    await db.exec("reset role");
  }
}
