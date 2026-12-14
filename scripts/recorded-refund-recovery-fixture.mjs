import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { quote } from "./maintenance-postgres-fixture.mjs";
import { seedSyntheticRefundPayment } from "./provider-refund-retention-postgres-fixture.mjs";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

// Take the confirmed local Auth identities and guarded SQL from prepareLocalMaintenance.
export function prepareRecordedRefundRecoveryFixture(fixture) {
  const { sql, command, org, admin, ownerB, resident, episode, property, book, databaseUrl, password } = fixture;
  const api = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL);
  assert.equal(databaseUrl, process.env.CRECY_MAINTENANCE_E2E_DB_URL);
  assert.equal(new URL(databaseUrl).hostname, "127.0.0.1");
  assert.equal(api.hostname, "127.0.0.1");
  assert.equal(api.origin, process.env.CRECY_E2E_SUPABASE_ORIGIN);

  const { service, namespace, account, paymentId, paymentEventId, publicReference, paid } = seedSyntheticRefundPayment(fixture);
  const { journalTransactionId, receiptDocumentId } = paid;
  const organizationId = org.slice(1, -1);
  const payment = quote(paymentId);
  const tenancy = quote(episode.tenancyId);
  const originalJournal = quote(journalTransactionId);
  const document = quote(receiptDocumentId);
  const paidMinor = 10000;
  const refundMinor = 2500;
  const currencyCode = "USD";

  const token = sha256(randomUUID());
  const invitation = command(admin, `invite_staff_member(${org},${quote(ownerB.id)},${quote(ownerB.email)},'accountant',
    array[${property}]::uuid[],now(),null,false,'en-US',${quote(token)},${quote(token.slice(0, 10))},
    'Synthetic refund review scope',${quote(randomUUID())})`);
  const staff = command(ownerB, `accept_staff_invitation(${quote(token)})`);
  assert.equal(staff.membershipId, invitation.membershipId);
  assert.equal(staff.status, "active");

  const day = sql(`select (clock_timestamp() at time zone time_zone)::date from public.properties
    where organization_id=${org} and id=${property};`);
  const handback = command(admin, `transition_tenancy_closeout(${org},${tenancy},'record_return',0,${quote(day)},true,${quote(randomUUID())})`);
  assert.equal(handback.state, "returned");

  const version = sql(`select version from public.payments where organization_id=${org} and id=${payment};`);
  const requested = command(admin, `request_provider_refund(${payment},${refundMinor},'Synthetic former household refund',
    'succeeded',${version},${quote(randomUUID())})`);
  assert.equal(requested.refundStatus, "requested");
  const { refundId } = requested;
  const refund = quote(refundId);
  const providerRefund = `re_${namespace}Reload`;
  const pending = service(`complete_provider_refund(${refund},${quote(providerRefund)},'pending',null,null,now())`);
  assert.equal(pending.refundStatus, "pending");
  const eligibility = (who) => command(who, `get_payment_refund_eligibility(${org},${payment})`, "aal1");
  const staffEligibility = eligibility(ownerB);
  assert.equal(staffEligibility.canRefund, true);
  assert.equal(staffEligibility.refunds.find((row) => row.refundId === refundId)?.canCheckProviderStatus, false);
  assert.equal(eligibility(admin).refunds.find((row) => row.refundId === refundId)?.canCheckProviderStatus, true);

  const readback = () => JSON.parse(sql(`with
    p as (select * from public.payments where organization_id=${org} and id=${payment}),
    r as (select * from public.payment_refunds where organization_id=${org} and payment_id=${payment}),
    original as (select * from public.journal_transactions where organization_id=${org} and id=${originalJournal}),
    correction as (select * from public.journal_transactions where organization_id=${org} and accounting_book_id=${book}
      and source_type='payment_refund' and source_id=${refund}),
    entries as (select * from public.journal_entries where organization_id=${org}
      and journal_transaction_id in (select id from original union all select id from correction)),
    allocations as (select * from public.payment_allocations where organization_id=${org} and payment_id=${payment}),
    receipt as (select * from public.documents where organization_id=${org} and id=${document}),
    audit_rows as (select * from audit.audit_events where organization_id=${org} and resource_id in (${payment},${refund})),
    outbox_rows as (select * from private.outbox_events where organization_id=${org} and aggregate_id in (${payment},${refund})),
    provider_events as (select * from private.provider_webhook_events where organization_id=${org} and provider_account_id=${quote(account)}),
    attempts as (select * from public.payment_attempts where organization_id=${org} and payment_id=${payment})
    select jsonb_build_object(
      'paymentStatus',(select status from p),'receiptDocumentId',(select receipt_document_id from p),'paidMinor',(select amount_minor from p),
      'refundStatus',(select status from r where id=${refund}),'refundMinor',(select amount_minor from r where id=${refund}),
      'failureCode',(select failure_code from r where id=${refund}),
      'correctiveJournalTransactionId',(select corrective_journal_transaction_id from r where id=${refund}),
      'refundEffectiveOn',(select effective_date from correction where id=(select corrective_journal_transaction_id from r where id=${refund})),
      'correctiveJournalCount',(select count(*) from correction),'refundRecordCount',(select count(*) from r),
      'activeAllocatedMinor',(select coalesce(sum(amount_minor),0) from allocations where reversed_at is null),
      'refundAuditCount',(select count(*) from audit_rows where resource_id=${refund} and action_code='payment.refunded'),
      'refundOutboxCount',(select count(*) from outbox_rows where aggregate_id=${payment} and event_type='payment.refunded' and payload->>'refundId'=${refund}),
      'syntheticPaymentEvents',(select count(*) from provider_events where event_type='payment_intent.succeeded'),
      'syntheticRefundEvents',(select count(*) from provider_events where event_type='refund.updated'),
      'originalSha256',encode(sha256(convert_to(jsonb_build_array((select to_jsonb(d) from receipt d),
        (select to_jsonb(j) from original j),
        (select jsonb_agg(to_jsonb(e) order by e.id) from entries e where e.journal_transaction_id=${originalJournal}))::text,'UTF8')),'hex'),
      'financeSha256',encode(sha256(convert_to(jsonb_build_array((select to_jsonb(p) from p),
        (select jsonb_agg(to_jsonb(r) order by r.id) from r),(select jsonb_agg(to_jsonb(j) order by j.id) from correction j),
        (select jsonb_agg(to_jsonb(e) order by e.id) from entries e),(select jsonb_agg(to_jsonb(a) order by a.id) from allocations a),
        (select jsonb_agg(to_jsonb(a) order by a.id) from audit_rows a),(select jsonb_agg(to_jsonb(o) order by o.id) from outbox_rows o),
        (select jsonb_agg(to_jsonb(a) order by a.id) from attempts a),
        (select jsonb_agg(to_jsonb(e) order by e.id) from provider_events e))::text,'UTF8')),'hex'));`));

  const originalReceipt = command(resident, `get_payment_receipt(${document})`, "aal1");
  const before = readback();
  assert.equal(originalReceipt.amountMinor, paidMinor);
  assert.deepEqual(originalReceipt.postedAdjustments, []);
  assert.equal(before.paymentStatus, "succeeded");
  assert.equal(before.refundStatus, "pending");
  assert.equal(before.activeAllocatedMinor, paidMinor);
  assert.equal(before.correctiveJournalCount, 0);
  assert.equal(before.refundRecordCount, 1);
  assert.equal(before.refundAuditCount, 0);
  assert.equal(before.refundOutboxCount, 0);
  assert.equal(before.syntheticPaymentEvents, 1);
  assert.equal(before.syntheticRefundEvents, 0);

  function completeFromProviderEvent() {
    assert.deepEqual(readback(), before, "Pending refund changed before the staged event");
    const eventId = `evt_${namespace}Refund`;
    const eventType = "refund.updated";
    const body = JSON.stringify({ organizationId, paymentId, refundId, providerRefundId: providerRefund,
      providerStatus: "succeeded", amountMinor: refundMinor, currencyCode });
    const payloadSha256 = sha256(body);
    const event = service(`process_stripe_refund_webhook(${quote(eventId)},${quote(account)},${quote(payloadSha256)},
      ${quote(eventType)},now(),false,${quote(body)}::jsonb)`);
    assert.deepEqual(event, { outcome: "processed", eventId, paymentId, refundId,
      paymentStatus: "partially_refunded", refundStatus: "succeeded" });

    const after = readback();
    const { correctiveJournalTransactionId, refundEffectiveOn, paymentStatus, refundStatus, failureCode } = after;
    assert.ok(correctiveJournalTransactionId && refundEffectiveOn);
    assert.equal(after.originalSha256, before.originalSha256);
    assert.equal(after.receiptDocumentId, receiptDocumentId);
    assert.equal(after.paidMinor, paidMinor);
    assert.equal(after.refundMinor, refundMinor);
    assert.equal(after.activeAllocatedMinor, paidMinor - refundMinor);
    assert.equal(after.correctiveJournalCount, 1);
    assert.equal(after.refundRecordCount, 1);
    assert.equal(after.refundAuditCount, 1);
    assert.equal(after.refundOutboxCount, 1);
    assert.equal(after.syntheticPaymentEvents, 1);
    assert.equal(after.syntheticRefundEvents, 1);

    const movements = (journal) => JSON.parse(sql(`select jsonb_agg(jsonb_build_object(
      'accountId',a.id,'accountCode',a.account_code,'debitMinor',e.debit_minor,'creditMinor',e.credit_minor,
      'scope',jsonb_build_array(e.accounting_book_id,e.property_id,e.unit_id,e.tenancy_id,e.receivable_account_id)) order by e.debit_minor desc,e.id)
      from public.journal_entries e join public.ledger_accounts a on a.organization_id=e.organization_id
      and a.accounting_book_id=e.accounting_book_id and a.id=e.ledger_account_id
      where e.organization_id=${org} and e.journal_transaction_id=${quote(journal)};`));
    const [originalDebit, originalCredit] = movements(journalTransactionId);
    assert.equal(originalCredit.accountCode, "1100");
    assert.deepEqual(movements(correctiveJournalTransactionId), [
      { ...originalCredit, debitMinor: refundMinor, creditMinor: 0 },
      { ...originalDebit, debitMinor: 0, creditMinor: refundMinor },
    ]);
    const finalReceipt = command(resident, `get_payment_receipt(${document})`, "aal1");
    assert.equal(finalReceipt.documentId, originalReceipt.documentId);
    assert.equal(finalReceipt.publicReference, originalReceipt.publicReference);
    assert.equal(finalReceipt.amountMinor, originalReceipt.amountMinor);
    assert.deepEqual(finalReceipt.postedAdjustments, [{ kind: "refund", amountMinor: refundMinor, currencyCode, effectiveOn: refundEffectiveOn }]);
    return { paymentId, refundId, correctiveJournalTransactionId, paymentStatus, refundStatus, failureCode, refundEffectiveOn,
      providerEvent: { eventId, eventType, payloadSha256, outcome: event.outcome } };
  }

  return { organizationId, paymentId, refundId, receiptDocumentId, publicReference, paidMinor, refundMinor, currencyCode,
    syntheticConnectedAccountId: account, paymentEventId,
    initiator: admin, nonInitiator: ownerB, resident, password, completeFromProviderEvent, readback };
}
