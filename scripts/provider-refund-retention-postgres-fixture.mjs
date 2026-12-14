import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";

const asJson = (value) => `${quote(JSON.stringify(value))}::jsonb`;

export function seedSyntheticRefundPayment({ sql, org, resident, episode, book, property, today }) {
  const service = (call) => JSON.parse(sql(`set role service_role; select public.${call};`));
  const namespace = `RefundRetention${randomUUID().replaceAll("-", "")}`;
  const account = `acct_${namespace}`;
  const intent = `pi_${namespace}`;
  const providerCharge = `ch_${namespace}`;
  const publicReference = `PAY-${namespace}`;
  const [paymentId, attemptId, connectionId] = Array.from({ length: 3 }, randomUUID);
  const payment = quote(paymentId);
  const tenancy = quote(episode.tenancyId);
  const generated = service(`generate_recurring_charges(${quote(today)},array[${quote(episode.chargeScheduleId)}]::uuid[],${quote(randomUUID())})`);
  assert.equal(generated.generatedCount, 1);
  const allocations = [{ chargeId: generated.chargeIds[0], amountMinor: 10000 }];

  // Synthetic already-submitted provider facts. The ordinary event processor posts the original receipt and journal.
  sql(`insert into public.provider_connections(id,organization_id,operating_entity_id,provider_code,provider_account_id,
      account_configuration,dashboard_access,fees_payer,losses_collector,status,capabilities,charges_enabled)
    select ${quote(connectionId)},${org},p.operating_entity_id,'stripe',${quote(account)},'standard','full','connected_account',
      'stripe','enabled','{"card_payments":"active"}',true from public.properties p where p.id=${property} and p.organization_id=${org};
    insert into public.payments(id,organization_id,operating_entity_id,accounting_book_id,receivable_account_id,tenancy_id,
      public_reference,payment_source,amount_minor,currency_code,status,created_by)
    select ${payment},t.organization_id,p.operating_entity_id,${book},t.receivable_account_id,t.id,
      ${quote(publicReference)},'provider',10000,'USD','pending',${quote(resident.id)}
    from public.tenancies t join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
    where t.organization_id=${org} and t.id=${tenancy};
    insert into public.payment_attempts(id,organization_id,payment_id,provider_connection_id,method_code,provider_payment_intent_id,
      provider_event_account_id,provider_status,allocation_preference,idempotency_key,expires_at)
    values(${quote(attemptId)},${org},${payment},${quote(connectionId)},'card',${quote(intent)},${quote(account)},
      'open',${asJson(allocations)},${quote(randomUUID())},now()+interval '1 hour');`);
  const event = { organizationId: org.slice(1, -1), paymentId, paymentAttemptId: attemptId, paymentIntentId: intent,
    providerStatus: "succeeded", chargeId: providerCharge, amountMinor: 10000, currencyCode: "USD" };
  const digest = createHash("sha256").update(JSON.stringify(event)).digest("hex");
  const paymentEventId = `evt_${namespace}`;
  const paid = service(`process_stripe_webhook(${quote(paymentEventId)},${quote(account)},${quote(digest)},
    'payment_intent.succeeded',now(),false,${asJson(event)})`);
  assert.equal(paid.paymentStatus, "succeeded");
  assert.ok(paid.journalTransactionId && paid.receiptDocumentId);
  return { service, namespace, account, paymentId, paymentEventId, publicReference, paid };
}

