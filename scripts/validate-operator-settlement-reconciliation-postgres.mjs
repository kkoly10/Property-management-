import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { createSettlementHistoryForeignWorkspace, seedSettlementResolutionHistory } from "./settlement-resolution-history-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_operator_settlement_reconciliation";
const tie = "'2099-12-10T10:40:00.123456Z'";
const exactId = (prefix, number) => `${prefix}000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const cursor = (row, id) => row ? [quote(row[id]), quote(row.sortAt)] : ["null", "null"];

await withLocalPostgres(async ({ psql, postgres }) => {
  assert.equal(psql("postgres", "show listen_addresses"), "");
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const fixture = prepareMaintenancePostgresFixture(psql, database);
  const { sql, actor, command, admin, predecessor, successor, resident, previousStaff, nextStaff, org, book, episode } = fixture;
  const { settlement, other, stillOpen, state } = seedSettlementResolutionHistory(fixture);
  const count = 27;
  sql(`begin;
    insert into public.settlement_batches(id,organization_id,operating_entity_id,accounting_book_id,provider_connection_id,
      public_reference,provider_settlement_id,provider_status,payout_amount_minor,gross_minor,fee_minor,net_minor,currency_code,
      automatic,provider_created_at,last_provider_event_created_at,reconciliation_status)
    select ('31000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,b.organization_id,b.operating_entity_id,b.accounting_book_id,
      b.provider_connection_id,'SET-PAGED-'||n,'po_SettlementPage'||n,'paid',49000,50000,1000,49000,'USD',true,${tie},${tie},'exception'
    from public.settlement_batches b cross join generate_series(1,${count}) n where b.id=${quote(other)};
    insert into public.reconciliation_exceptions(id,organization_id,settlement_batch_id,exception_type,status,
      expected_minor,actual_minor,currency_code,detail,detected_at)
    select ('32000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,${org},
      ('31000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'amount_mismatch',
      case when n=1 then 'escalated' else 'open' end,49000,0,'USD','Synthetic paginated discrepancy',${tie}
    from generate_series(1,${count}) n;
    insert into public.payments(id,organization_id,operating_entity_id,accounting_book_id,receivable_account_id,
      tenancy_id,public_reference,payment_source,amount_minor,currency_code,status)
    select ('33000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,t.organization_id,p.operating_entity_id,${book},
      t.receivable_account_id,t.id,'PAY-PAGED-'||n,'provider',1000+n,'USD','pending'
    from public.tenancies t join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
    cross join generate_series(1,${count}) n where t.organization_id=${org} and t.id=${quote(episode.tenancyId)};
    insert into private.provider_webhook_events(provider_code,provider_event_id,provider_account_id,payload_sha256,event_type,
      livemode,provider_created_at,received_at,processing_state,organization_id,allocation_conflict_payment_id,allocation_conflict_charge_id)
    select 'stripe','evt_SettlementPage'||n||copy,pc.provider_account_id,repeat('a',64),'payment_intent.succeeded',false,${tie},
      ${tie}::timestamptz+(copy-1)*interval '1 second','dead_letter',b.organization_id,
      ('33000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'ch_SettlementPage'||n
    from public.settlement_batches b join public.provider_connections pc on pc.id=b.provider_connection_id
    cross join generate_series(1,${count}) n cross join generate_series(1,2) copy where b.id=${quote(other)};
    commit;`);
  sql(`update public.organization_memberships set role_code='accountant'
    where id in (${quote(previousStaff.membershipId)},${quote(nextStaff.membershipId)});`);
  const otherOrg = quote(createSettlementHistoryForeignWorkspace(fixture, admin));
  const functionCall = (after = {}, scope = org, limit = 25) => `get_operator_settlement_reconciliation_page(
    ${[scope, ...cursor(after.batch, "settlementId"), ...cursor(after.exception, "exceptionId"), ...cursor(after.conflict, "paymentId"), limit].join(",")})`;
  const read = (actor, after, scope) => command(actor, functionCall(after, scope), "aal1");
  const legacy = command(admin, `get_settlement_reconciliation_workspace(${org})`, "aal1");
  const before = state();
  const first = read(admin);
  const anchors = { batch: first.settlements.items.at(-1), exception: first.exceptions.items.at(-1), conflict: first.conflicts.items.at(-1) };
  const second = read(admin, anchors);
  for (const [lane, total, selected] of [["settlements", 29, 4], ["exceptions", 28, 3], ["conflicts", 27, 2]]) {
    assert.deepEqual([first[lane].total, second[lane].total], [total, total]);
    assert.deepEqual([first[lane].items.length, second[lane].items.length], [25, selected]);
    assert.deepEqual([first[lane].hasMore, second[lane].hasMore], [true, false]);
  }
  assert.equal(first.settlements.pendingTotal, 29);
  assert.equal(second.settlements.items.find(({ settlementId }) => settlementId === settlement).reconciliationStatus, "unreconciled");
  assert.equal(second.exceptions.items.some(({ exceptionId }) => exceptionId === stillOpen), true);
  assert.equal(second.exceptions.items.some(({ actualMinor, status }) => actualMinor === 0 && status === "escalated"), true);
  assert.equal(anchors.batch.settlementId, exactId(31, 3));
  assert.equal(anchors.exception.exceptionId, exactId(32, 3));
  assert.equal(anchors.conflict.paymentId, exactId(33, 25));
  for (const [lane, field, oldKey] of [["settlements", "settlementId", "batches"], ["exceptions", "exceptionId", "exceptions"],
    ["conflicts", "paymentId", "paymentAllocationConflicts"]]) {
    assert.deepEqual([...first[lane].items, ...second[lane].items].map((row) => row[field]), legacy[oldKey].map((row) => row[field]));
  }
  assert.deepEqual(second.conflicts.items.map(({ amountMinor, isBookedCash }) => [amountMinor, isBookedCash]), [[1026, false], [1027, false]]);

  assert.equal(first.settlements.items.every(({ canReadResolutionHistory }) => canReadResolutionHistory), true);
  assert.equal(read(predecessor).settlements.items.every(({ canReadResolutionHistory }) => !canReadResolutionHistory), true);
  assert.equal(read(predecessor).conflicts.total, count);
  const wrongProperty = read(successor, { conflict: anchors.conflict });
  assert.equal(wrongProperty.conflicts.total, 0);
  assert.equal(wrongProperty.conflicts.invalidCursor, true);
  assert.deepEqual(wrongProperty.conflicts.items, []);
  assert.throws(() => read(resident), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => sql(`set role anon; select public.${functionCall()};`), /permission denied/);
  assert.throws(() => command(admin, functionCall({}, org, 51)), /INVALID_SETTLEMENT_RECONCILIATION_LIMIT/);
  assert.throws(() => actor(admin, `set crecy.active_organization_id=${otherOrg}; select public.${functionCall()};`, "aal1"),
    /ORGANIZATION_SCOPE_DENIED/);
  const foreign = read(admin, anchors, otherOrg);
  assert.equal(Object.values(foreign).every(({ total, invalidCursor, items }) => total === 0 && invalidCursor && items.length === 0), true);
  assert.equal(state(), before);

  // The existing resolver closes the exact anchor and still requires a separate payout reconciliation.
  const closed = command(admin, `resolve_reconciliation_exception(${org},${quote(anchors.exception.exceptionId)},
    'waived','Synthetic terminal page boundary',${quote(randomUUID())})`);
  assert.equal(closed.batchCleared, true);
  const expired = read(admin, anchors);
  assert.deepEqual(expired.settlements, second.settlements);
  assert.deepEqual(expired.conflicts, second.conflicts);
  assert.deepEqual(expired.exceptions, { total: 27, invalidCursor: true, hasMore: false, items: [] });
  const fresh = read(admin);
  assert.equal(fresh.settlements.items.find(({ settlementId }) => settlementId === anchors.batch.settlementId).reconciliationStatus, "unreconciled");
  console.log(JSON.stringify({ postgres, migrations, unixSocketOnly: true, laneTotals: [29, 28, 27], timestampTies: true,
    legacyExactScopedOrder: true, deduplicatedProviderReview: true, exactScopedHistoryLinks: true, readbackUnchanged: true,
    staleExceptionCursorIsolated: true, payoutRemainsUnreconciled: true }));
});
