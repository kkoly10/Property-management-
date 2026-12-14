import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_payment_review_cash";
const reviewMigration = "20261210200402";
const receiptAdjustmentsMigration = "20261210202001";
const closureDisputeMigration = "20261211100200";
const closureRefundMigration = "20261211100600";
const verifyAllocationReplay = process.argv.includes("--allocation-replay");
const verifyClosureDisputes = process.argv.includes("--closure-disputes");
const verifyClosureRefunds = process.argv.includes("--closure-refunds");
const verifyReceiptAdjustments = verifyClosureDisputes || verifyClosureRefunds || process.argv.includes("--receipt-adjustments");
const key = () => quote(randomUUID());

await withLocalPostgres(async ({ psql, postgres }) => {
  assert.equal(psql("postgres", "show listen_addresses"), "");
  psql("postgres", `create database ${database}`);
  const { selected, counts, sha256 } = schemaMigrationPlan(verifyAllocationReplay ? {} : { expandThrough: reviewMigration });
  const target = selected.findIndex(({ version }) => version === reviewMigration);
  assert.ok(target > 0, "The review cash projection migration is missing.");
  const baseline = replayCurrentSchema(psql, database, verifyAllocationReplay ? {} : { phase: { expandThrough: selected[target - 1].version } });
  const { sql, actor, command, admin, predecessor, successor, resident, owners, org, book, property, today, episode } =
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
  if (verifyAllocationReplay) {
    const unapplied = () => Number(sql(`select private.payment_unapplied_minor(${org},${payment});`));
    const snapshot = () => sql(`select jsonb_build_object(
      'payment',(select to_jsonb(p) from public.payments p where p.organization_id=${org} and p.id=${payment}),
      'journals',(select jsonb_agg(to_jsonb(j) order by j.id) from public.journal_transactions j
        where j.organization_id=${org} and j.unapplied_payment_id=${payment}),
      'entries',(select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e
        join public.journal_transactions j on j.id=e.journal_transaction_id
        where j.organization_id=${org} and j.unapplied_payment_id=${payment}),
      'receipt',(select to_jsonb(d) from public.documents d where d.organization_id=${org} and d.id=${receipt}),
      'attempts',(select jsonb_agg(to_jsonb(a) order by a.id) from public.payment_attempts a
        where a.organization_id=${org} and a.payment_id=${payment}),
      'allocation',(select jsonb_agg(to_jsonb(a) order by a.id) from public.payment_allocations a
        where a.organization_id=${org} and a.payment_id=${payment}),
      'commands',(select jsonb_agg(to_jsonb(r) order by r.idempotency_key) from private.idempotency_records r
        where r.organization_id=${org} and r.route='TransitionUnappliedRentCash' and r.resource_id=${payment}),
      'audit',(select jsonb_agg(to_jsonb(a) order by a.id) from audit.audit_events a
        where a.organization_id=${org} and a.resource_id=${payment} and a.action_code like 'payment.unapplied_%'),
      'outbox',(select jsonb_agg(to_jsonb(e) order by e.id) from private.outbox_events e
        where e.organization_id=${org} and e.aggregate_id=${payment} and e.event_type like 'payment.unapplied_%'));`);
    const getReceipt = () => command(resident, `get_payment_receipt(${receipt})`, "aal1");
    const initial = JSON.parse(snapshot());
    const original = getReceipt();
    assert.equal(unapplied(), 1000);
    assert.equal(original.amountMinor, 1000);
    const allTargets = quote(JSON.stringify([{ chargeId, amountMinor: 1000 }]));
    const application = `transition_unapplied_rent_cash(${org},${payment},${version},'apply',${allTargets}::jsonb,null,
      'Synthetic authorized rent application',${key()})`;
    const applied = command(admin, application);
    assert.deepEqual(applied, { paymentId, action: "apply", journalTransactionId: applied.journalTransactionId,
      amountMinor: 1000, unappliedMinor: 0, version: Number(version) + 1 });
    assert.equal(unapplied(), 0);
    const appliedState = snapshot();
    assert.deepEqual(command(admin, application), applied);
    assert.throws(() => command(successor, application), /PROPERTY_SCOPE_DENIED/);
    assert.equal(snapshot(), appliedState);

    const reversal = `transition_unapplied_rent_cash(${org},${payment},${applied.version},'reverse',null,${quote(applied.journalTransactionId)},
      'Synthetic correction of selected rent application',${key()})`;
    const reversed = command(admin, reversal);
    assert.deepEqual(reversed, { paymentId, action: "reverse", journalTransactionId: reversed.journalTransactionId,
      amountMinor: 1000, unappliedMinor: 1000, version: applied.version + 1 });
    assert.equal(unapplied(), 1000);
    const reversedState = snapshot();
    assert.deepEqual(command(admin, reversal), reversed);
    assert.deepEqual(command(admin, application), applied);
    assert.throws(() => command(successor, reversal), /PROPERTY_SCOPE_DENIED/);
    assert.equal(snapshot(), reversedState);
    const final = JSON.parse(reversedState);
    assert.deepEqual(final.payment, { ...initial.payment, version: reversed.version, updated_at: final.payment.updated_at });
    assert.deepEqual(final.receipt, initial.receipt);
    assert.equal(initial.attempts.length, 1);
    assert.deepEqual(final.attempts, initial.attempts);
    assert.deepEqual(getReceipt(), original);
    assert.equal(final.journals.length, 3);
    assert.deepEqual(final.journals.find(({ id }) => id === journalId), initial.journals[0]);
    assert.deepEqual(final.entries.filter(({ journal_transaction_id }) => journal_transaction_id === journalId), initial.entries);
    assert.equal(final.allocation.length, 1);
    assert.equal(final.allocation[0].cash_application_journal_id, applied.journalTransactionId);
    assert.equal(final.allocation[0].amount_minor, 1000);
    assert.ok(final.allocation[0].reversed_at);
    assert.equal(final.commands.length, 2);
    assert.deepEqual(final.commands.map(({ response_body }) => response_body.action).sort(), ["apply", "reverse"]);
    assert.deepEqual(final.audit.map(({ action_code }) => action_code).sort(), ["payment.unapplied_allocated", "payment.unapplied_allocation_reversed"]);
    assert.deepEqual(final.outbox.map(({ event_type }) => event_type).sort(), ["payment.unapplied_allocated", "payment.unapplied_allocation_reversed"]);
    const entries = (journalTransactionId) => JSON.parse(sql(`select jsonb_agg(jsonb_build_array(a.account_code,e.debit_minor,e.credit_minor) order by a.account_code)
      from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id
      where e.organization_id=${org} and e.journal_transaction_id=${quote(journalTransactionId)};`));
    assert.deepEqual(entries(applied.journalTransactionId), [["1100", 0, 1000], ["2010", 1000, 0]]);
    assert.deepEqual(entries(reversed.journalTransactionId), [["1100", 1000, 0], ["2010", 0, 1000]]);
    console.log(JSON.stringify({ postgres, baseline, migrations: { counts, sha256 }, unixSocketOnly: true,
      paymentId, receiptId, applicationJournalId: applied.journalTransactionId, reversalJournalId: reversed.journalTransactionId,
      unappliedMinor: [1000, 0, 1000], paymentVersions: [Number(version), applied.version, reversed.version],
      exactReceiptReplay: true, deniedPropertyScope: true, unchangedOriginalReceiptAndJournal: true,
      balancedCorrection: true, allocationRows: 1, commandRows: 2, auditRows: 2, outboxRows: 2, unchangedSyntheticAttempt: true,
      actualProviderCalls: 0 }, null, 2));
    return;
  }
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
    const closurePlan = verifyClosureDisputes || verifyClosureRefunds ? schemaMigrationPlan() : null;
    const readiness = (who = admin) => command(who, `get_organization_closure_readiness(${org})`);
    const disputePage = (after = null, limit = 25) =>
      `get_workspace_closure_dispute_blockers(${org},${after ? quote(after) : "null"},${limit})`;
    const financialTrace = () => sql(`select jsonb_build_object(
      'journal',(select count(*) from public.journal_transactions where organization_id=${org}),
      'audit',(select count(*) from audit.audit_events where organization_id=${org}),
      'outbox',(select count(*) from private.outbox_events where organization_id=${org}));`);
    if (closurePlan) {
      const readinessIdentity = () => sql(`select jsonb_build_array(p.oid,p.proowner,p.proacl,p.prosecdef,p.provolatile,p.proconfig)
        from pg_catalog.pg_proc p where p.oid='public.get_organization_closure_readiness(uuid)'::regprocedure;`);
      const remainingChecks = new Set([
        ...(verifyClosureDisputes ? [closureDisputeMigration] : []), ...(verifyClosureRefunds ? [closureRefundMigration] : []),
      ]);
      for (const migration of closurePlan.selected.filter(({ directory, version }) => directory === "migrations" && version > receiptAdjustmentsMigration)) {
        if (!remainingChecks.has(migration.version)) {
          sql(migration.sql);
          continue;
        }
        const originalReadinessIdentity = readinessIdentity();
        sql(migration.sql);
        assert.equal(readinessIdentity(), originalReadinessIdentity);
        remainingChecks.delete(migration.version);
      }
      assert.equal(remainingChecks.size, 0);
      if (verifyClosureDisputes) assert.equal(readiness().counts.openDisputes, 0);
      if (verifyClosureRefunds) assert.equal(readiness().counts.pendingRefunds, 0);
    }

    const pending = command(admin, `request_provider_refund(${payment},1,'Synthetic pending refund','partially_refunded',${applied.version + 1},${key()})`);
    assert.equal(pending.refundStatus, "requested");
    assert.deepEqual(getReceipt().postedAdjustments, [postedRefund]);
    const refundPage = (after = null, limit = 25) =>
      `get_workspace_closure_pending_refund_blockers(${org},${after ? quote(after) : "null"},${limit})`;
    if (verifyClosureRefunds) {
      const before = financialTrace();
      const refund = command(admin, refundPage());
      const requestedAt = JSON.parse(sql(`select to_json(requested_at) from public.payment_refunds where id=${quote(pending.refundId)};`));
      assert.deepEqual(refund, { organizationId: org.slice(1, -1), total: 1, nextId: null, items: [{
        refundId: pending.refundId, paymentId, paymentReference: "PAY-REVIEWFIXTURE", status: "requested", requestedAt,
      }] });
      assert.equal(readiness().counts.pendingRefunds, 1);
      assert.throws(() => command(predecessor, refundPage()), /WORKSPACE_OWNER_REQUIRED/);
      assert.throws(() => command(admin, refundPage(), "aal1"), /MFA_REQUIRED/);
      assert.throws(() => actor(admin, `set crecy.active_organization_id=${key()}; select public.${refundPage()};`), /ORGANIZATION_SCOPE_DENIED/);
      assert.throws(() => command(admin, refundPage(randomUUID())), /CLOSURE_REFUND_CURSOR_UNAVAILABLE/);
      assert.throws(() => command(admin, refundPage(null, 0)), /INVALID_CLOSURE_REFUND_PAGE/);
      assert.equal(financialTrace(), before);

      const inFlight = service(`complete_provider_refund(${quote(pending.refundId)},'re_ClosurePendingRefund','pending',null,null,now())`);
      assert.equal(inFlight.refundStatus, "pending");
      assert.deepEqual(command(admin, refundPage()).items, [{ ...refund.items[0], status: "pending" }]);
      assert.equal(readiness().counts.pendingRefunds, 1);
      const claims = quote(JSON.stringify({ sub: admin.id, aal: "aal2", role: "authenticated" }));
      // These older, tied reservations only exist in this transaction. Enforce the actual refund limit before reading them.
      const pages = JSON.parse(sql(`begin;
        insert into public.payment_refunds(organization_id,payment_id,amount_minor,currency_code,reason,requested_at)
          select ${org},${payment},1,'USD','Synthetic paginated refund',statement_timestamp()-interval '1 day'
          from generate_series(1,26);
        set constraints all immediate;
        set local role authenticated;
        set local request.jwt.claim.sub=${quote(admin.id)}; set local request.jwt.claim.aal='aal2';
        set local request.jwt.claims=${claims};
        with first as materialized (select public.${refundPage()} as data)
        select jsonb_build_array(first.data,public.get_workspace_closure_pending_refund_blockers(
          ${org},(first.data->>'nextId')::uuid,25)) from first;
        rollback;`));
      assert.deepEqual(pages.map(({ items, total }) => [items.length, total]), [[25, 27], [2, 27]]);
      assert.equal(pages[0].items[0].refundId, pending.refundId);
      assert.equal(new Set(pages.flatMap(({ items }) => items.map(({ refundId }) => refundId))).size, 27);
      assert.equal(pages[0].items.at(-1).requestedAt, pages[1].items[0].requestedAt);
      assert.equal(pages[1].nextId, null);
      assert.equal(readiness().counts.pendingRefunds, 1);
    }
    service(`complete_provider_refund(${quote(pending.refundId)},null,'failed','fixture_failed',null,now())`);
    assert.deepEqual(getReceipt().postedAdjustments, [postedRefund]);
    if (verifyClosureRefunds) {
      assert.deepEqual(command(admin, refundPage()), { organizationId: org.slice(1, -1), total: 0, items: [], nextId: null });
      assert.equal(readiness().counts.pendingRefunds, 0);
      assert.throws(() => command(admin, refundPage(pending.refundId)), /CLOSURE_REFUND_CURSOR_UNAVAILABLE/);
      const detail = command(admin, `get_payment_refund_eligibility(${org},${payment})`);
      assert.ok(detail.refunds.some(({ refundId, status }) => refundId === pending.refundId && status === "failed"));
      console.log(JSON.stringify({ closureRefundBlockers: { counts: closurePlan.counts, sha256: closurePlan.sha256,
        pageSizes: [25, 2], refundStates: ["requested", "pending", "failed"], liveTotalAfterFailure: 0,
        terminalHistoryRetained: true, staleCursorDenied: true, readTraceUnchanged: true } }));
    }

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
    if (verifyClosureDisputes) {
      const single = command(admin, disputePage());
      assert.deepEqual(single, { organizationId: org.slice(1, -1), total: 1, nextId: null, items: [{
        disputeId: returned.disputeId, paymentId, paymentReference: "PAY-REVIEWFIXTURE", status: "needs_response",
        openedAt: JSON.parse(sql(`select to_json(opened_at) from public.payment_disputes where id=${quote(returned.disputeId)};`)),
      }] });
      assert.equal(readiness().counts.openDisputes, 1);
      const adminOnly = { id: randomUUID(), email: "closure-aggregate@example.invalid" };
      sql(`insert into auth.users(id,email,email_confirmed_at) values(${quote(adminOnly.id)},${quote(adminOnly.email)},now());
        insert into public.organization_memberships(organization_id,user_id,role_code,status)
          values(${org},${quote(adminOnly.id)},'org_admin','active');`);
      assert.equal(readiness(adminOnly).counts.openDisputes, 1);
      assert.throws(() => command(adminOnly, disputePage()), /WORKSPACE_OWNER_REQUIRED/);
      assert.throws(() => command(admin, disputePage(), "aal1"), /MFA_REQUIRED/);
      assert.throws(() => actor(admin, `set crecy.active_organization_id=${key()}; select public.${disputePage()};`), /ORGANIZATION_SCOPE_DENIED/);
      assert.throws(() => sql(`set role anon; select public.${disputePage()};`), /permission denied/);
      assert.throws(() => command(admin, disputePage(null, 0)), /INVALID_CLOSURE_DISPUTE_PAGE/);
      assert.throws(() => command(admin, disputePage(randomUUID())), /CLOSURE_DISPUTE_CURSOR_UNAVAILABLE/);

      const priorWarnings = JSON.parse(sql(`with seeded as (
        insert into public.payment_disputes(organization_id,payment_id,payment_attempt_id,provider_connection_id,
          provider_dispute_id,dispute_kind,amount_minor,currency_code,reason_code,provider_status,opened_at,last_provider_event_created_at)
        select a.organization_id,a.payment_id,a.id,a.provider_connection_id,'du_ClosurePage'||i,
          'dispute',100,'USD','synthetic_warning',case when i%2=0 then 'warning_needs_response' else 'warning_under_review' end,
          statement_timestamp()-interval '1 day',statement_timestamp()-interval '1 day'
        from public.payment_attempts a cross join generate_series(1,26) i
        where a.organization_id=${org} and a.payment_id=${payment}
        returning id,opened_at)
        select jsonb_agg(id order by opened_at desc,id desc) from seeded;`));
      const beforeRead = financialTrace();
      const first = command(admin, disputePage());
      const second = command(admin, disputePage(first.nextId));
      assert.deepEqual([first.items.length, second.items.length], [25, 2]);
      assert.deepEqual([first.total, second.total, second.nextId], [27, 27, null]);
      assert.equal(first.items.at(-1).openedAt, second.items[0].openedAt);
      assert.deepEqual([...first.items, ...second.items].map(({ disputeId }) => disputeId), [returned.disputeId, ...priorWarnings]);
      assert.equal(readiness().counts.openDisputes, 27);
      assert.equal(command(admin, `get_payment_detail(${org},${payment})`).paymentId, paymentId);
      assert.equal(financialTrace(), beforeRead);
    }
    const recovery = returnEvent("evt_PaymentReviewRecovery", "charge.dispute.closed", "won");
    const postedRecovery = adjustment("bank_return_recovery", 800, recovery.recoveryJournalTransactionId);
    const restored = getReceipt();
    assert.equal(restored.status, "partially_refunded");
    if (verifyClosureDisputes) {
      const first = command(admin, disputePage());
      assert.equal(first.total, 26);
      assert.equal(readiness().counts.openDisputes, 26);
      assert.equal(first.items.some(({ disputeId }) => disputeId === returned.disputeId), false);
      assert.throws(() => command(admin, disputePage(returned.disputeId)), /CLOSURE_DISPUTE_CURSOR_UNAVAILABLE/);
      const history = command(admin, `get_payment_dispute_history(${org},${payment})`);
      assert.ok(history.disputes.some(({ disputeId, status }) => disputeId === returned.disputeId && status === "won"));
      console.log(JSON.stringify({ closureDisputeBlockers: { counts: closurePlan.counts, sha256: closurePlan.sha256,
        pageSizes: [25, 2], openTotal: 27, resolvedTotal: 26, exactPaymentHistoryRetained: true,
        staleCursorDenied: true, aggregateOnlyAdmin: true, readTraceUnchanged: true } }));
    }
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