export function prepareRefundRetentionFixture(psql, database) {
  const fixture = prepareMaintenancePostgresFixture(psql, database);
  const { sql, command, org, admin, predecessor } = fixture;
  const { service, namespace, paymentId, paid } = seedSyntheticRefundPayment(fixture);
  const payment = quote(paymentId);

  const version = sql(`select version from public.payments where organization_id=${org} and id=${payment};`);
  const request = (operationKey, amountMinor) =>
    `request_provider_refund(${payment},${amountMinor},'Synthetic refund retention proof','succeeded',${version},${quote(operationKey)})`;
  const create = (amountMinor) => {
    const key = randomUUID();
    const receipt = command(admin, request(key, amountMinor));
    assert.equal(receipt.refundStatus, "requested");
    return { key, receipt, amountMinor };
  };
  const requested = create(2500);
  const pending = create(1200);
  const terminal = create(600);
  const complete = (refund, providerRefundId, providerStatus, failureCode = null) => service(`complete_provider_refund(
    ${quote(refund.receipt.refundId)},${providerRefundId ? quote(providerRefundId) : "null"},${quote(providerStatus)},
    ${failureCode ? quote(failureCode) : "null"},null,now())`);
  const pendingProviderId = `re_${namespace}Pending`;
  pending.receipt = complete(pending, pendingProviderId, "pending");
  assert.equal(pending.receipt.refundStatus, "pending");
  assert.equal(complete(terminal, null, "failed", "fixture_decline").refundStatus, "failed");

  // The exact ages precede other suite fixtures. No wall-clock wait or provider request is used.
  const refundOps = [requested, pending, terminal];
  sql(`update private.idempotency_records set expires_at=entry.expired_at from (values
    ${refundOps.map(({ key }, index) => `(${quote(key)},'2000-01-0${index + 1}'::timestamptz)`).join(",")}
  ) as entry(operation_key,expired_at) where organization_id=${org} and idempotency_key=entry.operation_key;
    update public.payment_refunds set requested_at=now()-interval '2 days'
    where organization_id=${org} and payment_id=${payment};`);

  const ordinary = [
    { route: "OrdinaryFixture" },
    { type: "different_resource" },
    { resource: randomUUID() },
    { actorId: predecessor.id, actorScope: `user:${predecessor.id}` },
    { actorScope: "system:unrelated-fixture" },
    { organization: "null" },
  ].map((record) => ({ route: "RefundPayment", type: "payment_refund", resource: requested.receipt.refundId,
    actorId: admin.id, actorScope: `user:${admin.id}`, organization: org, ...record, key: randomUUID() }));
  sql(`insert into private.idempotency_records(organization_id,actor_user_id,actor_scope,route,idempotency_key,
    resource_type,resource_id,request_hash,expires_at) values ${ordinary.map((item) => `(
      ${item.organization},${quote(item.actorId)},${quote(item.actorScope)},${quote(item.route)},${quote(item.key)},
      ${quote(item.type)},${quote(item.resource)},'fixture','2000-01-04'::timestamptz)`).join(",")};`);

  const recordedKeys = [requested, pending, terminal, ...ordinary].map(({ key }) => quote(key)).join(",");
  const keysQuery = `select coalesce(jsonb_agg(idempotency_key order by idempotency_key),'[]'::jsonb) from private.idempotency_records
    where idempotency_key in (${recordedKeys});`;
  const original = () => JSON.parse(sql(`select jsonb_build_object(
    'journal',(select to_jsonb(j) from public.journal_transactions j where j.organization_id=${org} and j.id=${quote(paid.journalTransactionId)}),
    'receipt',(select to_jsonb(d) from public.documents d where d.organization_id=${org} and d.id=${quote(paid.receiptDocumentId)}));`));
  const financialState = () => JSON.parse(sql(`select jsonb_build_object(
    'payment',(select to_jsonb(p) from public.payments p where p.organization_id=${org} and p.id=${payment}),
    'refunds',(select jsonb_agg(to_jsonb(r) order by r.id) from public.payment_refunds r where r.organization_id=${org} and r.payment_id=${payment}),
    'journals',(select jsonb_agg(to_jsonb(j) order by j.id) from public.journal_transactions j where j.organization_id=${org}),
    'allocations',(select jsonb_agg(to_jsonb(a) order by a.id) from public.payment_allocations a where a.organization_id=${org} and a.payment_id=${payment}),
    'audits',(select jsonb_agg(to_jsonb(a) order by a.id) from audit.audit_events a where a.organization_id=${org}),
    'events',(select jsonb_agg(to_jsonb(e) order by e.id) from private.outbox_events e where e.organization_id=${org}));`));
  return { sql, command, service, org, admin, requested, pending, terminal, ordinary, keysQuery, request, complete,
    pendingProviderId, successProviderId: `re_${namespace}Success`, paymentId, original, financialState };
}

