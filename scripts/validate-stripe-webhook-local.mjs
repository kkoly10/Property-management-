import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseEnv } from "node:util";
import Stripe from "stripe";

const [statusFile, portText = "3233"] = process.argv.slice(2);
const port = Number(portText);
if (!statusFile || !/^\d+$/.test(portText) || !Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error("Use: node scripts/validate-stripe-webhook-local.mjs <disposable Supabase status.json> [app-port]");
}
const statusPath = resolve(statusFile);
const status = JSON.parse(readFileSync(statusPath, "utf8"));
const connection = status.env ?? status;
const api = new URL(connection.API_URL);
const db = new URL(connection.DB_URL);
const appOrigin = `http://127.0.0.1:${port}`;
assert.ok(api.protocol === "http:" && api.hostname === "127.0.0.1" && api.port && api.pathname === "/"
  && !api.username && !api.password && !api.search && !api.hash
  && db.protocol === "postgresql:" && db.hostname === "127.0.0.1" && db.port && db.pathname === "/postgres"
  && !db.search && !db.hash && appOrigin !== api.origin && port !== Number(db.port),
"Qualification requires separate loopback app, Supabase API, and PostgreSQL endpoints.");

const root = resolve(import.meta.dirname, "..");
const next = resolve(root, "node_modules/next/dist/bin/next");
const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
const localEnv = Object.fromEntries(["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "LD_LIBRARY_PATH"]
  .filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]]));
const sqlValue = (value) => `'${String(value).replaceAll("'", "''")}'`;
const sqlArgs = (values) => values.map(sqlValue).join(",");
const token = () => randomBytes(16).toString("hex");
const rentKey = `sk_test_LocalMode${token()}`;
const billingKey = `rk_test_LocalMode${token()}`;
const connectSecret = `whsec_${token()}`;
const billingSecret = `whsec_${token()}`;
const billingAccount = `acct_LocalBilling${token()}`;
const rentAccount = `acct_LocalRent${token()}`;
const connectedAccount = `acct_LocalOperator${token()}`;
const priceId = `price_LocalGrowth${token()}`;
const connectRoute = "/api/internal/providers/stripe/webhook";
const billingRoute = "/api/internal/providers/stripe-billing/webhook";
const fixtureDirectory = mkdtempSync(resolve(tmpdir(), "crecy-stripe-webhook-"));
const fixturePath = resolve(fixtureDirectory, "fixture.env");
const guardPath = resolve(fixtureDirectory, "loopback.cjs");
const fontResponsesPath = resolve(fixtureDirectory, "fonts.cjs");
const appLogPath = resolve(fixtureDirectory, "app.log");

function execute(executable, args, options = {}) {
  const result = spawnSync(executable, args, {
    cwd: root, env: localEnv, encoding: "utf8", timeout: 45_000, maxBuffer: 4 * 1024 * 1024, ...options,
  });
  if (result.status !== 0) {
    const detail = [result.error?.message, result.stdout, result.stderr].filter(Boolean).join("\n");
    throw new Error(`${executable} failed. ${detail.slice(-3000)}`);
  }
  return result.stdout.trim();
}

