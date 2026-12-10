import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_payment_review_cash";
const reviewMigration = "20261210200402";
const receiptAdjustmentsMigration = "20261210202001";
const verifyReceiptAdjustments = process.argv.includes("--receipt-adjustments");
const key = () => quote(randomUUID());

await withLocalPostgres(async ({ psql, postgres }) => {
  assert.equal(psql("postgres", "show listen_addresses"), "");
  psql("postgres", `create database ${database}`);
  const { selected, counts, sha256 } = schemaMigrationPlan({ expandThrough: reviewMigration });
  const target = selected.findIndex(({ version }) => version === reviewMigration);
  assert.ok(target > 0, "The review cash projection migration is missing.");
  const baseline = replayCurrentSchema(psql, database, { phase: { expandThrough: selected[target - 1].version } });
  const { sql, command, admin, predecessor, successor, resident, owners, org, book, property, today, episode } =
    prepareMaintenancePostgresFixture(psql, database);
  const service = (call) => JSON.parse(sql(`set role service_role; select public.${call};`));
  const charge = service(`generate_recurring_charges(${quote(today)},array[${quote(episode.chargeScheduleId)}]::uuid[],${key()})`);
  assert.equal(charge.generatedCount, 1);
  const chargeId = charge.chargeIds[0];

  const tenancy = quote(episode.tenancyId);
  const [paymentId, receiptId, journalId, connectionId] = Array.from({ length: 4 }, randomUUID);
  const payment = quote(paymentId);
  const receipt = quote(receiptId);
  const journal = quote(journalId);
  const connection = quote(connectionId);
  const bankAccount = "'acct_PaymentReviewFixture'";
  const method = verifyReceiptAdjustments ? "us_bank_account" : "card";
  // Model an already-confirmed synthetic payment. The remaining changes use the existing allocation and refund commands.
  sql(`begin;
    insert into public.provider_connections(id,organization_id,operating_entity_id,provider_code,provider_account_id,
      account_configuration,dashboard_access,fees_payer,losses_collector,status,capabilities,charges_enabled)
    select ${connection},${org},p.operating_entity_id,'stripe',${bankAccount},'standard','full','connected_account','stripe',
      'enabled','{"card_payments":"active","us_bank_account_ach_payments":"active"}',true
    from public.properties p where p.id=${property} and p.organization_id=${org};
    insert into public.documents(id,organization_id,property_id,unit_id,tenancy_id,document_type,title,source,status,operator_supplied_unverified)
    select ${receipt},t.organization_id,t.property_id,t.unit_id,t.id,'payment_receipt','Synthetic confirmed rent receipt','system_generated','active',false
    from public.tenancies t where t.organization_id=${org} and t.id=${tenancy};
    insert into public.payments(id,organization_id,operating_entity_id,accounting_book_id,receivable_account_id,tenancy_id,
      public_reference,payment_source,amount_minor,currency_code,status,created_by)
    select ${payment},t.organization_id,p.operating_entity_id,${book},t.receivable_account_id,t.id,'PAY-REVIEWFIXTURE','provider',1000,
      'USD','pending',${quote(resident.id)} from public.tenancies t
    join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
    where t.organization_id=${org} and t.id=${tenancy};
    insert into public.payment_attempts(organization_id,payment_id,provider_connection_id,method_code,provider_payment_intent_id,
      provider_charge_id,provider_event_account_id,provider_status,allocation_preference,idempotency_key,expires_at,confirmed_at)
    values(${org},${payment},${connection},${quote(method)},'pi_PaymentReviewFixture','ch_PaymentReviewFixture',${bankAccount},
      'succeeded','[]'::jsonb,${key()},now()+interval '1 hour',now());
    insert into public.ledger_accounts(organization_id,accounting_book_id,account_code,account_name,account_class,normal_balance)
    values(${org},${book},'1030','Stripe payment clearing','asset','debit') on conflict(accounting_book_id,account_code) do nothing;
    do $$ begin perform private.unapplied_cash_account_id(${org},${book}); end $$;
    insert into public.journal_transactions(id,organization_id,operating_entity_id,accounting_book_id,transaction_type,
      effective_date,source_type,source_id,idempotency_key,currency_code,correlation_id,unapplied_payment_id)
    select ${journal},organization_id,operating_entity_id,accounting_book_id,'provider_payment',current_date,'payment',id,${key()},
      currency_code,gen_random_uuid(),id from public.payments where organization_id=${org} and id=${payment};
    insert into public.journal_entries(journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,debit_minor,
      credit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo)
    select ${journal},t.organization_id,a.accounting_book_id,a.id,fixture.debit,fixture.credit,t.property_id,t.unit_id,t.id,
      t.receivable_account_id,'Synthetic confirmed rent cash'
    from public.tenancies t join public.ledger_accounts a on a.organization_id=t.organization_id and a.accounting_book_id=${book}
    join (values('1030',1000,0),('2010',0,1000)) fixture(code,debit,credit) on fixture.code=a.account_code
    where t.organization_id=${org} and t.id=${tenancy};
    update public.payments set status='succeeded',received_at=now(),journal_transaction_id=${journal},receipt_document_id=${receipt}
    where organization_id=${org} and id=${payment};
    commit;`);
  const version = sql(`select version from public.payments where id=${payment};`);
  const targets = quote(JSON.stringify([{ chargeId, amountMinor: 800 }]));
  const applied = command(admin, `transition_unapplied_rent_cash(${org},${payment},${version},'apply',${targets}::jsonb,null,
    'Synthetic authorized rent application',${key()})`);
  assert.equal(applied.unappliedMinor, 200);

  const summary = (who) => command(who, `get_operator_payment_summary(${org})`, "aal1").items;
  const review = (who) => command(who, `get_settlement_reconciliation_workspace(${org})`, "aal1").paymentAllocationConflicts;
  const getReceipt = () => command(resident, `get_payment_receipt(${receipt})`, "aal1");
  const receivable = () => command(resident, "get_resident_balance_summary()", "aal1").items.find(({ tenancyId }) => tenancyId === episode.tenancyId);
  const originalPosting = () => sql(`select jsonb_build_object(
    'original',(select to_jsonb(j) from public.journal_transactions j where j.id=${journal}),
    'entries',(select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e where e.journal_transaction_id=${journal}),
    'allocation',(select jsonb_agg(to_jsonb(a) order by a.id) from public.payment_allocations a where a.payment_id=${payment}),
    'receipt',(select to_jsonb(d) from public.documents d where d.id=${receipt}));`);
  const access = () => sql(`select jsonb_agg(jsonb_build_array(oid,proacl) order by oid) from pg_catalog.pg_proc
    where oid in ('public.get_operator_payment_summary()'::regprocedure,'public.get_operator_payment_summary(uuid)'::regprocedure);`);
  const before = summary(admin);
  assert.equal(before.length, 1);
  assert.equal(Object.hasOwn(before[0], "unappliedMinor"), false);
  const original = originalPosting();
  const privileges = access();
  sql(selected[target].sql);
  assert.equal(access(), privileges);
  assert.deepEqual(summary(admin), [{ ...before[0], unappliedMinor: 200 }]);
  assert.deepEqual(summary(predecessor), summary(admin));
  assert.deepEqual(summary(successor), []);
  assert.throws(() => summary(resident), /ORGANIZATION_SCOPE_DENIED/);
  assert.equal(review(admin).find((row) => row.paymentId === paymentId)?.amountMinor, 200);
  assert.deepEqual(review(predecessor), []);
  const beforeReceipt = getReceipt();
  assert.equal(beforeReceipt.unappliedMinor, 200);
  assert.equal(beforeReceipt.amountMinor, 1000);
  const beforeReceivable = receivable();

  const refund = command(admin, `request_provider_refund(${payment},200,'Synthetic unapplied cash refund','succeeded',${applied.version},${key()})`);
  const completion = () => service(`complete_provider_refund(${quote(refund.refundId)},'re_PaymentReviewFixture','succeeded',null,null,now())`);
  const completed = completion();
  assert.equal(completed.paymentStatus, "partially_refunded");
  assert.equal(completed.unappliedRefundMinor, 200);
  assert.equal(completion().correctiveJournalTransactionId, completed.correctiveJournalTransactionId);
  const remaining = summary(admin)[0];
  assert.deepEqual(remaining, { ...before[0], status: "partially_refunded", unappliedMinor: 0 });
  assert.equal(remaining.allocatedMinor, 800);
  assert.deepEqual(summary(predecessor), [remaining]);
  assert.deepEqual(summary(successor), []);
  assert.deepEqual(review(admin), []);
  assert.deepEqual(getReceipt(), { ...beforeReceipt, status: "partially_refunded", unappliedMinor: 0 });
  assert.deepEqual(receivable(), beforeReceivable);
  assert.equal(originalPosting(), original);
  const postings = JSON.parse(sql(`select jsonb_object_agg(a.account_code,e.debit_minor-e.credit_minor) from public.journal_entries e
    join public.ledger_accounts a on a.organization_id=e.organization_id and a.id=e.ledger_account_id
    where e.organization_id=${org} and e.journal_transaction_id=${quote(completed.correctiveJournalTransactionId)};`));
  assert.deepEqual(postings, { 1030: -200, 2010: 200 });
  assert.equal(sql(`select count(*) from (select journal_transaction_id from public.journal_entries where organization_id=${org}
    group by journal_transaction_id having sum(debit_minor-credit_minor)<>0) imbalance;`), "0");
  console.log(JSON.stringify({ postgres, baseline, migrations: { counts, sha256 }, unixSocketOnly: true,
    confirmedMinor: 1000, allocatedMinor: 800, unappliedMinorBeforeRefund: 200, unappliedMinorAfterRefund: 0,
    finalPaymentStatus: remaining.status, postings, originalPostingPreserved: true, receiptAndReceivableRetained: true,
    scopedReaderAndForeignProperty: true, refundReplay: true }));

  if (verifyReceiptAdjustments) {
    const adjustmentsPlan = schemaMigrationPlan({ expandThrough: receiptAdjustmentsMigration });
    const closed = command(admin, `transition_tenancy_closeout(${org},${tenancy},'record_return',0,${quote(today)},true,${key()})`);
    assert.equal(closed.state, "returned");
    const beforeHistory = getReceipt();
    assert.equal(Object.hasOwn(beforeHistory, "postedAdjustments"), false);
    const receiptAuthority = () => sql(`select jsonb_build_array(oid,proacl) from pg_catalog.pg_proc
      where oid='public.get_payment_receipt(uuid)'::regprocedure;`);
    const priorAuthority = receiptAuthority();
    for (const migration of adjustmentsPlan.selected.filter(({ directory, version }) => directory === "migrations" && version > reviewMigration)) {
      sql(migration.sql);
    }
    assert.equal(receiptAuthority(), priorAuthority);
    const adjustment = (kind, amountMinor, journalId) => ({ kind, amountMinor, currencyCode: "USD",
      effectiveOn: sql(`select effective_date from public.journal_transactions where id=${quote(journalId)};`) });
    const postedRefund = adjustment("refund", 200, completed.correctiveJournalTransactionId);
    assert.deepEqual(getReceipt(), { ...beforeHistory, postedAdjustments: [postedRefund] });
    const pending = command(admin, `request_provider_refund(${payment},1,'Synthetic pending refund','partially_refunded',${applied.version + 1},${key()})`);
    assert.equal(pending.refundStatus, "requested");
    assert.deepEqual(getReceipt().postedAdjustments, [postedRefund]);
    service(`complete_provider_refund(${quote(pending.refundId)},null,'failed','fixture_failed',null,now())`);
    assert.deepEqual(getReceipt().postedAdjustments, [postedRefund]);

    const returnEvent = (eventId, kind, status) => service(`process_stripe_dispute_webhook(${quote(eventId)},${bankAccount},
      ${quote("d".repeat(64))},${quote(kind)},clock_timestamp(),false,${quote(JSON.stringify({
        providerDisputeId: "du_PaymentReviewReturn", paymentIntentId: "pi_PaymentReviewFixture", chargeId: "ch_PaymentReviewFixture",
        amountMinor: 800, currencyCode: "USD", providerStatus: status, reasonCode: "insufficient_funds",
      }))}::jsonb)`);
    const returned = returnEvent("evt_PaymentReviewReturn", "charge.dispute.created", "needs_response");
    assert.equal(returned.paymentStatus, "returned");
    const postedReturn = adjustment("bank_return", 800, returned.reversalJournalTransactionId);
    assert.deepEqual(getReceipt(), { ...beforeHistory, status: "returned", allocations: [], reconciliationStatus: "exception",
      postedAdjustments: [postedRefund, postedReturn] });
    const recovery = returnEvent("evt_PaymentReviewRecovery", "charge.dispute.closed", "won");
    const postedRecovery = adjustment("bank_return_recovery", 800, recovery.recoveryJournalTransactionId);
    const restored = getReceipt();
    assert.equal(restored.status, "partially_refunded");
    assert.equal(restored.amountMinor, 1000);
    assert.deepEqual(restored.allocations, beforeHistory.allocations);
    assert.deepEqual(restored.postedAdjustments, [postedRefund, postedReturn, postedRecovery]);
    const postedIds = JSON.parse(originalPosting());
    assert.deepEqual(postedIds.original, JSON.parse(original).original);
    assert.deepEqual(postedIds.entries, JSON.parse(original).entries);
    assert.deepEqual(postedIds.receipt, JSON.parse(original).receipt);
    for (const other of [successor, owners[1].who]) {
      assert.throws(() => command(other, `get_payment_receipt(${receipt})`, "aal1"), /RECEIPT_NOT_FOUND/);
    }
    assert.deepEqual(command(predecessor, `get_payment_receipt(${receipt})`, "aal1"), restored);
    assert.equal(sql(`select count(*) from (select journal_transaction_id from public.journal_entries where organization_id=${org}
      group by journal_transaction_id having sum(debit_minor-credit_minor)<>0) imbalance;`), "0");
    console.log(JSON.stringify({ receiptAdjustments: { counts: adjustmentsPlan.counts, sha256: adjustmentsPlan.sha256,
      originalMinor: restored.amountMinor, history: restored.postedAdjustments, exactClosedReceipt: true,
      scopedReaderAndOtherActorDenied: true, pendingAndFailedOmitted: true, originalReceiptAndPostingRetained: true } }));
  }
});