export function verifyRefundRetentionBefore(fixture) {
  const { sql, keysQuery, terminal, ordinary } = fixture;
  const keys = () => JSON.parse(sql(keysQuery));
  const before = keys();
  const [sweep, remaining] = sql(`begin; set local role service_role;
    select public.sweep_expired_operational_records(2); reset role; ${keysQuery} rollback;`).split("\n").map((line) => JSON.parse(line));
  assert.equal(sweep.purgedIdempotencyRecords, 2);
  assert.deepEqual(remaining, [terminal.key, ...ordinary.map(({ key }) => key)].sort());
  assert.deepEqual(keys(), before);
  return { rolledBackPurges: sweep.purgedIdempotencyRecords, originalMappingsRestored: true };
}

export function verifyRefundRetentionAfter(fixture) {
  const { sql, command, service, org, admin, requested, pending, terminal, ordinary, keysQuery, request, complete,
    pendingProviderId, successProviderId, original, financialState } = fixture;
  const keys = () => JSON.parse(sql(keysQuery));
  const sweep = (limit) => service(`sweep_expired_operational_records(${limit})`);
  const before = financialState();
  const originalRecords = original();
  const providerContext = ({ receipt }) => service(`get_provider_refund_context(${quote(receipt.refundId)},${quote(admin.id)})`);
  const contexts = [providerContext(requested), providerContext(pending)];
  assert.equal(contexts[0].providerRefundId, null);
  assert.equal(contexts[1].providerRefundId, pendingProviderId);
  assert.equal(sweep(1).purgedIdempotencyRecords, 1);
  const afterFirstSweep = keys();
  assert.deepEqual(afterFirstSweep, [requested.key, pending.key, ...ordinary.map(({ key }) => key)].sort());
  assert.ok(!afterFirstSweep.includes(terminal.key));
  assert.ok(sweep(20).purgedIdempotencyRecords >= ordinary.length);
  assert.deepEqual(keys(), [requested.key, pending.key].sort());
  for (const operation of [requested, pending]) {
    assert.deepEqual(command(admin, request(operation.key, operation.amountMinor)), operation.receipt);
    assert.throws(() => command(admin, request(operation.key, operation.amountMinor + 1)), /IDEMPOTENCY_CONFLICT/);
  }
  assert.deepEqual([providerContext(requested), providerContext(pending)], contexts);
  assert.deepEqual(financialState(), before);

  const succeeded = complete(requested, successProviderId, "succeeded");
  assert.equal(succeeded.refundStatus, "succeeded");
  assert.equal(complete(requested, successProviderId, "succeeded").correctiveJournalTransactionId, succeeded.correctiveJournalTransactionId);
  assert.equal(complete(pending, pendingProviderId, "failed", "fixture_decline").refundStatus, "failed");
  const entries = JSON.parse(sql(`select jsonb_build_array(sum(debit_minor),sum(credit_minor)) from public.journal_entries
    where organization_id=${org} and journal_transaction_id=${quote(succeeded.correctiveJournalTransactionId)};`));
  assert.deepEqual(entries, [requested.amountMinor, requested.amountMinor]);
  const resolved = financialState();
  assert.equal(resolved.journals.length, before.journals.length + 1);
  assert.equal(resolved.refunds.length, before.refunds.length);
  assert.ok(sweep(20).purgedIdempotencyRecords >= 2);
  assert.deepEqual(keys(), []);
  assert.deepEqual(financialState(), resolved);
  assert.deepEqual(original(), originalRecords);
  return { preservedStates: ["requested", "pending"], ordinaryMappingsPurged: ordinary.length,
    sameKeySameRefund: true, changedRequestDenied: true, providerContextPreserved: true, noRetryEffects: true,
    terminalMappingsPurged: 3, balancedRefundMinor: requested.amountMinor, originalPostingPreserved: true };
}