const query = (statement) => execute(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", db.href, "-f", "-"], { input: statement });
const service = (expression) => JSON.parse(query(`set role service_role; select to_jsonb(public.${expression});`));
const userCommand = (actor, expression) => JSON.parse(query(`set role authenticated;
  set request.jwt.claim.sub=${sqlValue(actor)}; select public.${expression};`));

// Apply this in the Next process and its Node workers. It intercepts both HTTP and HTTPS at the
// socket layer so a route change cannot reach a provider through the real SDK. No proxy or provider
// credentials are inherited, and all endpoint signing material is generated per run.
const loopbackGuard = `
const net = require('node:net');
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const [target, second] = Array.isArray(args[0]) ? args[0] : args;
  const host = typeof target === 'number' && typeof second === 'string' ? second : target?.host ?? target?.hostname;
  if (host != null && !['127.0.0.1', '::1', '::ffff:127.0.0.1', 'localhost'].includes(host)) {
    throw new Error('Non-loopback network access is disabled for the synthetic webhook app.');
  }
  return connect.apply(this, args);
};
`;

function openBankAttempt({ resident, org, tenancyId, provider, amount, allocation }) {
  const allocations = JSON.stringify(allocation);
  const intentId = `pi_Local${token()}`;
  const sessionId = `cs_test_Local${token()}`;
  const key = randomUUID();
  const returnUrl = "https://crecyliving.com/payments/new?payment=returned";
  const prepared = userCommand(resident, `prepare_resident_payment_session(${sqlArgs([
    tenancyId, amount, "USD", allocations, "bank", returnUrl, key,
  ])})`);
  service(`complete_resident_payment_session(${sqlArgs([
    resident, org, prepared.paymentId, prepared.paymentAttemptId, tenancyId, amount, "USD", allocations, "bank", returnUrl,
    provider, connectedAccount, sessionId, intentId, "open", `https://checkout.stripe.com/c/pay/${sessionId}`,
  ])},now()+interval '30 minutes',${sqlValue(key)})`);
  return { intentId, sessionId, ...prepared };
}

function paymentFixture(fixture) {
  const org = fixture.E2E_ORG_ID;
  const tenancyId = fixture.E2E_PAYMENT_TENANCY_ID;
  const owner = query(`select id from auth.users where email=${sqlValue(fixture.E2E_EMAIL)};`);
  const resident = query(`select id from auth.users where email=${sqlValue(fixture.E2E_RESIDENT_EMAIL)};`);
  const unrelated = query(`select id from auth.users where email=${sqlValue(fixture.E2E_OWNER_EMAIL)};`);
  const entity = query(`select b.operating_entity_id from public.tenancies t
    join public.receivable_accounts a on a.id=t.receivable_account_id
    join public.accounting_books b on b.id=a.accounting_book_id
    where t.organization_id=${sqlValue(org)} and t.id=${sqlValue(tenancyId)};`);
  const charge = query(`select id from public.charges where organization_id=${sqlValue(org)}
    and tenancy_id=${sqlValue(tenancyId)} and status='open' order by due_date desc,id limit 1;`);
  assert.ok(owner && resident && unrelated && entity && charge, "The synthetic finance seed is incomplete.");

  const provider = randomUUID();
  query(`insert into public.provider_connections(id,organization_id,operating_entity_id,provider_code,provider_account_id,
    account_configuration,dashboard_access,fees_payer,losses_collector,status,capabilities,charges_enabled,payouts_enabled)
    values(${sqlArgs([provider, org, entity, "stripe", connectedAccount])},'standard','full','connected_account','stripe','enabled',
      '{"us_bank_account_ach_payments":"active","card_payments":"active"}',true,true);`);
  const matchingTenancy = userCommand(resident, "get_resident_payment_session_options()").tenancies
    .find((item) => item.tenancyId === tenancyId);
  assert.ok(matchingTenancy?.availableMethods.includes("bank"));
  const amount = matchingTenancy.charges.find((item) => item.chargeId === charge)?.remainingMinor;
  assert.ok(Number.isSafeInteger(amount) && amount > 0);
  const context = { org, owner, resident, unrelated, tenancyId, provider, charge, amount, allocation: [{ chargeId: charge, amountMinor: amount }] };
  return { ...context, ...openBankAttempt(context) };
}

function billingFixture({ org, owner }) {
  const attempt = service(`prepare_platform_billing_checkout(${sqlArgs([
    owner, "aal2", org, billingAccount, "US", "growth", "month", priceId,
  ])})`);
  const sessionId = `cs_test_LocalBilling${token()}`;
  const args = sqlArgs([attempt.attemptId, billingAccount, sessionId]);
  assert.equal(service(`record_platform_billing_checkout(${args},false)`), true);
  return { attemptId: attempt.attemptId, sessionId };
}

function event(type, data, eventScope = {}) {
  return { id: `evt_Local${token()}`, object: "event", created: Math.floor(Date.now() / 1000),
    livemode: false, api_version: stripe.getApiField("version"), pending_webhooks: 1,
    request: { id: null, idempotency_key: null }, type, data: { object: data }, ...eventScope };
}

const stripe = new Stripe(rentKey);
async function post(route, payload, secret, options = {}) {
  const signature = secret === null ? null : stripe.webhooks.generateTestHeaderString({
    payload: options.signBody ?? payload, secret, timestamp: options.timestamp,
  });
  const response = await fetch(`${appOrigin}${route}`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000), body: payload,
    headers: { "content-type": "application/json", ...(signature ? { "stripe-signature": signature } : {}) },
  });
  const body = await response.json();
  return { status: response.status, body };
}

function rentMetadata(org, attempt) {
  return { crecy_organization_id: org, crecy_payment_id: attempt.paymentId, crecy_payment_attempt_id: attempt.paymentAttemptId };
}

async function verifyAdmission({ payment, billing }) {
  const { org, provider, intentId, amount, paymentId, paymentAttemptId } = payment;
  const connect = event("payment_intent.processing", {
    id: intentId, object: "payment_intent", amount, amount_received: 0, currency: "usd", status: "processing",
    metadata: rentMetadata(org, payment),
  }, { account: connectedAccount });
  const expired = event("checkout.session.expired", {
    id: billing.sessionId, object: "checkout.session", mode: "subscription", status: "expired", livemode: false,
    client_reference_id: billing.attemptId,
    metadata: { crecy_billing_scope: "crecy_platform_saas", crecy_billing_attempt_id: billing.attemptId },
  });
  const payload = JSON.stringify(connect);
  const billingPayload = JSON.stringify(expired);
  const eventIds = sqlArgs([connect.id, expired.id]);
  async function expectCode(body, signingSecret, code, options) {
    const result = await post(connectRoute, body, signingSecret, options);
    assert.equal(result.status, 400, JSON.stringify(result.body));
    assert.equal(result.body.code, code);
  }

  await expectCode(payload, null, "SIGNATURE_REQUIRED");
  await expectCode(payload + "\n", connectSecret, "INVALID_SIGNATURE", { signBody: payload });
  await expectCode(payload, connectSecret, "INVALID_SIGNATURE", { timestamp: connect.created - 600 });
  await expectCode(billingPayload, billingSecret, "INVALID_SIGNATURE");
  await expectCode(billingPayload, connectSecret, "CONNECTED_ACCOUNT_REQUIRED");
  assert.deepEqual(await post(billingRoute, payload, connectSecret), { status: 400, body: { error: "Invalid Stripe signature." } });
  assert.deepEqual(await post(billingRoute, payload, billingSecret),
    { status: 400, body: { error: "Unexpected Stripe billing event scope." } });
  assert.deepEqual(await post(connectRoute, JSON.stringify({ ...connect, livemode: true }), connectSecret),
    { status: 200, body: { outcome: "ignored" } });
  assert.equal(query(`select count(*) from private.provider_webhook_events where provider_event_id in (${eventIds});`), "0");
  assert.equal(query(`select status from private.platform_billing_attempts where id=${sqlValue(billing.attemptId)};`), "open");

  const deliveries = await Promise.all([post(connectRoute, payload, connectSecret), post(connectRoute, payload, connectSecret)]);
  for (const response of deliveries) assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(deliveries.map((response) => response.body.outcome).sort(), ["duplicate", "processed"]);
  const processed = deliveries.find((response) => response.body.outcome === "processed");
  assert.deepEqual(processed.body, { outcome: "processed", eventId: connect.id, paymentId, paymentStatus: "pending" });
  const sha = createHash("sha256").update(payload).digest("hex");
  assert.equal(query(`select count(*) from private.provider_webhook_events where provider_event_id=${sqlValue(connect.id)}
    and provider_connection_id=${sqlValue(provider)} and organization_id=${sqlValue(org)} and provider_account_id=${sqlValue(connectedAccount)}
    and payload_sha256=${sqlValue(sha)} and processing_state='processed' and attempts=1 and not livemode;`), "1");
  await expectCode(payload + "\n", connectSecret, "EVENT_REPLAY_MISMATCH");

  assert.deepEqual(await post(billingRoute, billingPayload, billingSecret), { status: 200, body: { received: true } });
  assert.deepEqual(await post(billingRoute, billingPayload, billingSecret), { status: 200, body: { received: true } });
  const evidence = JSON.parse(query(`select jsonb_build_object(
    'connectInboxRows',(select count(*) from private.provider_webhook_events where provider_event_id in (${eventIds})),
    'originalBodyDigestRetained',(select count(*) from private.provider_webhook_events where provider_event_id=${sqlValue(connect.id)}
      and payload_sha256=${sqlValue(sha)} and processing_state='dead_letter' and last_error_code='EVENT_REPLAY_MISMATCH'),
    'paymentStillPending',(select count(*) from public.payments where id=${sqlValue(paymentId)} and status='pending'
      and journal_transaction_id is null and receipt_document_id is null),
    'paymentAttemptProcessing',(select count(*) from public.payment_attempts where id=${sqlValue(paymentAttemptId)}
      and provider_status='processing'),
    'paymentAudits',(select count(*) from audit.audit_events where resource_id=${sqlValue(paymentId)} and action_code='payment.processing'),
    'paymentEvents',(select count(*) from private.outbox_events where aggregate_id=${sqlValue(paymentId)} and event_type='payment.processing'),
    'paymentAllocations',(select count(*) from public.payment_allocations where payment_id=${sqlValue(paymentId)}),
    'billingCheckoutExpired',(select count(*) from private.platform_billing_attempts where id=${sqlValue(billing.attemptId)}
      and stripe_account_id=${sqlValue(billingAccount)} and stripe_checkout_session_id=${sqlValue(billing.sessionId)} and status='expired')
  );`));
  assert.deepEqual(evidence, { connectInboxRows: 1, originalBodyDigestRetained: 1, paymentStillPending: 1,
    paymentAttemptProcessing: 1, paymentAudits: 1, paymentEvents: 1, paymentAllocations: 0, billingCheckoutExpired: 1 });
  return evidence;
}

async function verifyRecovery(original) {
  const { org, owner, resident, unrelated, tenancyId, provider, charge, amount, allocation, intentId, sessionId, paymentId, paymentAttemptId } = original;
  const send = (stripeEvent) => post(connectRoute, JSON.stringify(stripeEvent), connectSecret);
  const connectEvent = (type, object) => event(type, object, { account: connectedAccount });
  async function expectEvent(stripeEvent, expected) {
    const response = await send(stripeEvent);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.eventId, stripeEvent.id);
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(response.body[key], value, key);
    return response.body;
  }
  const available = () => userCommand(resident, "get_resident_payment_session_options()").tenancies
    .find((item) => item.tenancyId === tenancyId)?.charges.find((item) => item.chargeId === charge)?.remainingMinor ?? 0;
  const paymentState = (id) => JSON.parse(query(`select jsonb_build_object(
    'status',status,'receipt',receipt_document_id,'journal',journal_transaction_id,
    'allocations',(select count(*) from public.payment_allocations where payment_id=p.id)
    ) from public.payments p where p.id=${sqlValue(id)} and p.organization_id=${sqlValue(org)};`));
  const postings = (journal) => JSON.parse(query(`select jsonb_object_agg(a.account_code,e.debit_minor-e.credit_minor)
    from public.journal_entries e join public.ledger_accounts a on a.organization_id=e.organization_id and a.id=e.ledger_account_id
    where e.journal_transaction_id=${sqlValue(journal)} and e.organization_id=${sqlValue(org)};`));
  const snapshotJournal = (id) => query(`select jsonb_build_object('journal',to_jsonb(j),'entries',
    (select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e where e.journal_transaction_id=j.id))
    from public.journal_transactions j where j.id=${sqlValue(id)} and j.organization_id=${sqlValue(org)};`);
  const retryDetails = (actor) => userCommand(actor, `get_resident_payment_retry_context(${sqlValue(paymentId)})`);
  const reviewQueue = (actor) => userCommand(actor, `get_settlement_reconciliation_workspace(${sqlValue(org)})`).paymentAllocationConflicts;

  const softFailure = connectEvent("payment_intent.payment_failed", {
    id: intentId, object: "payment_intent", amount, amount_received: 0, currency: "usd", status: "requires_payment_method",
    last_payment_error: { code: "payment_method_insufficient_funds" }, metadata: rentMetadata(org, original),
  });
  await expectEvent(softFailure, { outcome: "processed", paymentId, paymentStatus: "pending", attemptStatus: "processing" });
  assert.equal(available(), 0);
  assert.throws(() => retryDetails(resident), /PAYMENT_NOT_RETRYABLE/);
  assert.deepEqual(paymentState(paymentId), { status: "pending", receipt: null, journal: null, allocations: 0 });

  const terminalFailure = connectEvent("checkout.session.async_payment_failed", {
    id: sessionId, object: "checkout.session", mode: "payment", status: "complete", payment_status: "unpaid",
    payment_intent: intentId, amount_total: amount, currency: "usd", metadata: rentMetadata(org, original),
  });
  await expectEvent(terminalFailure, { outcome: "processed", paymentId, paymentStatus: "failed", attemptStatus: "failed" });
  await expectEvent(terminalFailure, { outcome: "duplicate" });
  await expectEvent({ ...terminalFailure, id: `evt_Local${token()}` }, { outcome: "ignored", paymentId, paymentStatus: "failed" });
  assert.equal(available(), amount);
  assert.deepEqual(paymentState(paymentId), { status: "failed", receipt: null, journal: null, allocations: 0 });
  const details = retryDetails(resident);
  assert.deepEqual(details.allocations, allocation);
  assert.equal(details.paymentId, paymentId);
  assert.equal(details.tenancyId, tenancyId);
  assert.equal(details.amountMinor, amount);
  assert.equal(details.method, "bank");
  assert.equal(details.failureCode, "payment_method_insufficient_funds");
  assert.ok(Number.isFinite(Date.parse(details.failedAt)));
  assert.throws(() => retryDetails(unrelated), /PAYMENT_NOT_RETRYABLE/);
  const { attempts } = userCommand(owner, `get_payment_attempt_history(${sqlArgs([org, paymentId])})`);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].attemptId, paymentAttemptId);
  assert.equal(attempts[0].providerStatus, "failed");
  assert.equal(attempts[0].failureCode, details.failureCode);
  assert.ok(!JSON.stringify(attempts).includes(intentId) && !JSON.stringify(attempts).includes(sessionId));
  assert.equal(query(`select count(*) from audit.audit_events where resource_id=${sqlValue(paymentId)} and action_code='payment.failed';`), "1");
  assert.equal(query(`select count(*) from private.outbox_events where aggregate_id=${sqlValue(paymentId)} and event_type='payment.failed';`), "1");

  const retry = openBankAttempt(original);
  assert.notEqual(retry.paymentId, paymentId);
  assert.notEqual(retry.paymentAttemptId, paymentAttemptId);
  assert.equal(available(), 0);
  const successEvent = (attempt, providerCharge) => connectEvent("payment_intent.succeeded", {
    id: attempt.intentId, object: "payment_intent", amount, amount_received: amount, currency: "usd", status: "succeeded",
    latest_charge: providerCharge, metadata: rentMetadata(org, attempt),
  });
  const originalProviderCharge = `ch_Local${token()}`;
  const lateSuccess = successEvent(original, originalProviderCharge);
  const confirmed = await expectEvent(lateSuccess, { outcome: "processed", paymentId, paymentStatus: "succeeded", appliedMinor: 0, unappliedMinor: amount });
  await expectEvent(lateSuccess, { outcome: "duplicate" });
  const originalBeforeReturn = paymentState(paymentId);
  assert.deepEqual(originalBeforeReturn, { status: "succeeded", receipt: confirmed.receiptDocumentId, journal: confirmed.journalTransactionId, allocations: 0 });
  assert.deepEqual(postings(confirmed.journalTransactionId), { 1030: amount, 2010: -amount });
  const residentReceipt = userCommand(resident, `get_payment_receipt(${sqlValue(confirmed.receiptDocumentId)})`);
  assert.equal(residentReceipt.unappliedMinor, amount);
  assert.deepEqual(residentReceipt.allocations, []);
  assert.throws(() => userCommand(unrelated, `get_payment_receipt(${sqlValue(confirmed.receiptDocumentId)})`), /RECEIPT_NOT_FOUND/);
  assert.deepEqual(reviewQueue(owner).map(({ paymentId: id, amountMinor, isBookedCash }) => [id, amountMinor, isBookedCash]),
    [[paymentId, amount, true]]);
  assert.throws(() => reviewQueue(unrelated), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => retryDetails(resident), /PAYMENT_NOT_RETRYABLE/);

  const retrySuccess = await expectEvent(successEvent(retry, `ch_Local${token()}`), {
    outcome: "processed", paymentId: retry.paymentId, paymentStatus: "succeeded", appliedMinor: amount, unappliedMinor: 0,
  });
  assert.deepEqual(postings(retrySuccess.journalTransactionId), { 1030: amount, 1100: -amount });
  const originalJournal = snapshotJournal(confirmed.journalTransactionId);
  const retryJournal = snapshotJournal(retrySuccess.journalTransactionId);
  const bankReturn = connectEvent("charge.dispute.closed", {
    id: `du_Local${token()}`, object: "dispute", payment_intent: intentId, charge: originalProviderCharge,
    amount, currency: "usd", status: "lost", reason: "insufficient_funds",
  });
  const returned = await expectEvent(bankReturn, { outcome: "processed", paymentId, paymentStatus: "returned", disputeKind: "return", disputeStatus: "lost" });
  await expectEvent(bankReturn, { outcome: "duplicate" });
  const stale = await send({ ...lateSuccess, id: `evt_Local${token()}` });
  assert.equal(stale.status, 400);
  assert.equal(stale.body.code, "PAYMENT_TERMINAL_STATE");
  assert.deepEqual(paymentState(paymentId), { ...originalBeforeReturn, status: "returned" });
  assert.deepEqual(paymentState(retry.paymentId), {
    status: "succeeded", receipt: retrySuccess.receiptDocumentId, journal: retrySuccess.journalTransactionId, allocations: 1,
  });
  assert.deepEqual(postings(returned.reversalJournalTransactionId), { 1030: -amount, 2010: amount });
  const returnedReceipt = userCommand(resident, `get_payment_receipt(${sqlValue(confirmed.receiptDocumentId)})`);
  assert.equal(returnedReceipt.status, "returned");
  assert.equal(returnedReceipt.unappliedMinor, 0);
  assert.deepEqual(returnedReceipt.allocations, []);
  assert.equal(snapshotJournal(confirmed.journalTransactionId), originalJournal);
  assert.equal(snapshotJournal(retrySuccess.journalTransactionId), retryJournal);
  assert.equal(available(), 0);
  assert.deepEqual(reviewQueue(owner), []);
  assert.equal(query(`select count(*) from public.charges c join public.payment_allocations a on a.charge_id=c.id
    where c.id=${sqlValue(charge)} and c.status='paid' and a.payment_id=${sqlValue(retry.paymentId)}
      and a.reversed_at is null and a.amount_minor=${amount};`), "1");
  assert.equal(query(`select count(*) from public.payment_attempts where id=${sqlValue(paymentAttemptId)}
    and provider_connection_id=${sqlValue(provider)} and provider_event_account_id=${sqlValue(connectedAccount)}
    and provider_payment_intent_id=${sqlValue(intentId)} and provider_charge_id=${sqlValue(originalProviderCharge)};`), "1");
  return { fullReservationReleasedMinor: amount, exactRetryChargePaidMinor: amount, lateSuccessBookedUnappliedMinor: amount,
    returnedUnappliedMinor: amount, scopesVerified: true, preConfirmationReceipts: 0, unchangedOriginalJournals: 2 };
}

let app;
const appRunning = () => app?.exitCode === null && app.signalCode === null;
try {
  writeFileSync(guardPath, loopbackGuard, { mode: 0o600 });
  // The HTTP fixture does not request font assets. Keep the regular layout import while allowing
  // the application build to complete on a machine with no external network access.
  const fontResponses = {
    "https://fonts.googleapis.com/css2?family=Inter:wght@100..900&display=swap":
      "/* latin */ @font-face { font-family: 'Inter'; font-style: normal; font-weight: 100 900; src: local('Arial'); }",
  };
  writeFileSync(fontResponsesPath, `module.exports = ${JSON.stringify(fontResponses)};\n`, { mode: 0o600 });
  const seedEnv = { ...localEnv, ...(process.env.CRECY_TEST_POSTGRES_BIN ? { CRECY_TEST_POSTGRES_BIN: process.env.CRECY_TEST_POSTGRES_BIN } : {}) };
  execute(process.execPath, [resolve(root, "scripts/seed-local-connected-fixtures.mjs"), statusPath, fixturePath], { env: seedEnv });
  const fixture = parseEnv(readFileSync(fixturePath, "utf8"));
  assert.equal(fixture.NEXT_PUBLIC_SUPABASE_URL, api.origin);
  const payment = paymentFixture(fixture);
  const billing = billingFixture(payment);
  const env = { ...localEnv, NEXT_TELEMETRY_DISABLED: "1", CRECY_DEPLOYMENT_ENV: "test", NEXT_PUBLIC_SITE_URL: appOrigin,
    NEXT_PUBLIC_SUPABASE_URL: api.origin, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: fixture.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    SUPABASE_SECRET_KEY: fixture.SUPABASE_SECRET_KEY, STRIPE_SECRET_KEY: rentKey, STRIPE_WEBHOOK_SECRET: connectSecret,
    CRECY_RENT_STRIPE_ACCOUNT_ID: rentAccount, CRECY_SAAS_BILLING_MODE: "sandbox", CRECY_SAAS_STRIPE_SECRET_KEY: billingKey,
    CRECY_SAAS_STRIPE_WEBHOOK_SECRET: billingSecret, CRECY_SAAS_STRIPE_ACCOUNT_ID: billingAccount,
    CRECY_SAAS_SANDBOX_SUPABASE_URL: api.origin, CRECY_SAAS_STRIPE_PORTAL_CONFIGURATION: `bpc_Local${token()}`,
    CRECY_SAAS_STRIPE_PRICE_IDS: JSON.stringify({ "US.growth.month": priceId }), NODE_OPTIONS: `--require ${guardPath}`,
    NEXT_FONT_GOOGLE_MOCKED_RESPONSES: fontResponsesPath };
  execute(process.execPath, [next, "build"], { env, timeout: 300_000 });
  const log = openSync(appLogPath, "w", 0o600);
  try {
    app = spawn(process.execPath, [next, "start", "--hostname", "127.0.0.1", "--port", String(port)], {
      cwd: root, env, stdio: ["ignore", log, log],
    });
  } finally { closeSync(log); }

  let ready = false;
  for (let attempt = 0; attempt < 100 && appRunning(); attempt += 1) {
    try {
      ready = (await fetch(`${appOrigin}/login`, { redirect: "manual", signal: AbortSignal.timeout(1_000) })).ok;
      if (ready) break;
    } catch { /* Wait for the local app listener. */ }
    await sleep(100);
  }
  assert.ok(ready && appRunning(), "The loopback Next server did not start.");
  const evidence = await verifyAdmission({ payment, billing });
  const recovery = await verifyRecovery(payment);
  console.log(JSON.stringify({ scope: "synthetic-loopback-http", ...evidence, recovery, invalidRequestsBeforeAdmission: 7,
    wrongModeIgnored: true, concurrentExactReplay: true, billingExpirationReplayed: true }, null, 2));
} catch (error) {
  const startupLog = app && readFileSync(appLogPath, "utf8").trim();
  if (startupLog) console.error(startupLog.slice(-2000));
  throw error;
} finally {
  if (appRunning()) {
    app.kill("SIGTERM");
    for (let attempt = 0; attempt < 50 && appRunning(); attempt += 1) await sleep(50);
    if (appRunning()) app.kill("SIGKILL");
  }
  rmSync(fixtureDirectory, { recursive: true, force: true });
}
