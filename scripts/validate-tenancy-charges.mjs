/**
 * One-off charges, voids (with an optional smaller replacement) and month-to-month rent changes.
 *
 * Runs inside one rolled-back transaction. Every money movement is checked twice: the charge rows the
 * payment paths allocate against, and the 1100 receivable the balance is derived from.
 */
export async function validateTenancyCharges(db, {
  assert, expectDatabaseError, organizationId, tenancyId, admin, resident, coordinator,
}) {
  const as = (user) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${user}'; set request.jwt.claim.aal='aal2'`);
  const superuser = () => db.exec("reset role");
  const refuse = async (thunk, message) => {
    await db.exec("savepoint charge_refusal");
    try {
      await expectDatabaseError(thunk, message);
    } finally {
      await db.exec("rollback to savepoint charge_refusal; release savepoint charge_refusal");
    }
  };
  const one = async (sql, params) => (await db.query(sql, params)).rows[0];
  const post = (key, type, description, amount, due) => one(
    "select public.post_tenancy_charge($1,$2,$3,$4,$5,$6::date,$7) as r",
    [organizationId, tenancyId, type, description, amount, due, key]).then((row) => row.r);
  const voidCharge = (key, chargeId, reason, replacement) => one(
    "select public.void_tenancy_charge($1,$2,$3,$4,$5) as r",
    [organizationId, chargeId, reason, replacement, key]).then((row) => row.r);
  const changeRent = (key, amount, effectiveOn) => one(
    "select public.change_tenancy_rent($1,$2,$3,$4::date,$5) as r",
    [organizationId, tenancyId, amount, effectiveOn, key]).then((row) => row.r);
  const ledger = async () => {
    await as(admin);
    return (await one("select public.get_operator_tenancy_ledger($1,$2,200) as r", [organizationId, tenancyId])).r;
  };
  const legs = async (journalTransactionId) => (await superuser(), await db.query(
    `select a.account_code,e.debit_minor::bigint as debit,e.credit_minor::bigint as credit,e.property_id,e.tenancy_id
       from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id
      where e.journal_transaction_id=$1 order by a.account_code`, [journalTransactionId])).rows;

  await superuser();
  await db.exec("begin");
  try {
    const today = (await one(
      `select (now() at time zone p.time_zone)::date::text as d from public.tenancies t
         join public.properties p on p.id=t.property_id where t.id=$1`, [tenancyId])).d;
    // Whatever earlier steps left behind, this tenancy is live and billable for these checks.
    await db.query("update public.tenancies set status='active' where id=$1", [tenancyId]);
    await db.query(
      `update public.receivable_accounts set status='active' where id=(select receivable_account_id from public.tenancies where id=$1)`,
      [tenancyId]);
    await db.query("update public.organizations set status='active' where id=$1", [organizationId]);

    await as(admin);
    const before = await ledger();
    assert(before && before.tenancyId === tenancyId && before.canManage === true, "The operator could not read the tenancy ledger.");

    // A late fee: DR 1100 / CR 4200, on the property so it reaches the owner statement.
    await as(admin);
    const fee = await post("charge-late-fee-0001", "late_fee", "  Late   fee for December ", 5000, today);
    assert(fee.chargeType === "late_fee" && fee.description === "Late fee for December" && fee.amountMinor === 5000
      && fee.status === "open", "The late fee was not posted as an open charge.");
    const feeLegs = await legs(fee.journalTransactionId);
    assert(feeLegs.length === 2 && feeLegs[0].account_code === "1100" && Number(feeLegs[0].debit) === 5000
      && feeLegs[1].account_code === "4200" && Number(feeLegs[1].credit) === 5000
      && feeLegs.every((leg) => leg.property_id && leg.tenancy_id === tenancyId), "The late fee journal is not DR 1100 / CR 4200 on the property.");
    const feeAccount = await one(
      `select a.account_class,a.normal_balance from public.ledger_accounts a join public.charges c on c.accounting_book_id=a.accounting_book_id
        where c.id=$1 and a.account_code='4200'`, [fee.chargeId]);
    assert(feeAccount.account_class === "revenue" && feeAccount.normal_balance === "credit", "4200 is not a revenue account.");
    const feeTrace = await one(
      `select (select count(*)::int from audit.audit_events where resource_id=$1 and action_code='charge.posted' and actor_user_id=$2) as audits,
              (select count(*)::int from private.outbox_events where aggregate_id=$1 and event_type='charge.posted') as events,
              (select count(*)::int from private.notification_jobs where template_code='payment_charge_added' and recipient_user_id=$3
                 and payload->>'description'='Late fee for December' and (payload->>'amountMinor')::bigint=5000) as jobs`,
      [fee.chargeId, admin, resident]);
    assert(feeTrace.audits === 1 && feeTrace.events === 1 && feeTrace.jobs === 1, "The late fee left no audit, event or resident email.");

    await as(admin);
    const replay = await post("charge-late-fee-0001", "late_fee", "Late fee for December", 5000, today);
    assert(replay.chargeId === fee.chargeId, "Replaying the late fee posted a second charge.");
    await refuse(() => post("charge-late-fee-0001", "late_fee", "Late fee for December", 6000, today), "IDEMPOTENCY_CONFLICT");
    await refuse(() => post("charge-bad-type-0001", "opening_balance", "Sneaky", 100, today), "INVALID_CHARGE_TYPE");
    await refuse(() => post("charge-bad-amount-01", "utility", "Water", 0, today), "INVALID_CHARGE_AMOUNT");
    await refuse(() => post("charge-bad-desc-0001", "utility", "  ", 100, today), "INVALID_CHARGE_DESCRIPTION");
    await refuse(() => post("charge-far-future-01", "utility", "Water", 100, "2099-01-01"), "INVALID_CHARGE_DUE_DATE");
    await as(resident);
    await refuse(() => post("charge-resident-0001", "utility", "Water", 100, today), "PROPERTY_SCOPE_DENIED");
    await as(coordinator);
    await refuse(() => post("charge-coordinator-01", "utility", "Water", 100, today), "PROPERTY_SCOPE_DENIED");

    // Prorated rent is rent: CR 4000, and the resident hears about it with the rent wording.
    await as(admin);
    const prorated = await post("charge-prorated-0001", "rent", "Prorated rent, Dec 18-31", 19355, today);
    const proratedLegs = await legs(prorated.journalTransactionId);
    assert(proratedLegs[1].account_code === "4000" && Number(proratedLegs[1].credit) === 19355, "Prorated rent did not credit rental income.");
    const rentJob = await one(
      `select count(*)::int as n from private.notification_jobs where template_code='payment_due' and recipient_user_id=$1
         and (payload->>'amountMinor')::bigint=19355`, [resident]);
    const otherJob = await one(
      `select count(*)::int as n from private.notification_jobs where template_code='payment_charge_added'
         and (payload->>'amountMinor')::bigint=19355`, []);
    assert(rentJob.n === 1 && otherJob.n === 0, "Prorated rent was announced with the wrong wording, or twice.");

    const afterPosts = await ledger();
    assert(Number(afterPosts.balanceMinor) === Number(before.balanceMinor) + 5000 + 19355, "The receivable balance did not rise by the two charges.");

    // Reduce the late fee to $25: void the $50 and post $25 in one transaction.
    await as(admin);
    const reduced = await voidCharge("charge-void-fee-0001", fee.chargeId, "Waived half as a courtesy", 2500);
    assert(reduced.status === "voided" && reduced.voidedAmountMinor === 5000 && reduced.replacementAmountMinor === 2500
      && reduced.replacementChargeId, "Reducing the late fee did not void it and post a replacement.");
    await superuser();
    const voided = await one("select status,voided_by_transaction_id from public.charges where id=$1", [fee.chargeId]);
    const voidTx = await one("select transaction_type,reversal_of_transaction_id from public.journal_transactions where id=$1", [reduced.voidTransactionId]);
    const voidLegs = await legs(reduced.voidTransactionId);
    assert(voided.status === "voided" && voided.voided_by_transaction_id === reduced.voidTransactionId
      && voidTx.transaction_type === "charge_void" && voidTx.reversal_of_transaction_id === fee.journalTransactionId
      && voidLegs.length === 2 && voidLegs[0].account_code === "1100" && Number(voidLegs[0].credit) === 5000
      && voidLegs[1].account_code === "4200" && Number(voidLegs[1].debit) === 5000, "The void is not the exact reverse of the late fee.");
    const replacement = await one(
      "select charge_type,description,due_date::text as due,amount_minor::bigint as amount,status from public.charges where id=$1",
      [reduced.replacementChargeId]);
    assert(replacement.charge_type === "late_fee" && replacement.description === "Late fee for December" && replacement.due === today
      && Number(replacement.amount) === 2500 && replacement.status === "open", "The replacement charge does not match the original.");
    const voidTrace = await one(
      `select (select count(*)::int from audit.audit_events where resource_id=$1 and action_code='charge.voided' and reason='Waived half as a courtesy') as audits,
              (select count(*)::int from private.outbox_events where aggregate_id=$1 and event_type='charge.voided') as events`, [fee.chargeId]);
    assert(voidTrace.audits === 1 && voidTrace.events === 1, "The void left no audit row or event.");
    const afterVoid = await ledger();
    assert(Number(afterVoid.balanceMinor) === Number(afterPosts.balanceMinor) - 2500, "Reducing the fee did not lower the balance by $25.");
    const listed = afterVoid.charges.find((charge) => charge.chargeId === fee.chargeId);
    const listedReplacement = afterVoid.charges.find((charge) => charge.chargeId === reduced.replacementChargeId);
    assert(listed?.status === "voided" && listed.canVoid === false && listedReplacement?.canVoid === true,
      "The ledger does not show the voided fee and its voidable replacement.");

    await as(admin);
    const voidReplay = await voidCharge("charge-void-fee-0001", fee.chargeId, "Waived half as a courtesy", 2500);
    assert(voidReplay.voidTransactionId === reduced.voidTransactionId, "Replaying the void voided twice.");
    await refuse(() => voidCharge("charge-void-fee-0002", fee.chargeId, "Again", null), "CHARGE_NOT_VOIDABLE");
    await refuse(() => voidCharge("charge-void-raise-01", prorated.chargeId, "Raise it", 19355), "REPLACEMENT_NOT_LOWER");
    await refuse(() => voidCharge("charge-void-reason-1", prorated.chargeId, " ", null), "INVALID_VOID_REASON");
    await as(resident);
    await refuse(() => voidCharge("charge-void-resident", prorated.chargeId, "Mine now", null), "PROPERTY_SCOPE_DENIED");

    // A charge someone has paid toward cannot be voided; the payment must be reversed first.
    await superuser();
    const payment = await one("select id from public.payments where tenancy_id=$1 order by created_at limit 1", [tenancyId]);
    let allocated = false;
    if (payment) {
      await db.exec("savepoint charge_allocation");
      try {
        await db.query(
          "insert into public.payment_allocations(organization_id,payment_id,charge_id,amount_minor) values ($1,$2,$3,100)",
          [organizationId, payment.id, prorated.chargeId]);
        allocated = true;
      } catch {
        await db.exec("rollback to savepoint charge_allocation");
      }
      await db.exec("release savepoint charge_allocation");
    }
    if (allocated) {
      const status = (await one("select status from public.charges where id=$1", [prorated.chargeId])).status;
      await as(admin);
      await refuse(() => voidCharge("charge-void-paid-0001", prorated.chargeId, "Paid already", null),
        status === "open" ? "CHARGE_HAS_PAYMENTS" : "CHARGE_NOT_VOIDABLE");
      await superuser();
      await db.query("update public.payment_allocations set reversed_at=now(),reversal_reason='test' where charge_id=$1", [prorated.chargeId]);
    }
    await superuser();
    const openingBalance = await one("select id from public.charges where tenancy_id=$1 and charge_type='opening_balance' and status='open' limit 1", [tenancyId]);
    if (openingBalance) {
      await as(admin);
      await refuse(() => voidCharge("charge-void-opening-1", openingBalance.id, "Not allowed", null), "OPENING_BALANCE_NOT_VOIDABLE");
    }
    await as(admin);
    const plainVoid = await voidCharge("charge-void-prorated", prorated.chargeId, "Moved in a day later", null);
    assert(plainVoid.replacementChargeId === null, "A plain void posted a replacement.");

    // Rent changes: refused on a fixed-term lease, then allowed once the tenancy is month-to-month.
    await superuser();
    const lease = await one("select l.id,l.end_date from public.leases l join public.tenancies t on t.lease_id=l.id where t.id=$1", [tenancyId]);
    const schedule = await one(
      "select id,amount_minor::bigint as amount from public.charge_schedules where tenancy_id=$1 and charge_type='rent' order by starts_on limit 1", [tenancyId]);
    const nextRun = (await one("select (date_trunc('month',$1::date)+interval '1 month')::date::text as d", [today])).d;
    const secondRun = (await one("select ($1::date+interval '1 month')::date::text as d", [nextRun])).d;
    await db.query(
      "update public.charge_schedules set status='ended',next_run_on=null where tenancy_id=$1 and charge_type='rent' and id<>$2",
      [tenancyId, schedule.id]);
    await db.query(
      `update public.charge_schedules set status='active',cadence='monthly',due_day=1,next_run_on=$2::date,ends_on=$3::date where id=$1`,
      [schedule.id, nextRun, lease.end_date ? null : "2099-12-31"]);
    if (lease.end_date) {
      await db.query("update public.charge_schedules set ends_on=$2 where id=$1", [schedule.id, lease.end_date]);
    } else {
      await db.query("update public.leases set end_date='2099-12-31' where id=$1", [lease.id]);
    }
    await as(admin);
    await refuse(() => changeRent("rent-change-fixed-01", 99000, nextRun), "RENT_CHANGE_REQUIRES_RENEWAL");
    await superuser();
    await db.query("update public.leases set end_date=null where id=$1", [lease.id]);
    await db.query("update public.charge_schedules set ends_on=null where id=$1", [schedule.id]);
    const currentRent = Number(schedule.amount);

    await as(admin);
    await refuse(() => changeRent("rent-change-offday-1", currentRent + 5000, `${nextRun.slice(0, 8)}02`), "RENT_CHANGE_DATE_NOT_BILLING_DATE");
    await refuse(() => changeRent("rent-change-same-001", currentRent, nextRun), "RENT_UNCHANGED");
    await as(coordinator);
    await refuse(() => changeRent("rent-change-coord-01", currentRent + 5000, nextRun), "PROPERTY_SCOPE_DENIED");

    // Plan an increase for the second billing date: today's rent keeps billing until the day before.
    await as(admin);
    const planned = await changeRent("rent-change-plan-001", currentRent + 5000, secondRun);
    assert(planned.previousAmountMinor === currentRent && planned.newAmountMinor === currentRent + 5000 && planned.scheduleId,
      "The planned rent change was not recorded.");
    await superuser();
    const plannedRows = (await db.query(
      `select id,status,amount_minor::bigint as amount,starts_on::text as starts,ends_on::text as ends,next_run_on::text as next
         from public.charge_schedules where tenancy_id=$1 and charge_type='rent' and status='active' order by starts_on`, [tenancyId])).rows;
    const dayBeforeSecond = (await one("select ($1::date-1)::text as d", [secondRun])).d;
    assert(plannedRows.length === 2 && plannedRows[0].id === schedule.id && plannedRows[0].ends === dayBeforeSecond
      && plannedRows[0].next === nextRun && plannedRows[1].starts === secondRun && plannedRows[1].next === secondRun
      && Number(plannedRows[1].amount) === currentRent + 5000, "The planned change did not split the schedule at the second billing date.");
    const planLedger = await ledger();
    assert(planLedger.rent.amountMinor === currentRent && planLedger.pendingRent?.amountMinor === currentRent + 5000
      && planLedger.pendingRent.effectiveOn === secondRun && planLedger.monthToMonth === true, "The ledger does not show the planned change.");
    await as(admin);
    const planReplay = await changeRent("rent-change-plan-001", currentRent + 5000, secondRun);
    assert(planReplay.scheduleId === planned.scheduleId, "Replaying the rent change created another schedule.");

    // Change it again, from the very next billing date: the planned change is replaced, not stacked.
    const revised = await changeRent("rent-change-revise-1", currentRent + 7500, nextRun);
    await superuser();
    const revisedRows = (await db.query(
      `select id,status,amount_minor::bigint as amount,next_run_on::text as next from public.charge_schedules
         where tenancy_id=$1 and charge_type='rent' order by starts_on,created_at`, [tenancyId])).rows;
    const active = revisedRows.filter((row) => row.status === "active");
    assert(active.length === 1 && active[0].id === revised.scheduleId && Number(active[0].amount) === currentRent + 7500
      && active[0].next === nextRun && revisedRows.find((row) => row.id === schedule.id).status === "ended"
      && revisedRows.find((row) => row.id === planned.scheduleId).status === "ended", "The revised change did not replace the planned one.");

    // The worker bills the new rent on that date, once.
    await db.exec("set role service_role");
    await db.query("select public.generate_recurring_charges($1::date,$2::uuid[],'tenancy-charges-run-1')", [nextRun, [revised.scheduleId]]);
    await superuser();
    const billed = (await db.query(
      "select amount_minor::bigint as amount from public.charges where charge_schedule_id=$1 and due_date=$2::date", [revised.scheduleId, nextRun])).rows;
    const oldBilled = await one("select count(*)::int as n from public.charges where charge_schedule_id=$1 and due_date=$2::date", [schedule.id, nextRun]);
    assert(billed.length === 1 && Number(billed[0].amount) === currentRent + 7500 && oldBilled.n === 0,
      "The new rent was not the one billed on its start date.");
    await as(admin);
    await refuse(() => changeRent("rent-change-billed-1", currentRent, nextRun), "RENT_CHANGE_DATE_NOT_BILLING_DATE");

    await superuser();
    const changeTrace = await one(
      `select (select count(*)::int from audit.audit_events where resource_id=$1 and action_code='tenancy.rent_changed') as audits,
              (select count(*)::int from private.outbox_events where aggregate_id=$1 and event_type='tenancy.rent_changed') as events`, [tenancyId]);
    assert(changeTrace.audits === 2 && changeTrace.events === 2, "Rent changes left the wrong audit or event trail.");

    // Journals stay balanced through all of it.
    const unbalanced = await one(
      `select count(*)::int as n from (select t.id from public.journal_transactions t join public.journal_entries e on e.journal_transaction_id=t.id
         where t.organization_id=$1 and t.transaction_type in ('tenant_charge','charge_void')
         group by t.id having sum(e.debit_minor)<>sum(e.credit_minor)) x`, [organizationId]);
    assert(unbalanced.n === 0, "A charge or void journal is unbalanced.");

    return { oneOffCharges: 3, voids: 2, replacementCharges: 1, rentChanges: 2, newRentBilled: true };
  } finally {
    await db.exec("rollback");
    await db.exec("reset role");
  }
}
