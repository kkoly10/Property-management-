import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_vendor_settlement_history";
const minor = 32000;
const key = () => quote(randomUUID());
const optionalId = (value) => value === null ? "null" : quote(value);

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, actor, command, org, book, property, episode, periodStart, periodEnd, today, admin,
    predecessor, successor, owners, createOrder, transition } = prepareMaintenancePostgresFixture(psql, database);

  function postApprovedCost(label) {
    const order = createOrder(predecessor, label, minor);
    const workOrder = quote(order.workOrderId);
    transition(predecessor, order.workOrderId, 1, "accept");
    transition(predecessor, order.workOrderId, 2, "schedule");
    transition(predecessor, order.workOrderId, 3, "start");
    assert.equal(transition(predecessor, order.workOrderId, 4, "complete", String(minor)).status, "awaiting_approval");
    let completed;
    for (const owner of owners) {
      const approval = JSON.parse(sql(`select jsonb_build_object('id',id,'version',version) from public.owner_approval_requests
        where organization_id=${org} and work_order_id=${workOrder} and owner_entity_id=${quote(owner.ownerEntityId)} and status='pending';`));
      completed = command(owner.who, `respond_to_owner_approval(${quote(approval.id)},'approved','Reviewed fixture vendor invoice',${approval.version},${key()})`);
    }
    assert.equal(completed?.workOrderStatus, "completed");
    transition(predecessor, order.workOrderId, completed.workOrderVersion, "close");
    const cost = command(admin, `record_work_order_cost(${org},${workOrder},${minor},'USD','Synthetic approved vendor invoice',${key()})`);
    return { workOrder, costTransactionId: cost.journalTransactionId,
      costDate: command(admin, `get_work_order_vendor_settlement(${org},${workOrder})`).costDate };
  }
  const first = postApprovedCost("many corrected receipts for one payable");
  const sibling = postApprovedCost("separate payable in the same property and book");
  const occurrence = (payable, reference) => `select public.record_work_order_vendor_settlement(${org},${payable.workOrder},
    ${key()},${quote(payable.costDate)},'check',${quote(reference)});`;
  const correction = (payable, id, reason) => `select public.record_work_order_vendor_settlement(${org},${payable.workOrder},
    ${key()},null,null,null,${quote(id)},${quote(reason)});`;
  const exact = (statement) => actor(admin, statement);
  const foreignReceipt = exact(occurrence(sibling, "SYNTHETIC-SEPARATE-WORK-ORDER"));

  const rent = JSON.parse(sql(`set role service_role; select public.generate_recurring_charges(
    ${quote(today)},array[${quote(episode.chargeScheduleId)}]::uuid[],${key()});`));
  assert.equal(rent.generatedCount, 1);
  const owner = quote(owners[0].ownerEntityId);
  const statementArgs = [org, book, owner, property, quote(periodStart), quote(periodEnd)].join(",");
  const draft = command(admin, `get_owner_statement_draft(${statementArgs})`);
  assert.equal(draft.expenseMinor, minor);
  const finalized = command(admin, `finalize_owner_statement(${statementArgs},${quote(draft.sha256Hex)},${key()})`);
  const statement = () => sql(`select to_jsonb(s) from reporting.owner_statement_snapshots s
    where organization_id=${org} and id=${quote(finalized.statementSnapshotId)};`);
  const originalStatement = statement();

  const records = [];
  for (let index = 1; index <= 29; index += 1) {
    const externalReference = `SYNTHETIC-CHECK-${index}`;
    const record = occurrence(first, externalReference);
    const id = exact(record);
    assert.equal(exact(record), id);
    const reversalReason = `External fixture check ${index} was voided.`;
    const reverse = correction(first, id, reversalReason);
    assert.equal(exact(reverse), id);
    assert.equal(exact(reverse), id);
    records.push({ id, date: first.costDate, method: "check", externalReference, reversalReason });
  }
  const lastReference = "SYNTHETIC-CHECK-CURRENT";
  const currentId = exact(occurrence(first, lastReference));
  records.push({ id: currentId, date: first.costDate, method: "check", externalReference: lastReference, reversalReason: null });
  const ordered = records.toSorted((left, right) => right.id.localeCompare(left.id));
  const current = () => command(admin, `get_work_order_vendor_settlement(${org},${first.workOrder})`);
  const legacy = current();
  assert.equal(legacy.records.length, 25);
  assert.equal(legacy.records.find((record) => record.reversalReason === null)?.id, currentId);
  const pastLimit = ordered.find((record) => !legacy.records.some((shown) => shown.id === record.id));
  assert.ok(pastLimit?.reversalReason);

  const readCall = ({ after = null, receipt = null, limit = 7, payable = first } = {}) => `get_work_order_vendor_settlement_history(
    ${org},${payable.workOrder},${optionalId(after)},${optionalId(receipt)},${limit})`;
  const history = (options, user = admin) => command(user, readCall(options));
  const accounting = () => sql(`select jsonb_build_object(
    'journals',(select count(*) from public.journal_transactions where organization_id=${org}),
    'entries',(select count(*) from public.journal_entries where organization_id=${org}),
    'settlements',(select count(*) from private.vendor_payable_settlements where organization_id=${org}),
    'audits',(select count(*) from audit.audit_events where organization_id=${org}),
    'events',(select count(*) from private.outbox_events where organization_id=${org}));`);
  const beforeReads = accounting();
  let after = null;
  const traversed = [];
  let pages = 0;
  do {
    const page = history({ after }, predecessor);
    assert.equal(page.amountMinor, String(minor));
    assert.equal(page.currency, "USD");
    assert.ok(page.items.length > 0 && page.items.length <= 7);
    traversed.push(...page.items);
    after = page.nextId;
    pages += 1;
    assert.ok(pages <= 5);
  } while (after);
  assert.deepEqual(traversed, ordered);
  assert.deepEqual(history({ receipt: pastLimit.id }).items, [pastLimit]);
  assert.equal(history({ receipt: pastLimit.id }, successor), null);
  assert.deepEqual(history({ receipt: foreignReceipt }).items, []);
  assert.deepEqual(history({ receipt: pastLimit.id, payable: sibling }).items, []);
  assert.throws(() => history({ after: foreignReceipt }), /INVALID_VENDOR_SETTLEMENT_HISTORY_CURSOR/);
  assert.throws(() => history({ after: pastLimit.id, receipt: currentId }), /INVALID_VENDOR_SETTLEMENT_HISTORY_PAGE/);
  const foreignWorkspace = quote(JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(${quote(admin.id)},
    'Another vendor fixture','other-vendor-history-fixture','property_manager','US','en-US','America/New_York',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${key()});`)).organizationId);
  assert.throws(() => actor(admin, `set crecy.active_organization_id=${foreignWorkspace}; select public.${readCall()};`), /ORGANIZATION_SCOPE_DENIED/);
  assert.equal(accounting(), beforeReads);
  assert.equal(statement(), originalStatement);

  const suffixBeforeCorrection = history({ after: currentId });
  const currentVoid = "The last external fixture check was voided.";
  const reverseCurrent = correction(first, currentId, currentVoid);
  assert.equal(exact(reverseCurrent), currentId);
  assert.equal(exact(reverseCurrent), currentId);
  assert.equal(current().records.some((record) => record.reversalReason === null), false);
  assert.deepEqual(history({ after: currentId }), suffixBeforeCorrection);
  assert.deepEqual(history({ receipt: currentId }).items, [{ ...records.at(-1), reversalReason: currentVoid }]);
  const replacementId = exact(occurrence(first, "SYNTHETIC-CHECK-REPLACEMENT"));
  assert.equal(current().records.find((record) => record.reversalReason === null)?.id, replacementId);
  assert.equal(statement(), originalStatement);
  assert.equal(command(admin, `get_owner_statement_draft(${statementArgs})`).sha256Hex, draft.sha256Hex);
  assert.equal(sql(`select count(*) from (select accounting_book_id,journal_transaction_id from public.journal_entries where organization_id=${org}
    group by accounting_book_id,journal_transaction_id having sum(debit_minor-credit_minor)<>0) unbalanced;`), "0");
  assert.equal(sql(`select count(*) from public.payment_attempts where organization_id=${org};`), "0");
  console.log(JSON.stringify({ postgres, migrations, payableMinor: minor, firstPassReceipts: records.length,
    previouslyHidden: records.length - legacy.records.length, pages, foreignScopeDenied: true, stableCorrectionCursor: true,
    exactCorrectionReplay: true, currentReplacementPreserved: true, statementPreserved: true, unbalancedJournals: 0, providerCalls: 0 }));
});
