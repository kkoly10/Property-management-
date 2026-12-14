import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { quote } from "./maintenance-postgres-fixture.mjs";
import { prepareRefundRetentionFixture } from "./provider-refund-retention-postgres-fixture.mjs";

export function prepareRefundReconciliationFixture(psql, database) {
  const fixture = prepareRefundRetentionFixture(psql, database);
  const { admin, command, org, paymentId, request, sql } = fixture;
  const { tenancy_id: tenancyId, property_id: propertyId } = JSON.parse(sql(`select to_jsonb(t) from (
    select p.tenancy_id,t.property_id from public.payments p join public.tenancies t on t.organization_id=p.organization_id and t.id=p.tenancy_id
    where p.organization_id=${org} and p.id=${quote(paymentId)}) t;`));
  const accountant = { id: randomUUID(), email: `refund-reconcile-${randomUUID()}@fixture.example.invalid` };
  sql(`insert into auth.users(id,email,email_confirmed_at) values(${quote(accountant.id)},${quote(accountant.email)},now());`);
  const token = createHash("sha256").update(randomUUID()).digest("hex");
  const invite = command(admin, `invite_staff_member(${org},${quote(accountant.id)},${quote(accountant.email)},'accountant',
    array[${quote(propertyId)}]::uuid[],now(),null,false,'en-US',${quote(token)},${quote(token.slice(0, 10))},
    'Verify scoped refund review',${quote(randomUUID())})`);
  assert.equal(command(accountant, `accept_staff_invitation(${quote(token)})`).status, "active");
  const staffRefund = command(accountant, request(randomUUID(), 6300));
  assert.equal(staffRefund.refundStatus, "requested");
  const version = sql(`select version from public.organization_memberships where organization_id=${org} and id=${quote(invite.membershipId)};`);
  const revoke = `revoke_staff_membership(${quote(invite.membershipId)},${version},'End refund scope fixture assignment',${quote(randomUUID())})`;
  const date = sql(`select (clock_timestamp() at time zone p.time_zone)::date from public.properties p
    where p.organization_id=${org} and p.id=${quote(propertyId)};`);
  const handback = command(admin, `transition_tenancy_closeout(${org},${quote(tenancyId)},'record_return',0,${quote(date)},true,${quote(randomUUID())})`);
  assert.equal(handback.state, "returned");
  return { ...fixture, database, accountant, staffRefund, revoke };
}

function openSession(child) {
  let output = "";
  let error = "";
  let closed = false;
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { error += chunk; });
  child.on("close", () => { closed = true; });
  child.stdin.on("error", (failure) => { error += failure.message; });
  return {
    send(statement) { child.stdin.write(`${statement}\n`); },
    async awaitLine(pattern) {
      for (let iteration = 0; iteration < 240; iteration++) {
        const found = output.match(pattern);
        if (found) return found[1];
        if (closed) break;
        await pause(25);
      }
      throw new Error(`Missing ${pattern} from refund reconciliation session. ${output.slice(-300)} ${error.slice(-300)}`);
    },
    close() { if (!closed) child.stdin.end("rollback;\n\\q\n"); },
  };
}

async function verifyRevokeRace(connect, fixture, reconcile) {
  const { database, sql, admin, revoke } = fixture;
  const revoker = openSession(connect(database));
  const writer = openSession(connect(database));
  try {
    revoker.send(`begin; set local statement_timeout='12s'; set local role authenticated;
      set local request.jwt.claim.sub=${quote(admin.id)}; set local request.jwt.claim.aal='aal2';
      set local request.jwt.claims=${quote(JSON.stringify({ sub: admin.id, aal: "aal2" }))}; select 'PID:'||pg_backend_pid();`);
    writer.send("\\set ON_ERROR_STOP off\nbegin; set local statement_timeout='12s'; set local role service_role; select 'PID:'||pg_backend_pid();");
    const firstPid = Number(await revoker.awaitLine(/^PID:(\d+)$/m));
    const secondPid = Number(await writer.awaitLine(/^PID:(\d+)$/m));
    revoker.send(`select 'REVOKED:'||(public.${revoke}->>'status');`);
    assert.equal(await revoker.awaitLine(/^REVOKED:(\w+)$/m), "revoked");
    writer.send(`select public.${reconcile};\n\\echo RESULT :SQLSTATE`);
    let waited = false;
    for (let attempt = 0; attempt < 100 && !waited; attempt++) {
      waited = sql(`select ${firstPid}=any(pg_blocking_pids(${secondPid}));`) === "t";
      if (!waited) await pause(20);
    }
    assert.ok(waited, "The reconciliation must wait for the transaction revoking its actor.");
    revoker.send("commit;\n\\echo RESULT :SQLSTATE");
    assert.equal(await revoker.awaitLine(/^RESULT (\w+)$/m), "00000");
    assert.equal(await writer.awaitLine(/^RESULT (\w+)$/m), "42501");
    return true;
  } finally {
    writer.close();
    revoker.close();
  }
}

