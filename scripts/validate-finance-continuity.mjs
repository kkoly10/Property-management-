import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

export async function validateFinanceContinuity(db, { assert, expectDatabaseError }) {
  await db.exec("reset role");
  for (const migration of [
    "20261204010210_preserve_tenancy_receivables_and_reservations",
    "20261204010220_settle_terminal_stripe_rent_attempts",
    "20261204010230_record_late_stripe_payout_failures",
  ]) {
    await db.exec(await readFile(new URL(`../supabase/migrations/${migration}.sql`, import.meta.url), "utf8"));
  }

  const { rows: [fixture] } = await db.query(`
    select t.id as "tenancyId", t.organization_id as "organizationId", co.updated_by as "ownerId",
      hm.person_id as "personId", b.operating_entity_id as "entityId", c.id as "chargeId",
      c.amount_minor::integer as "chargeMinor", d.id as "evidenceDocumentId"
    from private.tenancy_closeouts co
    join public.tenancies t on t.organization_id=co.organization_id and t.id=co.tenancy_id
    join public.organizations o on o.id=t.organization_id
    join public.household_members hm on hm.organization_id=t.organization_id and hm.household_id=t.household_id
    join public.receivable_accounts r on r.organization_id=t.organization_id and r.id=t.receivable_account_id
    join public.accounting_books b on b.organization_id=r.organization_id and b.id=r.accounting_book_id
    join public.charges c on c.organization_id=t.organization_id and c.tenancy_id=t.id
    join public.documents d on d.organization_id=t.organization_id and d.tenancy_id=t.id
      and d.document_type='signed_lease' and d.title='prior'
    where co.state='returned' and t.status='closed' and o.slug='closeout-fixture'
      and hm.is_financially_responsible and c.status='open'
  `);
  assert(fixture, "The closeout fixture must retain its posted open receivable.");
  const { tenancyId, organizationId, ownerId, personId, entityId, chargeId, chargeMinor, evidenceDocumentId } = fixture;
  assert(evidenceDocumentId, "The closeout fixture must retain a clean evidence document.");
  const [resident, outsider, providerConnectionId] = Array.from({ length: 3 }, randomUUID);
  const providerAccountId = "acct_FinanceContinuity";
  const paymentReturnUrl = "https://crecyliving.com/payments/new?payment=returned";
  await db.query("insert into auth.users(id,email) values($1,'continuity-resident@example.com'),($2,'continuity-other@example.com')", [resident, outsider]);
  await db.query(`
    insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status)
    values($1,$2,'resident_person',$3,'active')
  `, [resident, organizationId, personId]);
  await db.query(`
    insert into public.provider_connections(id,organization_id,operating_entity_id,provider_code,provider_account_id,
      account_configuration,dashboard_access,fees_payer,losses_collector,status,capabilities,charges_enabled,payouts_enabled)
    values($1,$2,$3,'stripe',$4,'standard','full','connected_account','stripe','enabled',
      '{"us_bank_account_ach_payments":"active","card_payments":"active"}',true,true)
  `, [providerConnectionId, organizationId, entityId, providerAccountId]);
  const residentRole = (userId = resident) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${userId}'`);
  const serviceRole = () => db.exec("reset role; set role service_role");
  const result = async (sql, args = []) => (await db.query(sql, args)).rows[0].result;
  const balance = () => result("select public.get_resident_balance_summary() as result");
  const onlineOptions = () => result("select public.get_resident_payment_session_options() as result");
  const allocations = (amount) => JSON.stringify([{ chargeId, amountMinor: amount }]);
  const prepare = (amount, key) => result(`
    select public.prepare_resident_payment_session($1,$2,'USD',$3::jsonb,'bank',$4,$5) as result
  `, [tenancyId, amount, allocations(amount), paymentReturnUrl, key]);
  const manual = (amount, key, receivedAt) => result(`
    select public.record_manual_payment($1,$2,'check',$3,'USD',$4,'External payment after handback',$5,$6::jsonb,$7,$8) as result
  `, [organizationId, tenancyId, amount, receivedAt, evidenceDocumentId, allocations(amount), `TEST-${key}`, key]);

  await residentRole(outsider);
  assert(!(await balance()).items.some((item) => item.tenancyId === tenancyId), "An unrelated user received the former resident balance.");
  await expectDatabaseError(() => prepare(10000, "historic-payment-outsider"), "TENANCY_SCOPE_DENIED");
  await residentRole(ownerId);
  const staffBalances = await result("select public.get_operator_receivables_summary($1) as result", [organizationId]);
  const staffOptions = await result("select public.get_manual_payment_options($1) as result", [organizationId]);
  assert(staffBalances.items.some((item) => item.tenancyId === tenancyId && item.tenancyStatus === "closed" && item.balanceMinor === 142500)
    && staffOptions.tenancies.some((item) => item.tenancyId === tenancyId), "Staff lost the returned tenancy receivable.");
  await residentRole();
  const ownBalance = (await balance()).items.find((item) => item.tenancyId === tenancyId);
  const ownOptions = (await onlineOptions()).tenancies.find((item) => item.tenancyId === tenancyId);
  assert(ownBalance?.tenancyStatus === "closed" && ownBalance.balanceMinor === 142500
    && ownOptions.charges[0].remainingMinor === chargeMinor, "The former resident lost the payable balance.");

  const bankMinor = 25000;
  const bankKey = "historical-first-bank-checkout";
  const first = await prepare(bankMinor, bankKey);
  const sessionId = "cs_test_FinanceContinuity";
  const intentId = "pi_FinanceContinuity";
  await serviceRole();
  await result(`
    select public.complete_resident_payment_session(
      $1,$2,$3,$4,$5,$6,'USD',$7::jsonb,'bank',$8,$9,$10,$11,$12,'open',
      'https://checkout.stripe.com/c/pay/cs_test_FinanceContinuity',now()+interval '30 minutes',$13
    ) as result
  `, [resident, organizationId, first.paymentId, first.paymentAttemptId, tenancyId, bankMinor, allocations(bankMinor),
    paymentReturnUrl, providerConnectionId, providerAccountId, sessionId, intentId, bankKey]);

  const eventData = { organizationId, paymentId: first.paymentId, paymentAttemptId: first.paymentAttemptId,
    checkoutSessionId: sessionId, paymentIntentId: intentId, amountMinor: bankMinor, currencyCode: "USD" };
  const timestamp = (await db.query("select now()::text as value")).rows[0].value;
  const process = (id, type, fields) => result(`
    select public.process_stripe_webhook($1,$2,$3,$4,$5,false,$6::jsonb) as result
  `, [id, providerAccountId, "f".repeat(64), type, timestamp, JSON.stringify({ ...eventData, ...fields })]);
  const checkout = await process("evt_FinanceContinuityOpen", "checkout.session.completed", { providerStatus: "complete", checkoutPaymentStatus: "unpaid" });
  assert(checkout.paymentStatus === "pending", "Completed unpaid bank Checkout created a success.");
  const retryable = await process("evt_FinanceContinuityDecline", "payment_intent.payment_failed",
    { providerStatus: "requires_payment_method", failureCode: "insufficient_funds" });
  assert(retryable.paymentStatus === "pending" && retryable.attemptStatus === "processing", "A delayed bank decline released its reservation without a terminal result.");
  await residentRole(ownerId);
  await expectDatabaseError(() => manual(chargeMinor, "historical-conflict", timestamp), "PAYMENT_RESERVATION_CONFLICT");
  await expectDatabaseError(() => result(
    "select public.write_off_receivable($1,$2,array[$3::uuid],'Synthetic pending debit protection','historical-write-off')",
    [organizationId, tenancyId, chargeId],
  ), "PAYMENT_RESERVATION_CONFLICT");
  await residentRole();
  await expectDatabaseError(() => prepare(chargeMinor, "historical-conflicting-checkout"), "ALLOCATION_EXCEEDS_AVAILABLE");
  const separateReservationMinor = 6000;
  const separate = await prepare(separateReservationMinor, "historical-separate-checkout");

  await serviceRole();
  const terminalFields = { providerStatus: "complete", checkoutPaymentStatus: "unpaid" };
  const mismatch = await process("evt_FinanceContinuityMismatch", "checkout.session.async_payment_failed",
    { ...terminalFields, amountMinor: bankMinor + 1 });
  assert(mismatch.errorCode === "PAYMENT_VALUE_MISMATCH", "A mismatched provider amount released the reservation.");
  const eventId = "evt_FinanceContinuityTerminal";
  const terminal = await process(eventId, "checkout.session.async_payment_failed", terminalFields);
  const replay = await process(eventId, "checkout.session.async_payment_failed", terminalFields);
  const lateProgress = await process("evt_FinanceContinuityLate", "payment_intent.processing", { providerStatus: "processing" });
  assert(terminal.paymentStatus === "failed" && terminal.attemptStatus === "failed" && replay.outcome === "duplicate"
    && lateProgress.outcome === "ignored", "A terminal bank failure did not remain failed across replay and late processing.");
  await db.exec("reset role");
  const { rows: [failed] } = await db.query(`
    select receipt_document_id,journal_transaction_id from public.payments where id=$1
  `, [first.paymentId]);
  assert(!failed.receipt_document_id && !failed.journal_transaction_id, "A failed debit left a false receipt or journal.");
  const { rows: [untouched] } = await db.query(`
    select provider_status from public.payment_attempts where id=$1
  `, [separate.paymentAttemptId]);
  assert(untouched.provider_status === "creating", "Terminal delivery released a different attempt's reservation.");

  await residentRole(ownerId);
  const manualReceipt = await manual(10000, "historical-manual-post", timestamp);
  const manualReplay = await manual(10000, "historical-manual-post", timestamp);
  assert(manualReceipt.paymentId === manualReplay.paymentId && manualReceipt.receiptDocumentId,
    "An authorized former resident payment did not post with a stable receipt.");
  await residentRole();
  const retry = await result("select public.get_resident_payment_retry_context($1) as result", [first.paymentId]);
  const postedReceipt = await result("select public.get_payment_receipt($1) as result", [manualReceipt.receiptDocumentId]);
  await expectDatabaseError(() => prepare(chargeMinor - 10000, "historical-attempt-still-held"), "ALLOCATION_EXCEEDS_AVAILABLE");
  const restoredCheckout = await prepare(chargeMinor - 10000 - separateReservationMinor, "historical-retry-after-terminal");
  assert(retry.failureCode === "insufficient_funds" && postedReceipt.paymentId === manualReceipt.paymentId
    && restoredCheckout.paymentId !== first.paymentId, "A former resident could not view the receipt or retry the full remaining amount.");

  await serviceRole();
  const restoredAmount = chargeMinor - 10000 - separateReservationMinor;
  const restoredSession = "cs_test_FinanceContinuityRetry";
  const restoredIntent = "pi_FinanceContinuityRetry";
  await result(`
    select public.complete_resident_payment_session(
      $1,$2,$3,$4,$5,$6,'USD',$7::jsonb,'bank',$8,$9,$10,$11,$12,'open',
      'https://checkout.stripe.com/c/pay/cs_test_FinanceContinuityRetry',now()+interval '30 minutes','historical-retry-after-terminal'
    ) as result
  `, [resident, organizationId, restoredCheckout.paymentId, restoredCheckout.paymentAttemptId, tenancyId,
    restoredAmount, allocations(restoredAmount), paymentReturnUrl, providerConnectionId, providerAccountId,
    restoredSession, restoredIntent]);
  const received = await process("evt_FinanceContinuityRetrySucceeded", "payment_intent.succeeded", {
    paymentId: restoredCheckout.paymentId, paymentAttemptId: restoredCheckout.paymentAttemptId,
    paymentIntentId: restoredIntent, checkoutSessionId: restoredSession, amountMinor: restoredAmount,
    providerStatus: "succeeded", chargeId: "ch_FinanceContinuityRetry",
  });
  assert(received.journalTransactionId, "The new bank attempt must post before simulating a conflicting late success.");
  const lateSuccess = () => process("evt_FinanceContinuitySuccessConflict", "payment_intent.succeeded", {
    providerStatus: "succeeded", chargeId: "ch_FinanceContinuityLate",
  });
  assert((await lateSuccess()).errorCode === "CHARGE_OVERALLOCATED"
    && (await lateSuccess()).errorCode === "CHARGE_OVERALLOCATED",
  "A confirmed debit with insufficient receivable was posted or lost on replay.");
  await db.exec("reset role");
  const { rows: [conflictEvidence] } = await db.query(`
    select e.allocation_conflict_charge_id,p.journal_transaction_id,p.receipt_document_id
    from private.provider_webhook_events e
    join public.payments p on p.id=e.allocation_conflict_payment_id and p.organization_id=e.organization_id
    where p.id=$1 and e.provider_event_id='evt_FinanceContinuitySuccessConflict'
  `, [first.paymentId]);
  const { rows: [leasing] } = await db.query("select id from auth.users where email='closeout-leasing@example.com'");
  assert(conflictEvidence.allocation_conflict_charge_id === "ch_FinanceContinuityLate"
    && !conflictEvidence.journal_transaction_id && !conflictEvidence.receipt_document_id,
  "Conflict detection must preserve provider evidence without a receipt or journal.");
  const financeQueue = () => result("select public.get_settlement_reconciliation_workspace($1) as result", [organizationId]);
  await residentRole(ownerId);
  const ownerQueue = await financeQueue();
  assert(ownerQueue.paymentAllocationConflicts.length === 1
    && ownerQueue.paymentAllocationConflicts[0].paymentId === first.paymentId
    && !JSON.stringify(ownerQueue).includes("ch_FinanceContinuityLate"),
  "The owned queue must deduplicate attempts and omit provider object identifiers.");
  await residentRole(leasing.id);
  assert(!(await financeQueue()).paymentAllocationConflicts.length, "A property operator without finance authority read the conflicting payment.");
  await residentRole(outsider);
  await expectDatabaseError(() => financeQueue(), "ORGANIZATION_SCOPE_DENIED");
  await db.exec("reset role");
  const { rows: [payout] } = await db.query(`
    select id,organization_id,journal_transaction_id,last_provider_event_created_at::text as occurred_at
    from public.settlement_batches where provider_settlement_id='po_CrecySettlement001'
      and provider_status='paid' and reconciliation_status='reconciled'
  `);
  assert(payout?.journal_transaction_id, "The existing payout fixture must have a reconciled journal.");
  const failedPayoutEvent = () => result(`
    select public.process_stripe_settlement_webhook(
      'evt_FinanceContinuityPayoutFailure','acct_testFinance',$1,'payout.failed',$2,false,$3::jsonb
    ) as result
  `, ["a".repeat(64), payout.occurred_at, JSON.stringify({ providerSettlementId: "po_CrecySettlement001",
    providerStatus: "failed", amountMinor: 4825, currencyCode: "USD", automatic: true, items: [] })]);
  await serviceRole();
  const payoutFailure = await failedPayoutEvent();
  const payoutReplay = await failedPayoutEvent();
  await db.exec("reset role");
  const { rows: [payoutException] } = await db.query(`
    select e.id,b.journal_transaction_id,p.reconciliation_status,
      (select count(*)::int from audit.audit_events a where a.resource_id=e.id
        and a.action_code='reconciliation.exception_created') as audits,
      (select count(*)::int from private.outbox_events o where o.aggregate_id=e.id
        and o.event_type='reconciliation.exception_created') as events
    from public.reconciliation_exceptions e
    join public.settlement_batches b on b.id=e.settlement_batch_id and b.organization_id=e.organization_id
    join public.settlement_items i on i.settlement_batch_id=b.id and i.organization_id=b.organization_id
    join public.payments p on p.id=i.payment_id and p.organization_id=i.organization_id
    where b.id=$1 and e.exception_type='reversed_payout' and e.status='open'
  `, [payout.id]);
  assert(payoutFailure.providerStatus === "failed" && payoutFailure.reconciliationStatus === "exception"
    && payoutReplay.outcome === "duplicate" && payoutException?.reconciliation_status === "exception"
    && payoutException.journal_transaction_id === payout.journal_transaction_id && payoutException.audits === 1
    && payoutException.events === 1, "A late payout failure did not preserve its journal and open exactly one audited exception.");
  return { historicalBalance: true, manualAndOnlineCollection: true, formerReceipt: true, outsiderDenied: true,
    pendingReservation: true, terminalFailureReleases: true, terminalReplay: true, noFalseReceipt: true,
    paymentAllocationConflictQueue: true, payoutFailureException: true };
}
