/**
 * Per-tenancy payment rules: online payments off, partial payments off.
 *
 * The rules are enforced by a trigger on public.payments, the one table every new payment enters, so
 * the checks insert payments exactly as the commands do and prove the refusal comes from the table.
 * Runs inside one rolled-back transaction.
 */
export async function validateTenancyPaymentRules(db, {
  assert, expectDatabaseError, organizationId, tenancyId, admin, resident, coordinator,
}) {
  const as = (user) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${user}'; set request.jwt.claim.aal='aal2'`);
  const superuser = () => db.exec("reset role");
  const refuse = async (thunk, message) => {
    await db.exec("savepoint rules_refusal");
    try {
      await expectDatabaseError(thunk, message);
    } finally {
      await db.exec("rollback to savepoint rules_refusal; release savepoint rules_refusal");
    }
  };
  const one = async (sql, params) => (await db.query(sql, params)).rows[0];
  const rules = async (user) => (await as(user), (await one("select public.get_tenancy_payment_rules($1) as r", [tenancyId])).r);
  const setRules = (key, online, partial, reason) => one("select public.set_tenancy_payment_rules($1,$2,$3,$4,$5,$6) as r",
    [organizationId, tenancyId, online, partial, reason, key]).then((row) => row.r);
  let reference = 0;
  // A payment row shaped exactly like the ones the checkout and manual-payment commands insert.
  const insertPayment = async (source, status, amountMinor) => {
    await superuser();
    reference += 1;
    return db.query(
      `insert into public.payments(organization_id,operating_entity_id,accounting_book_id,receivable_account_id,tenancy_id,
         public_reference,payment_source,amount_minor,currency_code,status)
       select t.organization_id,b.operating_entity_id,b.id,r.id,t.id,$2,$3,$4,r.currency_code,$5::public.payment_status
         from public.tenancies t join public.receivable_accounts r on r.id=t.receivable_account_id
         join public.accounting_books b on b.id=r.accounting_book_id where t.id=$1`,
      [tenancyId, `PAY-RULES${String(reference).padStart(7, "0")}`, source, amountMinor, status]);
  };

  await superuser();
  await db.exec("begin");
  try {
    await db.query("update public.tenancies set status='active' where id=$1", [tenancyId]);
    await db.query("update public.receivable_accounts set status='active' where id=(select receivable_account_id from public.tenancies where id=$1)", [tenancyId]);
    await db.query("update public.organizations set status='active' where id=$1", [organizationId]);
    const today = (await one(
      "select (now() at time zone p.time_zone)::date::text as d from public.tenancies t join public.properties p on p.id=t.property_id where t.id=$1",
      [tenancyId])).d;

    // Something is due today, and the household can see what that is.
    await as(admin);
    await one("select public.post_tenancy_charge($1,$2,'utility','Water, November',4200,$3::date,'rules-due-charge-01') as r", [organizationId, tenancyId, today]);
    const beforeLater = Number((await rules(resident)).dueNowMinor);
    await as(admin);
    await one("select public.post_tenancy_charge($1,$2,'utility','Water, next month',3900,($3::date+40),'rules-later-charge1') as r", [organizationId, tenancyId, today]);
    const open = await rules(resident);
    assert(open && open.onlinePaymentsAllowed === true && open.partialPaymentsAllowed === true && open.canManage === false
      && Number(open.dueNowMinor) >= 4200 && open.updatedAt === null, "The resident cannot see the default payment rules.");
    const dueNow = Number(open.dueNowMinor);
    assert(dueNow === beforeLater, "A charge due next month was counted as due now.");

    // Defaults take every payment.
    await db.exec("savepoint rules_default");
    await insertPayment("provider", "created", 100);
    await insertPayment("cash", "succeeded", 100);
    await db.exec("rollback to savepoint rules_default; release savepoint rules_default");

    await as(admin);
    await refuse(() => setRules("rules-no-reason-0001", false, false, " "), "INVALID_PAYMENT_RULES_REASON");
    await as(coordinator);
    await refuse(() => setRules("rules-coordinator-01", false, false, "Not mine to change"), "PROPERTY_SCOPE_DENIED");
    await as(resident);
    await refuse(() => setRules("rules-resident-00001", true, true, "Let me pay"), "PROPERTY_SCOPE_DENIED");

    await as(admin);
    const locked = await setRules("rules-lock-00000001", false, false, "Pay-or-quit notice served; full amount only");
    assert(locked.changed === true && locked.onlinePaymentsAllowed === false && locked.partialPaymentsAllowed === false,
      "The payment rules were not saved.");
    const replay = await setRules("rules-lock-00000001", false, false, "Pay-or-quit notice served; full amount only");
    assert(replay.changed === true, "Replaying the rules change did not return the stored response.");
    await refuse(() => setRules("rules-lock-00000001", true, false, "Pay-or-quit notice served; full amount only"), "IDEMPOTENCY_CONFLICT");
    const same = await setRules("rules-lock-00000002", false, false, "Confirming");
    assert(same.changed === false, "Saving the same rules was recorded as a change.");
    await superuser();
    const trace = await one(
      `select (select count(*)::int from audit.audit_events where resource_id=$1 and action_code='tenancy.payment_rules_changed'
                and reason='Pay-or-quit notice served; full amount only') as audits,
              (select count(*)::int from private.outbox_events where aggregate_id=$1 and event_type='tenancy.payment_rules_changed') as events`,
      [tenancyId]);
    assert(trace.audits === 1 && trace.events === 1, "The rules change left the wrong audit or event trail.");
    const staffView = await rules(admin);
    assert(staffView.canManage === true && staffView.updatedAt && staffView.onlinePaymentsAllowed === false, "Staff cannot see the saved rules.");

    // Online checkout is refused outright; manual payments below what is due today are refused.
    await refuse(() => insertPayment("provider", "created", dueNow), "ONLINE_PAYMENTS_DISABLED");
    await refuse(() => insertPayment("cash", "succeeded", dueNow - 1), "PARTIAL_PAYMENT_NOT_ACCEPTED");
    await db.exec("savepoint rules_full");
    await insertPayment("check", "succeeded", dueNow);
    await db.exec("rollback to savepoint rules_full; release savepoint rules_full");
    // Stripe confirming money that already moved updates an existing payment; that is never refused.
    await superuser();
    const confirmed = await one("select count(*)::int as n from public.payments where tenancy_id=$1 and payment_source='provider' and status<>'created'", [tenancyId]);
    if (confirmed.n > 0) {
      await db.query(
        "update public.payments set updated_at=now() where id=(select id from public.payments where tenancy_id=$1 and payment_source='provider' and status<>'created' limit 1)",
        [tenancyId]);
    }

    // Lifting the partial rule lets a part payment through again; online stays off.
    await as(admin);
    await setRules("rules-partial-ok-001", false, true, "Payment plan agreed");
    await db.exec("savepoint rules_partial");
    await insertPayment("cash", "succeeded", 100);
    await db.exec("rollback to savepoint rules_partial; release savepoint rules_partial");
    await refuse(() => insertPayment("provider", "created", dueNow), "ONLINE_PAYMENTS_DISABLED");

    return { rulesChanged: 2, onlineRefused: true, partialRefused: true, dueNowMinor: dueNow };
  } finally {
    await db.exec("rollback");
    await db.exec("reset role");
  }
}
