import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

export async function validateUnappliedRentCash(db, { assert, expectDatabaseError }) {
  await db.exec("reset role");
  for (const migration of [
    "20261204020210_post_confirmed_provider_cash",
    "20261204020220_correct_provider_cash_without_false_receivables",
    "20261204020230_apply_and_reverse_unapplied_rent_cash",
    "20261204020240_project_unapplied_rent_cash",
  ]) {
    await db.exec(await readFile(new URL(`../supabase/migrations/${migration}.sql`, import.meta.url), "utf8"));
  }
  const result = async (sql, params = []) => (await db.query(sql, params)).rows[0].result;
  const fixture = (await db.query(`
    select e.provider_event_id as "eventId",e.provider_account_id as "accountId",e.payload_sha256 as "hash",
      e.provider_created_at::text as "providerAt",e.allocation_conflict_charge_id as "chargeRef",
      p.id as "paymentId",p.organization_id as "organizationId",p.tenancy_id as "tenancyId",
      p.amount_minor::int as "originalMinor",a.id as "attemptId",a.provider_checkout_session_id as "sessionId",
      a.provider_payment_intent_id as "intentId",co.updated_by as "ownerId",a.method_code as "methodCode"
    from private.provider_webhook_events e
    join public.payments p on p.organization_id=e.organization_id and p.id=e.allocation_conflict_payment_id
    join public.payment_attempts a on a.organization_id=p.organization_id and a.payment_id=p.id
    join private.tenancy_closeouts co on co.organization_id=p.organization_id and co.tenancy_id=p.tenancy_id
    where e.provider_event_id='evt_FinanceContinuitySuccessConflict'
  `)).rows[0];
  assert(fixture, "An unresolved Stripe conflict before the migration must provide a replayable fixture.");
  const { accountId, organizationId, ownerId, paymentId, tenancyId, originalMinor } = fixture;
  const eventData = { organizationId, paymentId, paymentAttemptId: fixture.attemptId,
    checkoutSessionId: fixture.sessionId, paymentIntentId: fixture.intentId,
    amountMinor: originalMinor, currencyCode: "USD", providerStatus: "succeeded", chargeId: fixture.chargeRef };
  const role = (userId) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${userId}'`);
  const service = () => db.exec("reset role; set role service_role");
  const snapshot = async () => {
    await db.exec("reset role");
    return (await db.query(`
      select p.version,p.status,p.receipt_document_id as "receiptId",
        private.payment_unapplied_minor(p.organization_id,p.id)::int as "unappliedMinor",
        coalesce((select sum(a.amount_minor)::int from public.payment_allocations a
          where a.payment_id=p.id and a.reversed_at is null),0) as "allocatedMinor"
      from public.payments p where p.id=$1
    `, [paymentId])).rows[0];
  };
  const ledger = async (journalId) => {
    await db.exec("reset role");
    return Object.fromEntries((await db.query(`
      select a.account_code, sum(e.debit_minor-e.credit_minor)::integer as amount
      from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id
      where e.journal_transaction_id=$1 group by a.account_code
    `, [journalId])).rows.map((entry) => [entry.account_code, entry.amount]));
  };
  const replayStripe = () => result(`
    select public.process_stripe_webhook($1,$2,$3,'payment_intent.succeeded',$4,false,$5::jsonb) as result
  `, [fixture.eventId, accountId, fixture.hash, fixture.providerAt, JSON.stringify(eventData)]);
  await service();
  const posted = await replayStripe();
  const duplicate = await replayStripe();
  assert(posted.paymentStatus === "succeeded" && posted.unappliedMinor === originalMinor
    && posted.appliedMinor === 0 && duplicate.outcome === "duplicate", "A conflicting confirmed payment was not booked once as unapplied cash.");
  const initialLedger = await ledger(posted.journalTransactionId);
  assert(initialLedger["1030"] === originalMinor && initialLedger["2010"] === -originalMinor
    && initialLedger["1100"] === undefined, "Unapplied provider cash affected accounts receivable before allocation.");

  const prepared = (await db.query(`
    select a.id,p.id as "paymentId",p.created_by as "residentId",p.amount_minor::int as "amountMinor",
      a.provider_connection_id as "connectionId",a.allocation_preference as "allocations",a.idempotency_key as key
    from public.payment_attempts a join public.payments p on p.id=a.payment_id
    where p.tenancy_id=$1 and a.idempotency_key='historical-separate-checkout'
  `, [tenancyId])).rows[0];
  const checkoutId = "cs_test_UnappliedSeparate";
  await service();
  await result(`
    select public.complete_resident_payment_session(
      $1,$2,$3,$4,$5,$6,'USD',$7::jsonb,'bank','https://crecyliving.com/payments/new?payment=returned',
      $8,$9,$10,null,'open','https://checkout.stripe.com/c/pay/cs_test_UnappliedSeparate',
      now()+interval '30 minutes',$11) as result
  `, [prepared.residentId, organizationId, prepared.paymentId, prepared.id, tenancyId, prepared.amountMinor,
    JSON.stringify(prepared.allocations), prepared.connectionId, accountId, checkoutId, prepared.key]);
  await result(`
    select public.process_stripe_webhook('evt_UnappliedSeparateExpired',$1,$2,'checkout.session.expired',clock_timestamp(),false,$3::jsonb) as result
  `, [accountId, "c".repeat(64), JSON.stringify({ organizationId, paymentId: prepared.paymentId,
    paymentAttemptId: prepared.id, checkoutSessionId: checkoutId })]);

  const initial = await snapshot();
  await role(prepared.residentId);
  const receipt = await result("select public.get_payment_receipt($1) as result", [initial.receiptId]);
  assert(receipt.amountMinor === originalMinor && receipt.unappliedMinor === originalMinor && receipt.allocations.length === 0,
    "The resident receipt must identify cash received but still unapplied.");
  const chargeId = prepared.allocations[0].chargeId;
  const transition = (action, version, allocations, journalId, key) => result(`
    select public.transition_unapplied_rent_cash($1,$2,$3,$4,$5::jsonb,$6,'Record approved payment allocation',$7) as result
  `, [organizationId, paymentId, version, action, allocations === null ? null : JSON.stringify(allocations), journalId, key]);
  const allocations = (amountMinor) => [{ chargeId, amountMinor }];
  await expectDatabaseError(() => transition("apply", initial.version, allocations(1000), null, randomUUID()), "ORGANIZATION_SCOPE_DENIED");
  await role(ownerId);
  await expectDatabaseError(() => transition("apply", initial.version, allocations(prepared.amountMinor + 1), null, randomUUID()), "ALLOCATION_EXCEEDS_AVAILABLE");
  const applyKey = randomUUID();
  const applied = await transition("apply", initial.version, allocations(5000), null, applyKey);
  const replayApply = await transition("apply", initial.version, allocations(5000), null, applyKey);
  assert(applied.journalTransactionId === replayApply.journalTransactionId && applied.unappliedMinor === originalMinor - 5000,
    "An approved allocation was not idempotently moved to accounts receivable.");
  const appliedLedger = await ledger(applied.journalTransactionId);
  assert(appliedLedger["2010"] === 5000 && appliedLedger["1100"] === -5000, "Cash application did not balance.");
  await role(ownerId);
  const undone = await transition("reverse", applied.version, null, applied.journalTransactionId, randomUUID());
  assert(undone.unappliedMinor === originalMinor && (await snapshot()).allocatedMinor === 0,
    "Reversing an application did not restore unapplied cash and reopen its receivable.");
  await role(ownerId);
  const appliedAgain = await transition("apply", undone.version, allocations(1000), null, randomUUID());
  const refund = await result(`
    select public.request_provider_refund($1,3000,'Synthetic partial refund','succeeded',$2,'unapplied-cash-refund') as result
  `, [paymentId, appliedAgain.version]);
  await expectDatabaseError(() => transition("reverse", appliedAgain.version, null, appliedAgain.journalTransactionId, randomUUID()), "PAYMENT_CASH_NOT_EDITABLE");
  const providerRefundTime = await result("select date_trunc('second',requested_at)::text as result from public.payment_refunds where id=$1", [refund.refundId]);
  await service();
  const completed = await result(`
    select public.complete_provider_refund($1,'re_W2UnappliedRefund','succeeded',null,null,$2) as result
  `, [refund.refundId, providerRefundTime]);
  const refundLedger = await ledger(completed.correctiveJournalTransactionId);
  assert(completed.unappliedRefundMinor === 3000 && refundLedger["2010"] === 3000
    && refundLedger["1030"] === -3000 && refundLedger["1100"] === undefined
    && (await snapshot()).allocatedMinor === 1000, "Refunding unapplied cash must not recreate rent receivable.");
  await service();
  const dispute = (id, kind, providerStatus, amountMinor, reasonCode = "fraudulent", eventType = "charge.dispute.closed") =>
    result(`select public.process_stripe_dispute_webhook($1,$2,$3,$4,clock_timestamp(),false,$5::jsonb) as result`,
      [id, accountId, "d".repeat(64), eventType, JSON.stringify({ providerDisputeId: kind,
        paymentIntentId: fixture.intentId, chargeId: fixture.chargeRef, amountMinor, currencyCode: "USD", providerStatus, reasonCode })]);
  const withdrawn = await dispute("evt_UnappliedDisputed","du_UnappliedWin","needs_response",2000,"fraudulent","charge.dispute.created");
  const disputedLedger = await ledger(withdrawn.reversalJournalTransactionId);
  assert(withdrawn.paymentStatus === "disputed" && disputedLedger["2010"] === 2000
    && disputedLedger["1100"] === undefined, "A disputed amount within unapplied cash affected an unrelated receivable.");
  await service();
  const won = await dispute("evt_UnappliedWon","du_UnappliedWin","won",2000);
  const recoveryLedger = await ledger(won.recoveryJournalTransactionId);
  assert(won.paymentStatus === "partially_refunded" && recoveryLedger["2010"] === -2000
    && recoveryLedger["1030"] === 2000 && recoveryLedger["1100"] === undefined,
  "A dispute win did not restore unapplied funds without allocating them.");
  await service();
  const actualReturn = await dispute("evt_UnappliedReturned","du_UnappliedReturned","lost",originalMinor - 3000,"insufficient_funds");
  const returnLedger = await ledger(actualReturn.reversalJournalTransactionId);
  const final = await snapshot();
  assert(actualReturn.paymentStatus === "returned" && final.unappliedMinor === 0 && final.allocatedMinor === 0
    && returnLedger["2010"] === originalMinor - 4000 && returnLedger["1100"] === 1000
    && returnLedger["1030"] === -(originalMinor - 3000), "A provider return must reverse unapplied and allocated amounts separately.");
  return { replayedConfirmedCash: true, receiptShowsUnapplied: true, scopedApplyAndReversal: true,
    refundConsumesCashBeforeReceivable: true, disputeRestoredUnappliedCash: true, mixedBankReturn: true };
}