export async function verifyProviderRefundReconciliation(fixture, { connect } = {}) {
  const { admin, accountant, command, org, paymentId, pendingProviderId, successProviderId,
    requested, pending, terminal, staffRefund, service, revoke, sql, original, financialState } = fixture;
  const localPayment = quote(paymentId);
  const contextCall = ({ refundId }, who = admin, organization = org, payment = localPayment) =>
    `get_provider_refund_reconciliation_context(${organization},${payment},${quote(refundId)},${quote(who.id)})`;
  const context = (refund, who) => service(contextCall(refund, who));
  const originalPosting = original();
  const flags = (who) => command(who, `get_payment_refund_eligibility(${org},${localPayment})`);
  const available = flags(admin);
  assert.equal(available.canRefund, false);
  assert.equal(available.refundableMinor, 0);
  const refundableFlags = Object.fromEntries(available.refunds.map((refund) => [refund.refundId, refund.canCheckProviderStatus]));
  assert.deepEqual(refundableFlags, { [requested.receipt.refundId]: true, [pending.receipt.refundId]: true,
    [terminal.receipt.refundId]: false, [staffRefund.refundId]: false });
  const staffFlags = Object.fromEntries(flags(accountant).refunds.map((refund) => [refund.refundId, refund.canCheckProviderStatus]));
  assert.equal(staffFlags[staffRefund.refundId], true);
  assert.equal(staffFlags[requested.receipt.refundId], false);
  assert.throws(() => service(contextCall(staffRefund, admin)), /PROVIDER_REFUND_NOT_FOUND/);
  assert.throws(() => service(contextCall(requested.receipt, accountant)), /PROVIDER_REFUND_NOT_FOUND/);
  assert.throws(() => service(contextCall(requested.receipt, admin, quote(randomUUID()))), /PROVIDER_REFUND_NOT_FOUND/);
  assert.throws(() => service(contextCall(requested.receipt, admin, org, quote(randomUUID()))), /PROVIDER_REFUND_NOT_FOUND/);
  assert.throws(() => sql(`set role service_role; set crecy.active_organization_id=${quote(randomUUID())};
    select public.${contextCall(requested.receipt)};`), /PROVIDER_REFUND_RECONCILIATION_SCOPE_DENIED/);
  assert.throws(() => command(admin, contextCall(requested.receipt)), /permission denied/);

  const known = context(pending.receipt);
  const unknown = context(requested.receipt);
  const finished = context(terminal.receipt);
  assert.deepEqual(unknown, { organizationId: org.slice(1, -1), actorUserId: admin.id, paymentId,
    refundId: requested.receipt.refundId, refundStatus: "requested", amountMinor: 2500, currencyCode: "USD",
    providerAccountId: known.providerAccountId, providerChargeId: known.providerChargeId, providerRefundId: null });
  assert.match(known.providerAccountId, /^acct_RefundRetention/);
  assert.match(known.providerChargeId, /^ch_RefundRetention/);
  assert.equal(known.providerRefundId, pendingProviderId);
  assert.deepEqual(finished, { organizationId: org.slice(1, -1), actorUserId: admin.id, paymentId,
    refundId: terminal.receipt.refundId, refundStatus: "failed", paymentStatus: "succeeded", correctiveJournalTransactionId: null,
    failureCode: "fixture_decline" });

  const conflictingAttempt = `insert into public.payment_attempts(organization_id,payment_id,provider_connection_id,method_code,
    provider_payment_intent_id,provider_charge_id,provider_event_account_id,provider_status,allocation_preference,idempotency_key,expires_at,confirmed_at)
    select a.organization_id,a.payment_id,a.provider_connection_id,a.method_code,'pi_RefundReconcileConflict','ch_RefundReconcileConflict',
      a.provider_event_account_id,'succeeded',a.allocation_preference,${quote(randomUUID())},now()+interval '1 hour',now()
    from public.payment_attempts a where a.organization_id=${org} and a.payment_id=${localPayment} and a.provider_status='succeeded';`;
  assert.throws(() => sql(`begin; ${conflictingAttempt} set local role service_role; select public.${contextCall(requested.receipt)}; rollback;`),
    /REFUND_PROVIDER_BINDING_UNAVAILABLE/);
  assert.deepEqual(JSON.parse(sql(`begin; ${conflictingAttempt} set local role service_role;
    select public.${contextCall(terminal.receipt)}; rollback;`)), finished);

  const finalizeCall = ({ refundId }, { who = admin, account = known.providerAccountId, charge = known.providerChargeId,
    providerId = successProviderId, status = "succeeded" } = {}) => `reconcile_existing_provider_refund(
    ${org},${localPayment},${quote(refundId)},${quote(who.id)},${quote(account)},${quote(charge)},${quote(providerId)},
    ${quote(status)},null,null,now())`;
  const before = financialState();
  assert.throws(() => service(finalizeCall(requested.receipt, { account: "acct_Other" })), /PROVIDER_REFUND_BINDING_MISMATCH/);
  assert.throws(() => service(finalizeCall(requested.receipt, { charge: "ch_Other" })), /PROVIDER_REFUND_BINDING_MISMATCH/);
  assert.throws(() => service(finalizeCall(pending.receipt, { providerId: "re_Other" })), /PROVIDER_REFUND_MISMATCH/);
  assert.throws(() => command(admin, finalizeCall(requested.receipt)), /permission denied/);
  assert.deepEqual(financialState(), before);

  const pendingReplay = service(finalizeCall(pending.receipt, { providerId: pendingProviderId, status: "pending" }));
  assert.deepEqual(pendingReplay, pending.receipt);
  assert.deepEqual(financialState(), before);
  const scoped = context(staffRefund, accountant);
  assert.equal(scoped.amountMinor, 6300);
  const staffCompletion = finalizeCall(staffRefund, { who: accountant, providerId: "re_RevokedRefundFixture" });
  const lockWaitObserved = connect ? await verifyRevokeRace(connect, fixture, staffCompletion) : false;
  if (!connect) assert.equal(command(admin, revoke).status, "revoked");
  assert.throws(() => service(contextCall(staffRefund, accountant)), /PROVIDER_REFUND_RECONCILIATION_SCOPE_DENIED/);
  assert.throws(() => service(staffCompletion), /PROVIDER_REFUND_RECONCILIATION_SCOPE_DENIED/);
  const { audits, events, ...afterRevocation } = financialState();
  const { audits: beforeAudits, events: beforeEvents, ...beforeRevocation } = before;
  assert.deepEqual(afterRevocation, beforeRevocation);
  assert.deepEqual(audits.filter(({ action_code }) => action_code.startsWith("payment.refund")),
    beforeAudits.filter(({ action_code }) => action_code.startsWith("payment.refund")));
  assert.deepEqual(events.filter(({ event_type }) => event_type.startsWith("payment.refund")),
    beforeEvents.filter(({ event_type }) => event_type.startsWith("payment.refund")));

  const posted = service(finalizeCall(requested.receipt));
  assert.equal(posted.refundStatus, "succeeded");
  assert.equal(posted.paymentStatus, "partially_refunded");
  assert.equal(context(requested.receipt).correctiveJournalTransactionId, posted.correctiveJournalTransactionId);
  const entries = JSON.parse(sql(`select jsonb_build_array(sum(debit_minor),sum(credit_minor)) from public.journal_entries
    where organization_id=${org} and journal_transaction_id=${quote(posted.correctiveJournalTransactionId)};`));
  assert.deepEqual(entries, [2500, 2500]);
  const after = financialState();
  assert.equal(after.journals.length, before.journals.length + 1);
  assert.equal(after.refunds.length, before.refunds.length);
  assert.equal(service(finalizeCall(requested.receipt)).correctiveJournalTransactionId, posted.correctiveJournalTransactionId);
  const providerEvent = { organizationId: org.slice(1, -1), paymentId, refundId: requested.receipt.refundId,
    providerRefundId: successProviderId, providerStatus: "succeeded", amountMinor: 2500, currencyCode: "USD" };
  const eventDigest = createHash("sha256").update(JSON.stringify(providerEvent)).digest("hex");
  const eventId = quote(`evt_RefundReconcile${randomUUID().replaceAll("-", "")}`);
  const webhook = `process_stripe_refund_webhook(${eventId},${quote(known.providerAccountId)},${quote(eventDigest)},
    'refund.updated',now(),false,${quote(JSON.stringify(providerEvent))}::jsonb)`;
  assert.equal(service(webhook).outcome, "ignored");
  assert.deepEqual(financialState(), after);
  assert.deepEqual(original(), originalPosting);
  return { exactScopeAndProviderBinding: true, conflictingAttemptDenied: true, terminalContextPreserved: true,
    fullReservationRecoveryAvailable: true, samePendingAndPostedReplayed: true, handbackPreserved: true,
    lockWaitObserved, revokedStaffDenied: true, subsequentProviderEventPreservedPosting: true,
    soleCorrectiveJournalBalancedMinor: 2500, originalPostingPreserved: true };
}
