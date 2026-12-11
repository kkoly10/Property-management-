import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_bank_cancellation";
const json = (value) => `${quote(JSON.stringify(value))}::jsonb`;
const key = () => quote(randomUUID());

await withLocalPostgres(async ({ psql, postgres }) => {
  assert.equal(psql("postgres", "show listen_addresses"), "");
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, command, admin, successor, resident, org, book, property, today, episode } =
    prepareMaintenancePostgresFixture(psql, database);
  const service = (call) => JSON.parse(sql(`set role service_role; select public.${call};`));
  const schedule = quote(episode.chargeScheduleId);
  const generated = service(`generate_recurring_charges(${quote(today)},array[${schedule}]::uuid[],${key()})`);
  assert.equal(generated.generatedCount, 1);
  const chargeId = generated.chargeIds[0];
  const charge = quote(chargeId);
  const tenancy = quote(episode.tenancyId);
  const chargeMinor = Number(sql(`select amount_minor from public.charges where organization_id=${org} and id=${charge};`));
  const account = "acct_BankCancellationFixture";
  const connection = key();
  sql(`insert into public.provider_connections(id,organization_id,operating_entity_id,provider_code,provider_account_id,
    account_configuration,dashboard_access,fees_payer,losses_collector,status,capabilities,charges_enabled)
    select ${connection},${org},p.operating_entity_id,'stripe',${quote(account)},'standard','full','connected_account','stripe',
      'enabled','{"us_bank_account_ach_payments":"active"}',true
    from public.properties p where p.id=${property} and p.organization_id=${org};`);

  // Model two existing bank holds on the same charge, each with its own payment and attempt IDs.
  function seedHold(label, amountMinor) {
    const [paymentId, paymentAttemptId] = Array.from({ length: 2 }, randomUUID);
    const paymentIntentId = `pi_BankCancellation${label}`;
    const checkoutSessionId = `cs_test_BankCancellation${label}`;
    const allocation = [{ chargeId, amountMinor }];
    sql(`insert into public.payments(id,organization_id,operating_entity_id,accounting_book_id,receivable_account_id,tenancy_id,
        public_reference,payment_source,amount_minor,currency_code,status,created_by)
      select ${quote(paymentId)},t.organization_id,p.operating_entity_id,${book},t.receivable_account_id,t.id,
        ${quote(`PAY-BANK-CANCELLATION-${label}`)},'provider',${amountMinor},'USD','pending',${quote(resident.id)}
      from public.tenancies t join public.properties p on p.id=t.property_id and p.organization_id=t.organization_id
      where t.organization_id=${org} and t.id=${tenancy};
      insert into public.payment_attempts(id,organization_id,payment_id,provider_connection_id,method_code,provider_payment_intent_id,
        provider_checkout_session_id,provider_event_account_id,provider_status,allocation_preference,idempotency_key,expires_at)
      values(${quote(paymentAttemptId)},${org},${quote(paymentId)},${connection},'us_bank_account',${quote(paymentIntentId)},
        ${quote(checkoutSessionId)},${quote(account)},'open',${json(allocation)},${key()},now()+interval '1 hour');`);
    return { amountMinor, allocation, checkoutSessionId, paymentIntentId, paymentId, paymentAttemptId };
  }
  const target = seedHold("Target", 25000);
  const sibling = seedHold("Sibling", 6000);
  assert.ok(target.amountMinor + sibling.amountMinor < chargeMinor);

  const scope = { organizationId: org.slice(1, -1), paymentId: target.paymentId, paymentAttemptId: target.paymentAttemptId,
    paymentIntentId: target.paymentIntentId, amountMinor: target.amountMinor, currencyCode: "USD" };
  const at = Date.now();
  function process(label, type, seenAt, data) {
    const eventId = `evt_BankCancellation${label}`;
    const digest = createHash("sha256").update(JSON.stringify([eventId, type, seenAt, data])).digest("hex");
    return service(`process_stripe_webhook(${quote(eventId)},${quote(account)},${quote(digest)},${quote(type)},
      ${quote(new Date(seenAt).toISOString())},false,${json(data)})`);
  }
  const progress = (label) => process(label, "payment_intent.processing", at - 2000, { ...scope, providerStatus: "processing" });
  const cancel = (label, amountMinor = target.amountMinor) => process(label, "payment_intent.canceled", at,
    { ...scope, amountMinor, providerStatus: "canceled" });
  function paymentState({ paymentId, paymentAttemptId }) {
    return JSON.parse(sql(`select jsonb_build_object('payment',p.status,'attempt',a.provider_status,'failureCode',a.failure_code,
      'journal',p.journal_transaction_id,'receipt',p.receipt_document_id,'receivedAt',p.received_at,
      'allocations',(select count(*) from public.payment_allocations x where x.organization_id=p.organization_id and x.payment_id=p.id))
      from public.payments p join public.payment_attempts a on a.organization_id=p.organization_id and a.payment_id=p.id
      where p.id=${quote(paymentId)} and a.id=${quote(paymentAttemptId)} and p.organization_id=${org} and p.tenancy_id=${tenancy};`));
  }
  const reserved = () => Number(sql(`select private.reserved_rent_minor(${org},${charge});`));
  const retryCall = `get_resident_payment_retry_context(${quote(target.paymentId)})`;
  const balance = () => command(resident, "get_resident_balance_summary()", "aal1").items
    .find(({ tenancyId }) => tenancyId === episode.tenancyId);
  const available = () => command(resident, "get_resident_payment_session_options()", "aal1").tenancies
    .find(({ tenancyId }) => tenancyId === episode.tenancyId)?.charges.find((item) => item.chargeId === chargeId)?.remainingMinor;
  const noMoney = { journal: null, receipt: null, receivedAt: null, allocations: 0 };
  const openSibling = { ...noMoney, payment: "pending", attempt: "open", failureCode: null };
  const processing = { ...noMoney, payment: "pending", attempt: "processing", failureCode: null };
  assert.equal(progress("Processing").outcome, "processed");
  assert.equal(command(admin, `transition_tenancy_closeout(${org},${tenancy},'record_return',0,${quote(today)},true,${key()})`).state, "returned");
  const beforeBalance = balance();
  assert.equal(beforeBalance.tenancyStatus, "closed");
  assert.equal(beforeBalance.balanceMinor, chargeMinor);
  assert.deepEqual(paymentState(sibling), openSibling);
  assert.deepEqual(paymentState(target), processing);
  const pendingMinor = target.amountMinor + sibling.amountMinor;
  assert.equal(reserved(), pendingMinor);
  assert.equal(available(), chargeMinor - pendingMinor);

  const expiry = process("Expiry", "checkout.session.expired", at - 1000,
    { ...scope, checkoutSessionId: target.checkoutSessionId, providerStatus: "expired", checkoutPaymentStatus: "unpaid" });
  assert.deepEqual([expiry.outcome, expiry.paymentStatus], ["ignored", "pending"]);
  assert.equal(cancel("WrongAmount", target.amountMinor + 1).errorCode, "PAYMENT_VALUE_MISMATCH");
  assert.equal(reserved(), pendingMinor);
  assert.equal(available(), chargeMinor - pendingMinor);
  assert.deepEqual(paymentState(target), processing);
  assert.throws(() => command(resident, retryCall, "aal1"), /PAYMENT_NOT_RETRYABLE/);

  const canceled = cancel("Matched");
  assert.deepEqual([canceled.outcome, canceled.paymentId, canceled.paymentStatus, canceled.attemptStatus],
    ["processed", target.paymentId, "failed", "canceled"]);
  assert.equal(cancel("Matched").outcome, "duplicate");
  const late = progress("LateProgress");
  assert.deepEqual([late.outcome, late.paymentStatus], ["ignored", "failed"]);
  assert.equal(reserved(), sibling.amountMinor);
  assert.equal(available(), chargeMinor - sibling.amountMinor);
  const failureCode = "payment_intent_canceled";
  assert.deepEqual(paymentState(target), { ...noMoney, payment: "failed", attempt: "canceled", failureCode });
  assert.deepEqual(paymentState(sibling), openSibling);
  const retry = command(resident, retryCall, "aal1");
  assert.deepEqual([retry.paymentId, retry.tenancyId, retry.amountMinor, retry.method, retry.failureCode, retry.allocations],
    [target.paymentId, episode.tenancyId, target.amountMinor, "bank", failureCode, target.allocation]);
  assert.throws(() => command(successor, retryCall, "aal1"), /PAYMENT_NOT_RETRYABLE/);

  for (const [table, kind, resource] of [["audit.audit_events", "action_code", "resource_id"],
    ["private.outbox_events", "event_type", "aggregate_id"]]) {
    assert.equal(sql(`select count(*) from ${table} where organization_id=${org} and ${kind}='payment.failed'
      and ${resource}=${quote(target.paymentId)};`), "1");
  }
  assert.equal(sql(`select count(*) from public.journal_transactions where organization_id=${org} and source_type='payment'
    and source_id in (${quote(target.paymentId)},${quote(sibling.paymentId)});`), "0");
  assert.equal(sql(`select count(*) from public.documents where organization_id=${org} and tenancy_id=${tenancy}
    and document_type='payment_receipt';`), "0");
  const nextMonth = sql(`select (${quote(today)}::date+interval '1 month')::date;`);
  const future = service(`generate_recurring_charges(${quote(nextMonth)},array[${schedule}]::uuid[],${key()})`);
  assert.equal(future.generatedCount, 0);
  assert.deepEqual(balance(), beforeBalance);

  console.log(JSON.stringify({ postgres, migrations, unixSocketOnly: true, providerCalls: 0, chargeMinor,
    pendingExpiryPreservedMinor: pendingMinor, wrongAmountPreservedMinor: pendingMinor, canceledReleasedMinor: target.amountMinor,
    siblingHeldMinor: sibling.amountMinor, availableAfterCancellationMinor: available(),
    paymentStatus: canceled.paymentStatus, attemptStatus: canceled.attemptStatus,
    exactReplay: true, lateProgressIgnored: true, formerResidentRetryScoped: true, originalBalanceMinor: beforeBalance.balanceMinor,
    failureAuditRows: 1, failureOutboxRows: 1, journalRows: 0, receiptRows: 0, allocations: 0, futureCharges: future.generatedCount }));
});
