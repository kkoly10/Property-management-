import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { postApprovedVendorCost } from "./vendor-settlement-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";

const database = "crecy_closure_vendor_payables";
const minor = 32000;
const key = () => quote(randomUUID());

await withLocalPostgres(async ({ psql, postgres }) => {
  assert.equal(psql("postgres", "show listen_addresses"), "");
  psql("postgres", `create database ${database}`);
  const migrations = schemaMigrationPlan();
  const target = migrations.selected.findIndex(({ version }) => version === "20261211100900");
  assert.ok(target > 0);
  replayCurrentSchema(psql, database, { phase: { expandThrough: migrations.selected[target - 1].version, contractThrough: null } });
  const sql = (statement) => psql(database, statement, { script: true });
  const identity = () => sql(`select jsonb_build_array(p.oid,p.proowner,p.proacl,p.prosecdef,p.provolatile,p.proconfig)
    from pg_catalog.pg_proc p where p.oid='public.get_organization_closure_readiness(uuid)'::regprocedure;`);
  const beforeIdentity = identity();
  for (const migration of migrations.selected.slice(target)) sql(migration.sql);
  assert.equal(identity(), beforeIdentity);

  const fixture = prepareMaintenancePostgresFixture(psql, database);
  const { actor, command, org, book, property, periodStart, periodEnd, today, episode, admin, predecessor, owners } = fixture;
  const current = postApprovedVendorCost(fixture, "Exact closure payable", minor);
  const sibling = postApprovedVendorCost(fixture, "Separate closure payable", minor);
  const readiness = () => command(admin, `get_organization_closure_readiness(${org})`).counts.openVendorPayables;
  const call = (after = null, limit = 25) =>
    `get_workspace_closure_vendor_payable_blockers(${org},${after ? quote(after) : "null"},${limit})`;
  const read = (after, limit) => command(admin, call(after, limit));
  assert.equal(readiness(), 2);

  const rent = JSON.parse(sql(`set role service_role; select public.generate_recurring_charges(
    ${quote(today)},array[${quote(episode.chargeScheduleId)}]::uuid[],${key()});`));
  assert.equal(rent.generatedCount, 1);
  const statementScope = [org, book, quote(owners[0].ownerEntityId), property, quote(periodStart), quote(periodEnd)].join(",");
  const draft = command(admin, `get_owner_statement_draft(${statementScope})`);
  const final = command(admin, `finalize_owner_statement(${statementScope},${quote(draft.sha256Hex)},${key()})`);
  const statement = () => sql(`select to_jsonb(s) from reporting.owner_statement_snapshots s
    where s.organization_id=${org} and s.id=${quote(final.statementSnapshotId)};`);
  const approvedStatement = statement();

  const entries = (journalId) => JSON.parse(sql(`select jsonb_agg(jsonb_build_array(a.account_code,e.debit_minor,e.credit_minor) order by a.account_code)
    from public.journal_entries e join public.ledger_accounts a on a.organization_id=e.organization_id and a.id=e.ledger_account_id
    where e.organization_id=${org} and e.journal_transaction_id=${quote(journalId)};`));
  const originalPosting = entries(current.costTransactionId);
  assert.deepEqual(originalPosting, [["2000", 0, minor], ["6200", minor, 0]]);
  const trace = () => sql(`select jsonb_build_object(
    'journals',(select count(*) from public.journal_transactions where organization_id=${org}),
    'entries',(select count(*) from public.journal_entries where organization_id=${org}),
    'settlements',(select count(*) from private.vendor_payable_settlements where organization_id=${org}),
    'audit',(select count(*) from audit.audit_events where organization_id=${org}),
    'outbox',(select count(*) from private.outbox_events where organization_id=${org}));`);

  const beforeReads = trace();
  const first = read(null, 1);
  const next = read(first.nextId, 1);
  assert.deepEqual([first.total, next.total, first.items.length, next.items.length, next.nextId], [2, 2, 1, 1, null]);
  const all = [...first.items, ...next.items];
  const expected = [current, sibling].toSorted((a, b) =>
    b.costDate.localeCompare(a.costDate) || b.costTransactionId.localeCompare(a.costTransactionId));
  assert.deepEqual(all.map(({ costTransactionId }) => costTransactionId), expected.map(({ costTransactionId }) => costTransactionId));
  for (const item of all) {
    const detail = command(admin, `get_operator_maintenance_detail(${org},${quote(item.requestId)})`).items[0];
    assert.equal(detail.workOrder.workOrderId, item.workOrderId);
    assert.equal(detail.workOrder.cost.journalTransactionId, item.costTransactionId);
    assert.equal(detail.workOrder.publicReference, item.workOrderReference);
    assert.equal(command(admin, `get_work_order_vendor_settlement(${org},${quote(item.workOrderId)})`).costDate, item.costDate);
    assert.deepEqual(Object.keys(item).sort(), ["costDate", "costTransactionId", "requestId", "workOrderId", "workOrderReference"]);
  }
  assert.throws(() => command(admin, call(), "aal1"), /MFA_REQUIRED/);
  assert.throws(() => command(predecessor, call()), /WORKSPACE_OWNER_REQUIRED/);
  assert.throws(() => actor(admin, `set crecy.active_organization_id=${key()}; select public.${call()};`), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => command(admin, call(randomUUID())), /CLOSURE_VENDOR_PAYABLE_CURSOR_UNAVAILABLE/);
  assert.throws(() => command(admin, call(null, 26)), /INVALID_CLOSURE_VENDOR_PAYABLE_PAGE/);
  assert.throws(() => sql(`set role anon; select public.${call()};`), /permission denied/);
  assert.equal(trace(), beforeReads);
  assert.equal(statement(), approvedStatement);

  const externalReference = "SYNTHETIC-CLOSURE-CHECK";
  const operation = key();
  const record = `select public.record_work_order_vendor_settlement(${org},${current.workOrder},
    ${operation},${quote(current.costDate)},'check',${quote(externalReference)});`;
  const receiptId = actor(admin, record);
  const afterSettlement = trace();
  assert.equal(actor(admin, record), receiptId);
  assert.equal(readiness(), 1);
  assert.deepEqual(read().items.map(({ costTransactionId }) => costTransactionId), [sibling.costTransactionId]);
  assert.throws(() => read(current.costTransactionId), /CLOSURE_VENDOR_PAYABLE_CURSOR_UNAVAILABLE/);
  assert.equal(trace(), afterSettlement);

  const { journal, ...receipt } = JSON.parse(sql(`select jsonb_build_object('cost',s.cost_transaction_id,'journal',s.settlement_transaction_id,
    'operation',s.operation_id,'actor',s.actor_user_id,'externalReference',s.external_reference)
    from private.vendor_payable_settlements s where s.organization_id=${org} and s.id=${quote(receiptId)};`));
  assert.deepEqual(receipt, { cost: current.costTransactionId, operation: operation.slice(1, -1), actor: admin.id, externalReference });
  assert.notEqual(journal, current.costTransactionId);
  assert.equal(sql(`select count(*) from audit.audit_events where organization_id=${org} and resource_id=${current.workOrder}
    and action_code='vendor_payable.settlement_recorded' and correlation_id=${operation}
    and after_data->>'settlementId'=${quote(receiptId)} and after_data->>'journalTransactionId'=${quote(journal)};`), "1");
  assert.deepEqual(entries(journal), [["1040", 0, minor], ["2000", minor, 0]]);
  const history = command(admin, `get_work_order_vendor_settlement_history(${org},${current.workOrder},null,${quote(receiptId)},7)`);
  assert.deepEqual(history.items, [{ id: receiptId, date: current.costDate, method: "check", externalReference, reversalReason: null }]);
  assert.deepEqual(entries(current.costTransactionId), originalPosting);
  assert.equal(statement(), approvedStatement);

  const correction = "Synthetic check was voided.";
  const correctionOperation = key();
  const reverse = `select public.record_work_order_vendor_settlement(${org},${current.workOrder},
    ${correctionOperation},null,null,null,${quote(receiptId)},${quote(correction)});`;
  assert.equal(actor(admin, reverse), receiptId);
  const afterCorrection = trace();
  assert.equal(actor(admin, reverse), receiptId);
  assert.equal(readiness(), 2);
  assert.deepEqual(read().items, all);
  assert.deepEqual(command(admin, `get_work_order_vendor_settlement_history(${org},${current.workOrder},null,${quote(receiptId)},7)`).items,
    [{ ...history.items[0], reversalReason: correction }]);
  assert.equal(trace(), afterCorrection);
  const reversal = sql(`select reversal_transaction_id from private.vendor_payable_settlements
    where organization_id=${org} and id=${quote(receiptId)} and reversal_operation_id=${correctionOperation};`);
  assert.deepEqual(entries(reversal), [["1040", minor, 0], ["2000", 0, minor]]);
  assert.equal(sql(`select count(*) from audit.audit_events where organization_id=${org} and resource_id=${current.workOrder}
    and action_code='vendor_payable.settlement_reversed' and correlation_id=${correctionOperation}
    and reason=${quote(correction)} and after_data->>'settlementId'=${quote(receiptId)}
    and after_data->>'journalTransactionId'=${quote(reversal)};`), "1");
  assert.deepEqual(entries(current.costTransactionId), originalPosting);
  assert.equal(statement(), approvedStatement);
  assert.equal(sql(`select count(*) from (select accounting_book_id,journal_transaction_id from public.journal_entries where organization_id=${org}
    group by accounting_book_id,journal_transaction_id having sum(debit_minor-credit_minor)<>0) unbalanced;`), "0");
  assert.equal(sql("select count(*) from public.provider_connections;"), "0");
  assert.equal(sql("select count(*) from private.provider_webhook_events;"), "0");

  console.log(JSON.stringify({ postgres, migrations: { counts: migrations.counts, sha256: migrations.sha256 },
    pageSizes: [1, 1], liveTotals: [2, 1, 2], exactCurrentMaintenanceAndCost: true, ownerMfaAndCursor: true,
    readTraceUnchanged: true, externalCheckReplayed: true, retainedStatementAndOriginalPosting: true, correctedReceiptRetained: true,
    unbalancedJournals: 0, providerCalls: 0 }));
});
