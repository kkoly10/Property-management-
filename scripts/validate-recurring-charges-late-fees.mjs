/**
 * Recurring charges other than rent, automatic late fees, "next due" across several schedules, and the
 * move-in gap (20261219070000). Runs inside one rolled-back transaction on the shared finance tenancy.
 */
export async function validateRecurringChargesAndLateFees(db, {
  assert, expectDatabaseError, organizationId, tenancyId, admin, resident, coordinator,
}) {
  const as = (user) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${user}'; set request.jwt.claim.aal='aal2'`);
  const superuser = () => db.exec("reset role");
  const refuse = async (thunk, message) => {
    await db.exec("savepoint recurring_refusal");
    try {
      await expectDatabaseError(thunk, message);
    } finally {
      await db.exec("rollback to savepoint recurring_refusal; release savepoint recurring_refusal");
    }
  };
  const one = async (sql, params) => (await db.query(sql, params)).rows[0];
  const addRecurring = (key, type, description, amount, first, ends) => one(
    "select public.add_recurring_tenancy_charge($1,$2,$3,$4,$5,$6::date,$7::date,$8) as r",
    [organizationId, tenancyId, type, description, amount, first, ends, key]).then((row) => row.r);
  const endRecurring = (key, scheduleId) => one("select public.end_recurring_tenancy_charge($1,$2,$3) as r",
    [organizationId, scheduleId, key]).then((row) => row.r);
  const setRule = (key, kind, amount, percent, grace, acknowledged) => one(
    "select public.set_tenancy_late_fee_rule($1,$2,$3,$4,$5,$6,$7,$8) as r",
    [organizationId, tenancyId, kind, amount, percent, grace, acknowledged, key]).then((row) => row.r);
  const ledger = async () => (await as(admin), (await one("select public.get_operator_tenancy_ledger($1,$2,200) as r", [organizationId, tenancyId])).r);
  const postRent = async (key, amount, dueOffset) => {
    await as(admin);
    return (await one("select public.post_tenancy_charge($1,$2,'rent','Rent for testing',$3,($4::date+$5::int),$6) as r",
      [organizationId, tenancyId, amount, today, dueOffset, key])).r.chargeId;
  };
  const assess = async (atSql = "now()") => {
    await db.exec("reset role; set role service_role");
    const result = (await one(`select public.assess_due_late_fees(${atSql},500) as r`)).r;
    await superuser();
    return result;
  };
  const feeFor = async (chargeId) => (await superuser(), await one(
    `select f.id,f.amount_minor::int as amount,f.charge_type,f.description,f.status,f.due_date::text as due,
       (select a.account_code from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id
         where e.journal_transaction_id=f.journal_transaction_id and e.credit_minor>0) as income_code,
       (select au.actor_type from audit.audit_events au where au.resource_id=f.id and au.action_code='charge.posted') as actor
     from public.charges f where f.late_fee_for_charge_id=$1`, [chargeId]));

  let today;
  await superuser();
  await db.exec("begin");
  try {
    await db.query("update public.tenancies set status='active' where id=$1", [tenancyId]);
    await db.query("update public.receivable_accounts set status='active' where id=(select receivable_account_id from public.tenancies where id=$1)", [tenancyId]);
    await db.query("update public.organizations set status='active' where id=$1", [organizationId]);
    today = (await one(
      "select (now() at time zone p.time_zone)::date::text as d from public.tenancies t join public.properties p on p.id=t.property_id where t.id=$1",
      [tenancyId])).d;

    // The move-in gap: days between move-in and the first scheduled rent, in one month, not yet billed.
    await db.exec("savepoint move_in_gap");
    const firstOfMonth = (await one("select (date_trunc('month',$1::date)+interval '2 months')::date::text as d", [today])).d;
    await db.query("update public.charges set status='voided' where tenancy_id=$1 and charge_type='rent'", [tenancyId]);
    await db.query("update public.charge_schedules set starts_on=$2::date,ends_on=null where tenancy_id=$1 and charge_type='rent'", [tenancyId, firstOfMonth]);
    await db.query("update public.tenancies set possession_start=($2::date-10) where id=$1", [tenancyId, firstOfMonth]);
    const gap = (await ledger()).moveInGap;
    assert(gap && gap.through === (await one("select ($1::date-1)::text as d", [firstOfMonth])).d
      && gap.from === (await one("select ($1::date-10)::text as d", [firstOfMonth])).d && Number(gap.monthlyRentMinor) > 0,
      "The tenancy page did not offer to prorate the days before the first scheduled rent.");
    await superuser();
    await db.query("update public.charges set status='open' where id=(select id from public.charges where tenancy_id=$1 and charge_type='rent' order by created_at limit 1)", [tenancyId]);
    await db.query("update public.charges set due_date=$2::date-5 where id=(select id from public.charges where tenancy_id=$1 and charge_type='rent' and status='open' order by created_at limit 1)", [tenancyId, firstOfMonth]);
    assert((await ledger()).moveInGap === null, "The move-in gap was offered again after rent for it was billed.");
    await superuser();
    await db.exec("rollback to savepoint move_in_gap; release savepoint move_in_gap");

    // Recurring charges: who may add them, and what they refuse.
    await as(coordinator);
    await refuse(() => addRecurring("recurring-coord-0001", "parking", "Parking space 12", 7500, today, null), "PROPERTY_SCOPE_DENIED");
    await as(resident);
    await refuse(() => addRecurring("recurring-resi-00001", "parking", "Parking space 12", 7500, today, null), "PROPERTY_SCOPE_DENIED");
    await as(admin);
    await refuse(() => addRecurring("recurring-rent-00001", "rent", "Second rent", 7500, today, null), "INVALID_RECURRING_CHARGE_TYPE");
    await refuse(() => addRecurring("recurring-late-00001", "late_fee", "Monthly late fee", 7500, today, null), "INVALID_RECURRING_CHARGE_TYPE");
    const yesterday = (await one("select ($1::date-1)::text as d", [today])).d;
    const inFiveDays = (await one("select ($1::date+5)::text as d", [today])).d;
    await refuse(() => addRecurring("recurring-past-00001", "parking", "Parking space 12", 7500, yesterday, null), "INVALID_FIRST_DUE_DATE");
    await refuse(() => addRecurring("recurring-ends-00001", "parking", "Parking space 12", 7500, inFiveDays, today), "INVALID_RECURRING_END_DATE");
    await refuse(() => addRecurring("recurring-desc-00001", "parking", "P1", 7500, today, null), "INVALID_CHARGE_DESCRIPTION");
    await refuse(() => addRecurring("recurring-zero-00001", "parking", "Parking space 12", 0, today, null), "INVALID_CHARGE_AMOUNT");

    const parking = await addRecurring("recurring-park-00001", "parking", "  Parking   space 12 ", 7500, today, null);
    assert(parking.status === "active" && parking.description === "Parking space 12" && parking.cadence === "monthly"
      && parking.firstDueDate === today, "The parking charge was not scheduled as asked.");
    const parkingReplay = await addRecurring("recurring-park-00001", "parking", "  Parking   space 12 ", 7500, today, null);
    assert(parkingReplay.scheduleId === parking.scheduleId, "Replaying the recurring charge created a second schedule.");
    await refuse(() => addRecurring("recurring-park-00001", "parking", "Parking space 12", 8000, today, null), "IDEMPOTENCY_CONFLICT");
    const petEnds = (await one("select ($1::date+40)::text as d", [today])).d;
    const pet = await addRecurring("recurring-pet-000001", "pet_fee", null, 2500, today, petEnds);
    assert(pet.description === "Pet fee" && pet.endsOn === petEnds, "A recurring charge without a description did not use its type.");
    const listed = (await ledger()).recurringCharges;
    assert(listed.length === 2 && listed.some((item) => item.scheduleId === parking.scheduleId && item.description === "Parking space 12")
      && listed.some((item) => item.scheduleId === pet.scheduleId && item.description === "Pet fee" && item.endsOn === petEnds),
      "The tenancy page does not list the recurring charges.");

    // The generator books them as other tenant income, with their own description, and tells the residents.
    await superuser();
    const generated = (await one("select public.generate_recurring_charges($1::date,$2::uuid[],$3) as r",
      [today, [parking.scheduleId, pet.scheduleId], `recurring-test-${Date.now()}`])).r;
    assert(generated.generatedCount === 2, "The generator did not bill both recurring charges.");
    const billed = (await db.query(
      `select c.charge_type,c.description,c.amount_minor::int as amount,t.transaction_type,
         (select a.account_code from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id
           where e.journal_transaction_id=c.journal_transaction_id and e.credit_minor>0) as income_code,
         (select a.account_code from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id
           where e.journal_transaction_id=c.journal_transaction_id and e.debit_minor>0) as receivable_code
       from public.charges c join public.journal_transactions t on t.id=c.journal_transaction_id
       where c.charge_schedule_id = any($1::uuid[]) order by c.charge_type`, [[parking.scheduleId, pet.scheduleId]])).rows;
    assert(billed.length === 2 && billed[0].charge_type === "parking" && billed[0].description === `Parking space 12 due ${today}`
      && billed[0].amount === 7500 && billed[1].charge_type === "pet_fee" && billed[1].description === `Pet fee due ${today}`
      && billed.every((row) => row.income_code === "4200" && row.receivable_code === "1100" && row.transaction_type === "tenant_charge"),
      "A recurring charge other than rent was booked as rent.");
    const advanced = await one("select next_run_on::text as next,status from public.charge_schedules where id=$1", [parking.scheduleId]);
    assert(advanced.status === "active" && advanced.next > today, "The parking schedule did not move to its next month.");
    const mailed = await one(
      "select count(*)::int as n from private.notification_jobs where template_code='payment_charge_added' and payload->>'chargeType'='parking' and payload->>'description'=$1",
      [`Parking space 12 due ${today}`]);
    assert(mailed.n >= 1, "Residents were not told about the recurring parking charge.");

    // "Next due" adds up every schedule due on the earliest date, and skips a schedule already past its end.
    await db.exec("savepoint next_due");
    const nextDue = (await one("select ($1::date+20)::text as d", [today])).d;
    const rentId = (await one("select id from public.charge_schedules where tenancy_id=$1 and charge_type='rent' order by created_at,id limit 1", [tenancyId])).id;
    await db.query("update public.charges set status='paid' where tenancy_id=$1 and status in ('open','partially_paid')", [tenancyId]);
    await db.query("update public.charge_schedules set status='ended',next_run_on=null where tenancy_id=$1 and charge_type='rent' and id<>$2", [tenancyId, rentId]);
    await db.query("update public.charge_schedules set status='active',next_run_on=$2::date,ends_on=null,amount_minor=185000 where id=$1", [rentId, nextDue]);
    await db.query("update public.charge_schedules set next_run_on=$2::date where id=$1", [parking.scheduleId, nextDue]);
    await db.query("update public.charge_schedules set status='ended',next_run_on=null where id=$1", [pet.scheduleId]);
    await db.query(
      `insert into public.charge_schedules(organization_id,accounting_book_id,tenancy_id,receivable_account_id,charge_type,amount_minor,
         currency_code,cadence,due_day,starts_on,ends_on,next_run_on,status)
       select organization_id,accounting_book_id,tenancy_id,receivable_account_id,'rent',99900,currency_code,'monthly',1,
         $2::date-40,$2::date-1,$2::date,'active' from public.charge_schedules where id=$1`, [rentId, nextDue]);
    await as(resident);
    const residentItem = (await one("select public.get_resident_balance_summary() as r")).r.items.find((item) => item.tenancyId === tenancyId);
    assert(residentItem && residentItem.nextDueDate === nextDue && Number(residentItem.nextDueAmountMinor) === 185000 + 7500,
      `The resident's next due amount did not add the parking charge to the rent (got ${residentItem?.nextDueAmountMinor}).`);
    await as(admin);
    const operatorItem = (await one("select public.get_operator_receivables_summary() as r")).r.items.find((item) => item.tenancyId === tenancyId);
    assert(operatorItem && Number(operatorItem.nextDueAmountMinor) === 185000 + 7500, "Staff see a different next due amount.");
    await superuser();
    await db.exec("rollback to savepoint next_due; release savepoint next_due");

    // Ending a recurring charge.
    await as(coordinator);
    await refuse(() => endRecurring("recurring-end-coord1", parking.scheduleId), "PROPERTY_SCOPE_DENIED");
    await as(admin);
    const ended = await endRecurring("recurring-end-000001", parking.scheduleId);
    assert(ended.status === "ended", "The parking charge did not end.");
    assert((await endRecurring("recurring-end-000001", parking.scheduleId)).status === "ended", "Ending did not replay.");
    await refuse(() => endRecurring("recurring-end-000002", parking.scheduleId), "RECURRING_CHARGE_NOT_ACTIVE");
    const rentScheduleId = (await one("select id from public.charge_schedules where tenancy_id=$1 and charge_type='rent' order by created_at limit 1", [tenancyId])).id;
    await refuse(() => endRecurring("recurring-end-rent01", rentScheduleId), "RENT_SCHEDULE_NOT_ENDABLE");
    assert(!(await ledger()).recurringCharges.some((item) => item.scheduleId === parking.scheduleId), "An ended charge is still listed.");

    // Late fee rules: refusals.
    await as(admin);
    await refuse(() => setRule("late-noack-00000001", "flat", 5000, null, 5, false), "LATE_FEE_ACKNOWLEDGEMENT_REQUIRED");
    await refuse(() => setRule("late-small-00000001", "flat", 50, null, 5, true), "INVALID_LATE_FEE_AMOUNT");
    await refuse(() => setRule("late-pct-0000000001", "percent", null, 2500, 5, true), "INVALID_LATE_FEE_PERCENT");
    await refuse(() => setRule("late-grace-00000001", "flat", 5000, null, 31, true), "INVALID_LATE_FEE_GRACE_DAYS");
    await refuse(() => setRule("late-mixed-00000001", "flat", 5000, 500, 5, true), "INVALID_LATE_FEE_AMOUNT");
    await refuse(() => setRule("late-off-bad-000001", null, 5000, null, null, false), "INVALID_LATE_FEE_RULE");
    await as(coordinator);
    await refuse(() => setRule("late-coord-00000001", "flat", 5000, null, 5, true), "PROPERTY_SCOPE_DENIED");
    await as(resident);
    await refuse(() => setRule("late-resi-000000001", "flat", 5000, null, 5, true), "PROPERTY_SCOPE_DENIED");

    // A rule never reaches rent that was due before it was written.
    const lateBeforeRule = await postRent("late-rent-before-01", 100000, -10);
    await as(admin);
    const rule = await setRule("late-flat-000000001", "flat", 5000, null, 5, true);
    assert(rule.changed === true && rule.effectiveOn === today && rule.kind === "flat" && rule.graceDays === 5, "The late fee rule was not saved.");
    assert((await setRule("late-flat-000000001", "flat", 5000, null, 5, true)).changed === true, "The rule did not replay.");
    assert((await setRule("late-flat-000000002", "flat", 5000, null, 5, true)).changed === false, "Saving the same rule changed it.");
    const lateRule = (await ledger()).lateFee;
    assert(lateRule && lateRule.kind === "flat" && Number(lateRule.amountMinor) === 5000 && lateRule.effectiveOn === today,
      "The tenancy page does not show the late fee rule.");
    await assess();
    assert(!(await feeFor(lateBeforeRule)), "A late fee was charged for rent due before the rule existed.");

    // Rules written a month ago: rent ten days late gets one fee; rent three days late waits for its grace period.
    await superuser();
    await db.query("update public.tenancies set late_fee_effective_on=$2::date-30 where id=$1", [tenancyId, today]);
    const tenDaysLate = await postRent("late-rent-ten-00001", 100000, -10);
    const threeDaysLate = await postRent("late-rent-three-001", 100000, -3);
    const voidedLate = await postRent("late-rent-void-0001", 100000, -12);
    await as(admin);
    await one("select public.void_tenancy_charge($1,$2,'Posted in error',null,'late-void-charge-01') as r", [organizationId, voidedLate]);
    const firstRun = await assess();
    const fee = await feeFor(tenDaysLate);
    assert(fee && fee.amount === 5000 && fee.charge_type === "late_fee" && fee.status === "open" && fee.due === today
      && fee.income_code === "4200" && fee.actor === "system" && fee.description.startsWith("Late fee: rent due ")
      && firstRun.feeChargeIds.includes(fee.id), "Rent ten days late did not get one flat late fee booked as other tenant income.");
    assert(!(await feeFor(threeDaysLate)), "A late fee was charged inside the grace period.");
    assert(!(await feeFor(voidedLate)), "A voided rent charge got a late fee.");
    const secondRun = await assess();
    const feeCount = await one("select count(*)::int as n from public.charges where late_fee_for_charge_id=$1", [tenDaysLate]);
    assert(feeCount.n === 1 && !secondRun.feeChargeIds.includes(fee.id), "Running the late fee job twice charged the fee twice.");
    await superuser();
    await refuse(() => db.query(
      `insert into public.charges(organization_id,accounting_book_id,receivable_account_id,tenancy_id,charge_type,description,due_date,
         amount_minor,currency_code,status,journal_transaction_id,late_fee_for_charge_id)
       select organization_id,accounting_book_id,receivable_account_id,tenancy_id,'late_fee','Second fee',due_date,
         amount_minor,currency_code,'open',journal_transaction_id,late_fee_for_charge_id from public.charges where id=$1`, [fee.id]),
    "charges_one_late_fee_per_charge");
    // Three days on, the grace period has passed.
    await assess("now()+interval '3 days'");
    assert(await feeFor(threeDaysLate), "Rent past its grace period did not get a late fee.");
    const residentMail = await one(
      "select count(*)::int as n from private.notification_jobs where template_code='payment_charge_added' and payload->>'chargeType'='late_fee'");
    assert(residentMail.n >= 1, "Residents were not told about the late fee.");

    // A percentage of the late rent, rounded to the cent.
    await as(admin);
    const percent = await setRule("late-pct-000000002", "percent", null, 500, 0, true);
    assert(percent.kind === "percent" && percent.effectiveOn === today, "The percentage rule was not saved.");
    await superuser();
    await db.query("update public.tenancies set late_fee_effective_on=$2::date-30 where id=$1", [tenancyId, today]);
    const pctLate = await postRent("late-rent-pct-00001", 123457, -1);
    await assess();
    const pctFee = await feeFor(pctLate);
    assert(pctFee && pctFee.amount === 6173, `A 5% late fee on $1,234.57 should be $61.73 (got ${pctFee?.amount}).`);

    // A payment waiting to be applied holds the fee back.
    await superuser();
    assert(await one("select id from public.payments where tenancy_id=$1 limit 1", [tenancyId]), "The late fee fixture needs a payment on the tenancy.");
    await db.exec("savepoint late_fee_waiting_cash");
    await db.exec(`create or replace function private.payment_unapplied_minor(p_organization_id uuid,p_payment_id uuid)
      returns bigint language sql stable set search_path='' as $$ select 2500::bigint $$`);
    const waitingCash = await postRent("late-rent-cash-0001", 100000, -9);
    await assess();
    assert(!(await feeFor(waitingCash)), "A late fee was charged while the household's payment was waiting to be applied.");
    await db.exec("rollback to savepoint late_fee_waiting_cash; release savepoint late_fee_waiting_cash");

    // One charge that cannot be booked is reported and rolled back; the others still get their fee.
    await db.exec("savepoint late_fee_failure");
    const breaks = await postRent("late-rent-break-001", 100000, -9);
    const books = await postRent("late-rent-books-001", 100000, -9);
    await superuser();
    await db.exec(`create or replace function private.reserved_rent_minor(p_organization_id uuid,p_charge_id uuid)
      returns bigint language plpgsql stable set search_path='' as $$
      begin if p_charge_id='${breaks}'::uuid then raise exception 'simulated booking fault'; end if; return 0; end $$`);
    const partial = await assess();
    assert(partial.failedChargeIds.includes(breaks) && !(await feeFor(breaks)) && (await feeFor(books))
      && partial.feeChargeIds.length === 1, "One failing charge stopped other late fees or left a partial fee behind.");
    await db.exec("rollback to savepoint late_fee_failure; release savepoint late_fee_failure");

    // Turning the rule off stops new fees.
    await as(admin);
    const off = await setRule("late-off-000000001", null, null, null, null, false);
    assert(off.kind === null && off.effectiveOn === null && off.changed === true, "The late fee rule did not turn off.");
    const lateAfterOff = await postRent("late-rent-off-00001", 100000, -15);
    await assess();
    assert(!(await feeFor(lateAfterOff)), "A late fee was charged after the rule was turned off.");

    // Only the service role runs the job.
    await as(admin);
    await refuse(() => one("select public.assess_due_late_fees(now(),10) as r"), "permission denied");
    return { recurringScheduled: 2, recurringBilledAsOtherIncome: true, nextDueSummed: true, lateFeesPosted: 3, graceRespected: true, waitingCashHoldsFee: true, failureIsolated: true };
  } finally {
    await db.exec("rollback");
    await db.exec("reset role");
  }
}
