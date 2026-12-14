import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

const sql = (value) => value === null ? "null" : "'" + String(value).replaceAll("'", "''") + "'";
const json = (value) => sql(JSON.stringify(value)) + "::jsonb";
const readJson = (value) => JSON.parse(value);
const vendorCostMinor = 32000;
const ownerRemittanceMinor = 40000;

function readJournalNet(execute, org, transactionId) {
  return readJson(execute(`select json_object_agg(l.account_code,l.amount)::text from (
    select a.account_code,sum(e.debit_minor-e.credit_minor)::int as amount
    from public.journal_entries e join public.ledger_accounts a on a.organization_id=e.organization_id and a.id=e.ledger_account_id
    where e.organization_id=${org} and e.journal_transaction_id=${sql(transactionId)} group by a.account_code
  ) l;`));
}

// Drives only the existing database commands on a disposable fixture and never calls a payment provider.
export function recordSyntheticRentSettlement({ execute, asUser, asService, admin, organizationId, operatingEntityId,
  charge, localDay, namespace, residentEmail, feeMinor, checkoutOperationKey }) {
  const org = sql(organizationId);
  const resident = randomUUID();
  execute(`insert into auth.users(id,email) values(${sql(resident)},${sql(residentEmail)});
    insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status)
    values(${sql(resident)},${org},'resident_person',${sql(charge.person_id)},'active');`);

  const accountName = `acct_${namespace}`;
  const connectionId = execute(`insert into public.provider_connections(organization_id,operating_entity_id,provider_code,provider_account_id,
    account_configuration,dashboard_access,fees_payer,losses_collector,status,capabilities,charges_enabled,payouts_enabled)
    values(${org},${sql(operatingEntityId)},'stripe',${sql(accountName)},'standard','full','connected_account','stripe',
      'enabled','{"card_payments":"active"}',true,true) returning id;`);
  const allocations = json([{ chargeId: charge.id, amountMinor: charge.amount }]);
  const returnUrl = sql("https://crecyliving.com/payments/new?payment=returned");
  const attempt = readJson(asUser(resident, `select public.prepare_resident_payment_session(${sql(charge.tenancy_id)},${charge.amount},
    'USD',${allocations},'card',${returnUrl},${sql(checkoutOperationKey)});`));
  const checkoutId = `cs_test_${namespace}`;
  const intentId = `pi_${namespace}`;
  const providerCharge = `ch_${namespace}`;
  const completed = readJson(asService(`select public.complete_resident_payment_session(${sql(resident)},${org},${sql(attempt.paymentId)},
    ${sql(attempt.paymentAttemptId)},${sql(charge.tenancy_id)},${charge.amount},'USD',${allocations},'card',${returnUrl},
    ${sql(connectionId)},${sql(accountName)},${sql(checkoutId)},${sql(intentId)},'open',
    ${sql(`https://checkout.stripe.com/c/pay/${checkoutId}`)},now()+interval '30 minutes',${sql(checkoutOperationKey)});`));
  assert.equal(completed.status, "pending");
  const providerAt = execute("select clock_timestamp()::text;");
  const paymentEvent = `select public.process_stripe_webhook(${sql(`evt_${namespace}Payment`)},${sql(accountName)},
    ${sql("a".repeat(64))},'payment_intent.succeeded',${sql(providerAt)},false,${json({
      organizationId, paymentId: attempt.paymentId, paymentAttemptId: attempt.paymentAttemptId,
      paymentIntentId: intentId, providerStatus: "succeeded", chargeId: providerCharge,
      amountMinor: charge.amount, currencyCode: "USD",
    })});`;
  const confirmed = readJson(asService(paymentEvent));
  assert.equal(confirmed.paymentStatus, "succeeded");
  assert.ok(confirmed.receiptDocumentId && confirmed.journalTransactionId, "Confirmed payment missed its financial journal or receipt.");
  assert.equal(readJson(asService(paymentEvent)).outcome, "duplicate");

  const payoutMinor = charge.amount - feeMinor;
  const payoutEvent = `select public.process_stripe_settlement_webhook(${sql(`evt_${namespace}Payout`)},${sql(accountName)},
    ${sql("b".repeat(64))},'payout.paid',${sql(providerAt)},false,${json({
      providerSettlementId: `po_${namespace}`, providerStatus: "paid", amountMinor: payoutMinor,
      currencyCode: "USD", automatic: true, expectedArrivalDate: localDay,
      items: [{ providerBalanceTransactionId: `txn_${namespace}`, providerSourceId: providerCharge,
        transactionType: "charge", reportingCategory: "charge", grossMinor: charge.amount, feeMinor, netMinor: payoutMinor,
        currencyCode: "USD", providerStatus: "available", availableOn: localDay }],
    })});`;
  const settledPayout = readJson(asService(payoutEvent));
  assert.equal(settledPayout.reconciliationStatus, "reconciled");
  assert.equal(settledPayout.matchedCount, 1);
  assert.equal(readJson(asService(payoutEvent)).outcome, "duplicate");
  const operatorReconciliation = readJson(asUser(admin, `select public.get_settlement_reconciliation_workspace(${org});`));
  assert.equal(operatorReconciliation.exceptions.length, 0);
  assert.equal(operatorReconciliation.batches.find(({ settlementId }) => settlementId === settledPayout.settlementId)?.netMinor, payoutMinor);
  assert.deepEqual(readJournalNet(execute, org, confirmed.journalTransactionId), { 1030: charge.amount, 1100: -charge.amount });
  assert.deepEqual(readJournalNet(execute, org, settledPayout.journalTransactionId), { 1030: -charge.amount, 1040: payoutMinor, 6100: feeMinor });
  return {
    resident, paymentId: attempt.paymentId, attemptId: attempt.paymentAttemptId, settlementId: settledPayout.settlementId,
    receiptDocumentId: confirmed.receiptDocumentId, paymentJournalId: confirmed.journalTransactionId,
    settlementJournalId: settledPayout.journalTransactionId, payoutMinor,
  };
}

/**
 * @param {{
 *   execute: (statement: string) => string,
 *   asUser: (userId: string, statement: string) => string,
 *   asService: (statement: string) => string,
 *   admin: string, manager: string, organizationId: string, accountingBookId: string, operatingEntityId: string,
 *   propertyId: string, ownerId: string, ownerUser: string, otherOwnerUser: string,
 *   periodStart: string, periodEnd: string, localDay: string,
 *   connected?: {
 *     fixtureKey: string,
 *     storeRepairEvidence: (scope: { manager: string, organizationId: string, workOrderId: string })
 *       => Promise<{ documentId: string }>,
 *     recordVendorPayment: (receipt: { requestId: string, workOrderId: string, costDate: string, amountMinor: number, reference: string })
 *       => Promise<void>,
 *     reverseVendorPayment: (receipt: { requestId: string, workOrderId: string, settlementId: string, statementId: string, reason: string })
 *       => Promise<void>,
 *     recordOwnerRemittance: (receipt: { organizationId: string, ownerId: string, propertyId: string,
 *       statementSnapshotId: string, amountMinor: number, paidOn: string, externalReference: string })
 *       => Promise<{ remittanceId: string, journalTransactionId: string, availableOwnerPayableMinor: number }>,
 *   },
 * }} options
 */
export async function prepareProfessionalFirstCycle({ execute, asUser, asService, admin, manager, organizationId,
  accountingBookId, operatingEntityId, propertyId, ownerId, ownerUser, otherOwnerUser, periodStart, periodEnd, localDay, connected }) {
  const org = sql(organizationId);
  const property = sql(propertyId);
  const book = sql(accountingBookId);
  const actor = sql(admin);
  const owner = sql(ownerId);
  const statementArgs = [org, book, owner, property, sql(periodStart), sql(periodEnd)].join(",");
  const draftStatement = () => readJson(asUser(admin, `select public.get_owner_statement_draft(${statementArgs});`));
  const charge = readJson(execute(`select row_to_json(f)::text from (
    select c.id,t.id as tenancy_id,hm.person_id,c.amount_minor::int as amount
    from public.charges c join public.tenancies t on t.organization_id=c.organization_id and t.id=c.tenancy_id
    join public.units u on u.organization_id=t.organization_id and u.id=t.unit_id
    join public.household_members hm on hm.organization_id=t.organization_id and hm.household_id=t.household_id
    where c.organization_id=${org} and t.property_id=${property} and c.charge_type='rent' and hm.is_primary_contact
    order by u.unit_code,c.id limit 1
  ) f;`));
  const feeMinor = 1250;
  assert.ok(charge.amount - feeMinor >= vendorCostMinor + ownerRemittanceMinor,
    "External payments exceed the mock cash available in this proof.");
  const namespace = `ProfessionalFirstCycle${connected?.fixtureKey ?? ""}`;
  const residentEmail = `first-cycle-resident${connected ? `-${connected.fixtureKey}` : ""}@example.invalid`;
  const { resident, paymentId, payoutMinor } = recordSyntheticRentSettlement({
    execute, asUser, asService, admin, organizationId, operatingEntityId, charge, localDay, namespace, residentEmail,
    feeMinor, checkoutOperationKey: "professional-first-cycle-checkout",
  });
  const ledger = (transactionId) => readJournalNet(execute, org, transactionId);

  const beforeRepair = draftStatement();
  const vendor = readJson(asUser(admin, `select public.create_vendor(${org},'First-cycle Vendor',null,null,'first-cycle-vendor');`));
  const request = readJson(asUser(resident, `select public.submit_maintenance_request(${sql(charge.tenancy_id)},
    'plumbing','First-cycle repair','Synthetic repair supporting the first-cycle accounting proof.',null,null,
    '[]'::jsonb,array[]::uuid[],'first-cycle-repair');`));
  const order = readJson(asUser(manager, `select public.create_and_assign_work_order(${org},${sql(request.maintenanceRequestId)},
    ${sql(vendor.vendorId)},'Replace the defective shutoff valve.',null,null,${vendorCostMinor},'USD',true,null,'first-cycle-work-order');`));
  assert.equal(order.ownerApprovalStatus, "pending");
  asUser(manager, `select public.transition_work_order(${sql(order.workOrderId)},1,'accept',null,null,null,null,null,null,'first-cycle-accept');`);
  asUser(manager, `select public.transition_work_order(${sql(order.workOrderId)},2,'schedule',null,
    now()-interval '2 hours',now()-interval '1 hour',null,null,null,'first-cycle-schedule');`);
  asUser(manager, `select public.transition_work_order(${sql(order.workOrderId)},3,'start',null,null,null,null,null,null,'first-cycle-start');`);
  const scanHash = createHash("sha256").update("Synthetic file content metadata for the first-cycle fixture").digest("hex");
  let repairEvidence;
  if (connected) {
    repairEvidence = await connected.storeRepairEvidence({ manager, organizationId, workOrderId: order.workOrderId });
  } else {
    const evidence = readJson(asUser(manager, `select public.create_document_upload_grant(${org},'work_order',${sql(order.workOrderId)},
      'work_order_evidence','Synthetic repair evidence','first-cycle-repair.jpg','image/jpeg',256,'first-cycle-repair-grant');`));
    repairEvidence = readJson(asService(`select public.finalize_document(${sql(manager)},${sql(evidence.grantId)},
      ${sql(scanHash)},'first-cycle-repair-evidence');`));
    execute(`update public.document_versions set upload_status='clean' where document_id=${sql(repairEvidence.documentId)};`);
  }
  const complete = readJson(asUser(manager, `select public.transition_work_order(${sql(order.workOrderId)},4,'complete',null,null,null,
    ${vendorCostMinor},'Valve replaced; owner approval requested.',array[${sql(repairEvidence.documentId)}::uuid],'first-cycle-complete');`));
  assert.equal(complete.status, "awaiting_approval");
  const approval = execute(`select id from public.owner_approval_requests where organization_id=${org}
    and work_order_id=${sql(order.workOrderId)} and owner_entity_id=${owner};`);
  assert.throws(() => asUser(otherOwnerUser, `select public.respond_to_owner_approval(${sql(approval)},'approved',null,1,'first-cycle-other-owner');`),
    /OWNER_APPROVAL_SCOPE_DENIED/);
  const approved = readJson(asUser(ownerUser, `select public.respond_to_owner_approval(${sql(approval)},'approved',
    'Reviewed the repair estimate and evidence.',1,'first-cycle-approved');`));
  assert.equal(approved.workOrderStatus, "completed");
  asUser(manager, `select public.transition_work_order(${sql(order.workOrderId)},${approved.workOrderVersion},'close',null,null,null,null,null,null,'first-cycle-close');`);
  const cost = readJson(asUser(admin, `select public.record_work_order_cost(${org},${sql(order.workOrderId)},${vendorCostMinor},
    'USD','First-cycle valve replacement invoice','first-cycle-vendor-cost');`));
  assert.deepEqual(ledger(cost.journalTransactionId), { 2000: -vendorCostMinor, 6200: vendorCostMinor });
  const payable = readJson(asUser(admin, `select public.get_work_order_vendor_settlement(${org},${sql(order.workOrderId)});`));
  assert.equal(Number(payable.amountMinor), vendorCostMinor);
  assert.equal(payable.records.length, 0);
  const opening = draftStatement();
  assert.equal(opening.incomeMinor, beforeRepair.incomeMinor);
  assert.equal(opening.expenseMinor - beforeRepair.expenseMinor, vendorCostMinor);
  const sameOwnerStatement = () => {
    const latest = draftStatement();
    assert.equal(latest.expenseMinor, opening.expenseMinor);
    assert.equal(latest.netOwnerPositionMinor, opening.netOwnerPositionMinor);
    assert.equal(latest.sha256Hex, opening.sha256Hex, "Cash or payable movement altered the owner statement snapshot.");
  };
  async function settleVendor(reference) {
    if (connected) {
      await connected.recordVendorPayment({ requestId: request.maintenanceRequestId, workOrderId: order.workOrderId,
        costDate: payable.costDate, amountMinor: vendorCostMinor, reference });
      return execute(`select id from private.vendor_payable_settlements where organization_id=${org}
        and work_order_id=${sql(order.workOrderId)} and external_reference=${sql(reference)} and reversal_transaction_id is null;`);
    }
    const command = `select public.record_work_order_vendor_settlement(${org},${sql(order.workOrderId)},
      ${sql(randomUUID())},${sql(payable.costDate)},'bank_transfer',${sql(reference)});`;
    const id = asUser(admin, command);
    assert.equal(asUser(admin, command), id);
    return id;
  }
  const firstSettlementId = await settleVendor("SYNTHETIC-VENDOR-TRANSFER-FIRST");
  const settlement = readJson(execute(`select row_to_json(s)::text from (select settlement_transaction_id as journal,
    cost_transaction_id from private.vendor_payable_settlements where id=${sql(firstSettlementId)}) s;`));
  assert.deepEqual(ledger(settlement.journal), { 1040: -vendorCostMinor, 2000: vendorCostMinor });
  assert.equal(settlement.cost_transaction_id, cost.journalTransactionId);
  const unitId = execute(`select unit_id from public.work_orders where organization_id=${org} and id=${sql(order.workOrderId)};`);
  function journal(transactionId) {
    return readJson(execute(`select jsonb_build_object('transaction',to_jsonb(j),'entries',
      (select jsonb_agg(to_jsonb(e) order by e.ledger_account_id) from public.journal_entries e
        where e.organization_id=j.organization_id and e.journal_transaction_id=j.id))
      from public.journal_transactions j where j.organization_id=${org} and j.id=${sql(transactionId)};`));
  }
  function scopedVendorEntries(value) {
    assert.equal(value.transaction.accounting_book_id, accountingBookId);
    assert.equal(value.transaction.operating_entity_id, operatingEntityId);
    assert.equal(value.entries.length, 2);
    return value.entries.map((entry) => {
      assert.equal(entry.organization_id, organizationId);
      assert.equal(entry.accounting_book_id, accountingBookId);
      assert.equal(entry.property_id, propertyId);
      assert.equal(entry.unit_id, unitId);
      return { account: entry.ledger_account_id, debit: entry.debit_minor, credit: entry.credit_minor };
    });
  }
  const originalJournal = journal(settlement.journal);
  const originalEntries = scopedVendorEntries(originalJournal);
  sameOwnerStatement();

  return {
    paymentId,
    requestId: request.maintenanceRequestId,
    async recordExternalRemittance(finalized) {
      assert.equal(finalized.versionNumber, 1);
      const statementId = sql(finalized.statementSnapshotId);
      const remittanceReference = "SYNTHETIC-OWNER-TRANSFER-1";
      let remittance;
      if (connected) {
        remittance = await connected.recordOwnerRemittance({ organizationId, ownerId, propertyId,
          statementSnapshotId: finalized.statementSnapshotId, amountMinor: ownerRemittanceMinor,
          paidOn: localDay, externalReference: remittanceReference });
      } else {
        const evidenceId = sql(randomUUID());
        execute(`insert into public.documents(id,organization_id,property_id,document_type,title,created_by)
          values(${evidenceId},${org},${property},'owner_remittance_evidence','Synthetic external transfer receipt',${actor});
          insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
            mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
          values(${sql(randomUUID())},${org},${evidenceId},1,'private-documents','synthetic-owner-remittance.pdf','application/pdf',
            128,${sql(scanHash)},'synthetic-owner-remittance.pdf',${actor},'clean');`);
        const remittanceSql = `select public.record_owner_remittance(${org},${owner},${property},${statementId},
          ${ownerRemittanceMinor},'USD',${sql(localDay)},${sql(remittanceReference)},${evidenceId},'first-cycle-owner-remittance');`;
        remittance = readJson(asUser(admin, remittanceSql));
        assert.equal(readJson(asUser(admin, remittanceSql)).remittanceId, remittance.remittanceId);
      }
      assert.equal(remittance.availableOwnerPayableMinor, opening.netOwnerPositionMinor - ownerRemittanceMinor);
      assert.deepEqual(ledger(remittance.journalTransactionId), { 1040: -ownerRemittanceMinor, 2100: ownerRemittanceMinor });
      assert.equal(readJson(asUser(ownerUser, `select public.get_owner_statement_detail(${statementId});`))?.remittances?.[0]?.amountMinor, ownerRemittanceMinor);
      assert.throws(() => asUser(otherOwnerUser, `select public.get_owner_statement_detail(${statementId});`), /OWNER_STATEMENT_NOT_FOUND/);
      const ownerReceipt = () => readJson(execute(`select to_jsonb(r) from public.owner_remittance_records r
        where r.organization_id=${org} and r.accounting_book_id=${book} and r.owner_entity_id=${owner}
          and r.property_id=${property} and r.statement_snapshot_id=${statementId} and r.id=${sql(remittance.remittanceId)};`));
      const originalReceipt = ownerReceipt();
      assert.equal(originalReceipt.paid_outside_crecy, true);
      const remittanceJournal = journal(remittance.journalTransactionId);
      const costJournal = journal(cost.journalTransactionId);
      const reversalReason = "External vendor payment receipt was voided.";
      if (connected) {
        await connected.reverseVendorPayment({ requestId: request.maintenanceRequestId, workOrderId: order.workOrderId,
          settlementId: firstSettlementId, statementId: finalized.statementSnapshotId, reason: reversalReason });
      } else {
        const reverseSql = `select public.record_work_order_vendor_settlement(${org},${sql(order.workOrderId)},
          ${sql(randomUUID())},null,null,null,${sql(firstSettlementId)},${sql(reversalReason)});`;
        assert.equal(asUser(admin, reverseSql), firstSettlementId);
        assert.equal(asUser(admin, reverseSql), firstSettlementId);
      }
      const reversed = readJson(execute(`select jsonb_build_object('journal',reversal_transaction_id,'reason',reversal_reason,
        'actor',reversal_actor_user_id) from private.vendor_payable_settlements where organization_id=${org}
        and id=${sql(firstSettlementId)} and work_order_id=${sql(order.workOrderId)};`));
      assert.equal(reversed.reason, reversalReason);
      assert.equal(reversed.actor, admin);
      assert.deepEqual(ledger(reversed.journal), { 1040: vendorCostMinor, 2000: -vendorCostMinor });
      const reversal = journal(reversed.journal);
      assert.equal(reversal.transaction.reversal_of_transaction_id, settlement.journal);
      assert.deepEqual(scopedVendorEntries(reversal), originalEntries.map(({ account, debit, credit }) => ({ account, debit: credit, credit: debit })));
      assert.equal(execute(`select count(*) from private.vendor_payable_settlements where organization_id=${org}
        and work_order_id=${sql(order.workOrderId)} and reversal_transaction_id is null;`), "0");
      sameOwnerStatement();
      const preserved = readJson(execute(`select row_to_json(s)::text from (select expense_minor::int,sha256_hex
        from reporting.owner_statement_snapshots where organization_id=${org} and id=${statementId}) s;`));
      assert.deepEqual(preserved, { expense_minor: vendorCostMinor, sha256_hex: opening.sha256Hex });
      const replacementId = await settleVendor("SYNTHETIC-VENDOR-TRANSFER-REPLACEMENT");
      assert.notEqual(replacementId, firstSettlementId);
      const replacementJournal = execute(`select settlement_transaction_id from private.vendor_payable_settlements
        where organization_id=${org} and work_order_id=${sql(order.workOrderId)} and cost_transaction_id=${sql(cost.journalTransactionId)}
          and accounting_book_id=${book} and id=${sql(replacementId)} and reversal_transaction_id is null;`);
      assert.deepEqual(scopedVendorEntries(journal(replacementJournal)), originalEntries);
      assert.deepEqual(journal(settlement.journal), originalJournal);
      assert.deepEqual(journal(cost.journalTransactionId), costJournal);
      assert.deepEqual(journal(remittance.journalTransactionId), remittanceJournal);
      assert.deepEqual(ownerReceipt(), originalReceipt);
      sameOwnerStatement();
      const payableNet = Number(execute(`select sum(e.credit_minor-e.debit_minor) from public.journal_entries e
        join public.ledger_accounts a on a.organization_id=e.organization_id and a.id=e.ledger_account_id
        where e.organization_id=${org} and e.property_id=${property} and a.account_code='2000';`));
      assert.equal(payableNet, 0);
      const clearingBalance = Number(execute(`select sum(e.debit_minor-e.credit_minor) from public.journal_entries e
        join public.ledger_accounts a on a.organization_id=e.organization_id and a.id=e.ledger_account_id
        where e.organization_id=${org} and e.accounting_book_id=${book} and a.account_code='1040';`));
      assert.equal(clearingBalance, payoutMinor - vendorCostMinor - ownerRemittanceMinor);
      return {
        propertyId, providerPaymentMinor: charge.amount, providerPayoutMinor: payoutMinor, providerFeeMinor: feeMinor,
        vendorExpenseMinor: vendorCostMinor, ownerStatementExpenseMinor: preserved.expense_minor,
        ownerRemittanceMinor, ownerPayableRemainingMinor: remittance.availableOwnerPayableMinor,
        vendorPayableRemainingMinor: payableNet, operatingCashClearingMinor: clearingBalance,
        oneReconciledProviderItem: true, replayDeduplicated: true,
        vendorSettlementReversedAndReplaced: true, expenseAndSnapshotUnchanged: true, otherOwnerDenied: true,
        syntheticProviderEvents: true, providerCalls: 0,
      };
    },
  };
};
