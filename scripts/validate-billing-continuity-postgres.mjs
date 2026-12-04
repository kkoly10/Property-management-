import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const quote = (value) => value == null ? "null" : "'" + String(value).replaceAll("'", "''") + "'";
const json = (value) => `${quote(JSON.stringify(value))}::jsonb`;
const database = "crecy_billing_continuity";
const owner = randomUUID();
const resident = randomUUID();
const outsider = randomUUID();
const rentMinor = 142500;
const billingAccount = "acct_PlatformBillingContinuity";
const rentAccount = "acct_DirectRentContinuity";
const billingCustomer = "cus_BillingContinuity";
const priceId = "price_BillingContinuityGrowth";
const originalSubscription = "sub_BillingContinuityOriginal";
const replacementSubscription = "sub_BillingContinuityReplacement";
const returnUrl = "https://crecyliving.com/payments/new?payment=returned";
const property = { kind: "new", accountingBookId: null, legalName: "Billing Continuity Landlord",
  entityType: "individual", name: "Billing Continuity Rental", addressLine1: "14 Fixture Street",
  addressLine2: "", locality: "Richmond", subdivisionCode: "VA", postalCode: "23220", countryCode: "US",
  timeZone: "America/New_York" };
const space = { name: "Suite", type: "basement", bedrooms: 1, bathrooms: 1, entrance: "private",
  kitchen: "private", bathroom: "private", laundry: "shared", utilitiesNotes: "", parkingNotes: "" };

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const sql = (statement) => psql(database, statement, { script: true });
  const asUser = (userId, assurance = "aal2") => (statement) => sql(
    `set role authenticated; set request.jwt.claim.sub=${quote(userId)}; set request.jwt.claim.aal=${quote(assurance)}; ${statement}`,
  );
  const operator = asUser(owner);
  const tenant = asUser(resident);
  const unrelated = asUser(outsider);
  const service = (statement) => sql(`set role service_role; ${statement}`);
  const rpc = (run, call) => JSON.parse(run(`select to_json(public.${call});`) || "null");
  sql(`insert into auth.users(id,email,email_confirmed_at) values
    (${quote(owner)},'owner@billing-continuity.example.invalid',now()),
    (${quote(resident)},'tenant@billing-continuity.example.invalid',now()),
    (${quote(outsider)},'outsider@billing-continuity.example.invalid',now());`);

  const { organizationId } = rpc(service, `create_organization_as_actor(${quote(owner)},'Billing Continuity','billing-continuity',
    'self_managing','US','en-US','America/New_York',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${quote(randomUUID())})`);
  const org = quote(organizationId);
  const addRental = (site, key = randomUUID()) => rpc(operator,
    `create_homeowner_rental(${org},${json({ property: site, space: { ...space, name: `${space.name} ${key.slice(0, 8)}` } })},${quote(key)})`);
  const rentalKey = randomUUID();
  const initialRental = addRental(property, rentalKey);
  const parcel = quote(initialRental.propertyId);
  const unit = quote(initialRental.unitId);
  const existingProperty = { kind: "existing", propertyId: initialRental.propertyId };
  const addUnit = () => addRental(existingProperty);
  const subscription = () => rpc(operator, `get_platform_billing_workspace(${org})`);
  const [startedOn, handedBackOn, postingTime] = sql(`select local_day-45, local_day-14, clock_timestamp()::text
    from (select (now() at time zone 'America/New_York')::date local_day) d;`).split("|");
  const sourceDocument = randomUUID();
  const sourceVersion = randomUUID();
  const sourceDigest = createHash("sha256").update("Synthetic signed lease evidence").digest("hex");
  sql(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
      values(${quote(sourceDocument)},${org},${parcel},${unit},'rental_agreement_source','Signed fixture lease',${quote(owner)});
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
      values(${quote(sourceVersion)},${org},${quote(sourceDocument)},1,'private-documents',
        ${quote(`organizations/${organizationId}/unit/${initialRental.unitId}/${sourceVersion}/source.pdf`)},
        'application/pdf',128,${quote(sourceDigest)},'source.pdf',${quote(owner)},'clean');`);
  const agreement = randomUUID();
  const residentEmail = "tenant@billing-continuity.example.invalid";
  rpc(operator, `issue_rental_agreement(${org},${quote(agreement)},${unit},${quote(sourceVersion)},array[${quote(residentEmail)}]::text[],14,true)`);
  const sign = (user, name) => rpc(service, `sign_rental_agreement(${quote(user)},${quote(agreement)},${quote(sourceVersion)},
    ${quote(sourceDigest)},${quote(name)},'esign_consent@1.0.0#260463bcf84a7827',true,true)`);
  assert.equal(sign(owner, property.legalName).status, "open");
  assert.equal(sign(resident, "Historical Resident").status, "executed");
  const filed = rpc(operator, `file_executed_rental_agreement(${org},${quote(agreement)})`);
  const { tenancyId, householdId, chargeScheduleId } = rpc(operator, `activate_existing_lease(${org},${parcel},${unit},${json({
    displayName: "Historical Resident Household", members: [{ firstName: "Historical", lastName: "Resident",
      email: residentEmail, primaryContact: true, financiallyResponsible: true }],
  })},${json({ source: "operator_supplied", startDate: startedOn, endDate: "", rentAmountMinor: rentMinor,
    currencyCode: "USD", rentFrequency: "monthly", signedDocumentId: filed.documentId })},0,${quote(startedOn)},${quote(randomUUID())})`);
  const tenancy = quote(tenancyId);
  const tenantPerson = sql(`select person_id from public.household_members where household_id=${quote(householdId)} and organization_id=${org};`);
  sql(`insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status)
    values(${quote(resident)},${org},'resident_person',${quote(tenantPerson)},'active');`);
  rpc(operator, `record_tenancy_move_in(${org},${tenancy},0,${quote(randomUUID())},'handover',
    ${quote(startedOn)},2,'Synthetic condition at handover',true)`);
  const { chargeIds: [chargeId] } = rpc(service, `generate_recurring_charges(${quote(startedOn)},
    array[${quote(chargeScheduleId)}]::uuid[],'billing-continuity-previous-rent')`);
  const handback = rpc(operator, `transition_tenancy_closeout(${org},${tenancy},'record_return',0,${quote(handedBackOn)},true,${quote(randomUUID())})`);
  assert.equal(handback.state, "returned");
  const book = sql(`select accounting_book_id from public.properties where organization_id=${org} and id=${parcel};`);
  const { ownerEntityId } = rpc(operator, `create_owner_entity(${org},'Synthetic property owner','person',null,null,
    'billing-continuity-create-property-owner')`);
  const ownerEntity = quote(ownerEntityId);
  rpc(operator, `create_ownership_interest(${org},${parcel},${ownerEntity},1,${quote(startedOn)},null,
    'billing-continuity-create-ownership')`);
  const statementArguments = `${org},${quote(book)},${ownerEntity},${parcel},${quote(startedOn)},${quote(handedBackOn)}`;
  const draft = rpc(operator, `get_owner_statement_draft(${statementArguments})`);
  const finalize = () => rpc(operator, `finalize_owner_statement(${statementArguments},${quote(draft.sha256Hex)},
    'billing-continuity-finalize-statement')`);
  const statement = finalize();
  assert.equal(draft.netOwnerPositionMinor, rentMinor);
  const settlementEvidence = sql(`insert into public.documents(organization_id,property_id,document_type,title,created_by)
    values(${org},${parcel},'owner_remittance_evidence','Synthetic transfer receipt',${quote(owner)}) returning id;`);
  sql(`insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
    values(${org},${quote(settlementEvidence)},1,'private-documents','synthetic-owner-transfer.pdf','application/pdf',128,
      ${quote("d".repeat(64))},'synthetic-owner-transfer.pdf',${quote(owner)},'clean');`);
  const [paidOn] = sql(`select current_date;`).split("|");
  const ownerStatementId = quote(statement.statementSnapshotId);
  const ownerContext = (actor = operator) => rpc(actor, `get_operator_owner_statement_workspace(${org})`)
    .owners.find((item) => item.ownerEntityId === ownerEntityId);
  const statementRead = (actor = operator) => rpc(actor, `get_owner_statement_detail(${ownerStatementId})`);
  const recordOwnerPayment = ({ actor = operator, snapshot = statement.statementSnapshotId, amount, reference, key,
    evidenceDocument = settlementEvidence }) =>
    rpc(actor, `record_owner_remittance(${org},${ownerEntity},${parcel},${quote(snapshot)},${amount},'USD',${quote(paidOn)},
      ${quote(reference)},${quote(evidenceDocument)},${quote(`billing-continuity-owner-${key}`)})`);
  const bookRevision = () => sql(`select xmin::text from public.accounting_books where id=${quote(book)};`);
  const legacyOwnerPayment = { snapshot: null, amount: 500, reference: null, key: "legacy-open-plan" };
  assert.equal(ownerContext().settlementOnly, false);
  const legacyReceipt = recordOwnerPayment({ ...legacyOwnerPayment, actor: asUser(owner, "aal1") });
  let ownerPayable = rentMinor - legacyOwnerPayment.amount;
  const ownerSettlements = [];
  function verifyOwnerSettlement(state, amount) {
    const request = { amount, reference: `SYNTHETIC-${state}`, key: state };
    const original = bookRevision();
    const receipt = recordOwnerPayment(request);
    assert.notEqual(bookRevision(), original);
    const after = bookRevision();
    assert.deepEqual(recordOwnerPayment(request), receipt);
    assert.equal(bookRevision(), after);
    ownerPayable -= amount;
    assert.equal(receipt.availableOwnerPayableMinor, ownerPayable);
    assert.equal(ownerContext().settlementOnly, true);
    assert.equal(ownerContext().latestStatement.statementSnapshotId, statement.statementSnapshotId);
    assert.equal(statementRead().sha256Hex, draft.sha256Hex);
    assert.equal(statementRead().remittances.filter((item) => item.remittanceId === receipt.remittanceId).length, 1);
    const posted = JSON.parse(sql(`select jsonb_object_agg(a.account_code,e.debit_minor-e.credit_minor)
      from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id and a.organization_id=e.organization_id
      where e.organization_id=${org} and e.journal_transaction_id=${quote(receipt.journalTransactionId)};`));
    assert.deepEqual(posted, { 1040: -amount, 2100: amount });
    ownerSettlements.push(state);
  }
  const evidence = randomUUID();
  const evidenceVersion = randomUUID();
  sql(`insert into public.documents(id,organization_id,property_id,unit_id,tenancy_id,document_type,title,created_by)
    values(${quote(evidence)},${org},${parcel},${unit},${tenancy},'payment_evidence','Synthetic external receipts',${quote(owner)});
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
    values(${quote(evidenceVersion)},${org},${quote(evidence)},1,'private-documents',
      ${quote(`organizations/${organizationId}/unit/${initialRental.unitId}/${evidenceVersion}/check.pdf`)},
      'application/pdf',128,${quote("a".repeat(64))},'check.pdf',${quote(owner)},'clean');`);
  const connectionId = sql(`insert into public.provider_connections(organization_id,operating_entity_id,provider_code,provider_account_id,
    account_configuration,dashboard_access,fees_payer,losses_collector,status,capabilities,charges_enabled,payouts_enabled)
    select ${org},operating_entity_id,'stripe',${quote(rentAccount)},'standard','full','connected_account','stripe',
      'enabled','{"card_payments":"active"}',true,true from public.properties
      where id=${parcel} and organization_id=${org} returning id;`);

  let remaining = rentMinor;
  const states = [];
  const amounts = [];
  const allocations = (amount) => json([{ chargeId, amountMinor: amount }]);
  function manual(run, suffix, amount) {
    return rpc(run, `record_manual_payment(${org},${tenancy},'check',${amount},'USD',${quote(postingTime)},
      'Synthetic historical settlement',${quote(evidence)},${allocations(amount)},${quote(`T25-${suffix}`)},${quote(`billing-continuity-${suffix}`)})`);
  }
  function verifyHistoricalBalance() {
    const residentRow = rpc(tenant, "get_resident_balance_summary()").items.find((row) => row.tenancyId === tenancyId);
    const staffRow = rpc(operator, `get_operator_receivables_summary(${org})`).items.find((row) => row.tenancyId === tenancyId);
    for (const row of [residentRow, staffRow]) {
      assert.equal(row?.tenancyStatus, "closed");
      assert.equal(row?.balanceMinor, remaining);
    }
    assert.equal(rpc(unrelated, "get_resident_balance_summary()").items.length, 0);
    assert.throws(() => manual(unrelated, "outsider", 1), /PROPERTY_SCOPE_DENIED/);
  }
  function verifyExternalSettlement(state, amount) {
    const posted = manual(operator, state, amount);
    assert.deepEqual(manual(operator, state, amount), posted);
    remaining -= amount;
    const receipt = rpc(tenant, `get_payment_receipt(${quote(posted.receiptDocumentId)})`);
    assert.equal(receipt.amountMinor, amount);
    assert.deepEqual(receipt.allocations.map(({ chargeId: id, amountMinor }) => [id, amountMinor]), [[chargeId, amount]]);
    assert.throws(() => rpc(unrelated, `get_payment_receipt(${quote(posted.receiptDocumentId)})`), /RECEIPT_NOT_FOUND/);
    states.push(state);
    amounts.push(amount);
  }
  function inviteStaff() {
    return rpc(operator, `invite_staff_member(${org},${quote(outsider)},'outsider@billing-continuity.example.invalid','property_manager',
      array[${parcel}]::uuid[],null,null,true,'en-US',${quote("b".repeat(64))},'t25token','Synthetic billing fixture',
      ${quote(randomUUID())},'synthetic-fixture-token',true)`);
  }
  const billingPrepare = (plan = "growth", price = priceId) => rpc(service,
    `prepare_platform_billing_checkout(${quote(owner)},'aal2',${org},${quote(billingAccount)},'US',${quote(plan)},'month',${quote(price)})`);
  const chooseFree = () => rpc(service, `choose_platform_free_plan(${quote(owner)},'aal2',${org})`);
  const bindCheckout = (attemptId, session) => rpc(service,
    `record_platform_billing_checkout(${quote(attemptId)},${quote(billingAccount)},${quote(session)},false)`);
  const claim = (event, type, providerSubscription, attemptId = null) => rpc(service,
    `claim_platform_billing_event(${quote(billingAccount)},${quote(event)},${quote(type)},${quote(providerSubscription)},${quote(attemptId)})`);
  function applyEvent(event, type, providerSubscription, status, paid, attemptId = null, cancelAtEnd = false) {
    const reservation = claim(event, type, providerSubscription, attemptId);
    assert.ok(reservation, `${event} did not claim its matching subscription.`);
    const apply = () => rpc(service, `apply_platform_billing_event(${quote(billingAccount)},${quote(event)},
      ${quote(reservation.attemptId)},${quote(reservation.generation)},${quote(providerSubscription)},${quote(billingCustomer)},
      ${quote(priceId)},${quote(status)},${paid},now(),now()+interval '30 days',${cancelAtEnd})`);
    assert.equal(apply(), true);
    assert.equal(apply(), true);
    assert.equal(claim(event, type, providerSubscription), null);
  }

  assert.equal(subscription().status, "trialing");
  const excessTrialUnit = addUnit().unitId;
  assert.throws(chooseFree, /BILLING_PLAN_LIMIT_EXCEEDED/);
  verifyHistoricalBalance();
  sql(`update public.organization_subscriptions set trial_ends_at=statement_timestamp()-interval '1 second' where organization_id=${org};`);
  assert.equal(subscription().status, "trial_ended");
  assert.throws(addUnit, /PLAN_UNAVAILABLE/);
  assert.throws(inviteStaff, /PLAN_UNAVAILABLE/);
  assert.deepEqual(addRental(property, rentalKey), initialRental);
  verifyHistoricalBalance();
  verifyExternalSettlement("trial-expired", 1000);
  assert.equal(ownerContext().settlementOnly, true);
  assert.equal(ownerContext().settlementVerificationRequired, false);
  assert.equal(ownerContext(asUser(owner, "aal1")).settlementVerificationRequired, true);
  assert.deepEqual(recordOwnerPayment(legacyOwnerPayment), legacyReceipt);
  const pendingOwnerPayment = { amount: 100, reference: "SYNTHETIC-PENDING", key: "blocked" };
  const beforeDenied = bookRevision();
  assert.throws(() => recordOwnerPayment({ ...pendingOwnerPayment, actor: asUser(owner, "aal1") }), /OWNER_REMITTANCE_MFA_REQUIRED/);
  assert.throws(() => recordOwnerPayment({ ...pendingOwnerPayment, actor: unrelated }), /OWNER_REMITTANCE_SCOPE_DENIED/);
  assert.throws(() => recordOwnerPayment({ ...pendingOwnerPayment, snapshot: null }), /OWNER_REMITTANCE_PLAN_UNAVAILABLE/);
  assert.throws(() => recordOwnerPayment({ ...pendingOwnerPayment, snapshot: randomUUID() }), /OWNER_STATEMENT_NOT_FOUND/);
  assert.throws(() => recordOwnerPayment({ ...pendingOwnerPayment, reference: null }), /OWNER_REMITTANCE_REFERENCE_REQUIRED/);
  assert.throws(() => recordOwnerPayment({ ...pendingOwnerPayment, evidenceDocument: evidence }), /REMITTANCE_EVIDENCE_REQUIRED/);
  assert.throws(() => finalize(), /OWNER_STATEMENT_PLAN_UNAVAILABLE/);
  assert.equal(bookRevision(), beforeDenied);
  verifyOwnerSettlement("trial-expired", 1200);

  sql(`update public.units set archived_at=now() where id=${quote(excessTrialUnit)};`);
  assert.deepEqual(chooseFree(), { status: "free", replayed: false });
  assert.deepEqual(chooseFree(), { status: "free", replayed: true });
  assert.equal(subscription().plan, "free");
  assert.throws(addUnit, /PLAN_LIMIT_EXCEEDED/);
  assert.throws(inviteStaff, /PLAN_LIMIT_EXCEEDED/);
  assert.throws(() => sql(`update public.units set archived_at=null where id=${quote(excessTrialUnit)};`), /PLAN_LIMIT_EXCEEDED/);
  verifyHistoricalBalance();
  verifyExternalSettlement("no-card-downgrade", 500);
  assert.throws(() => statementRead(unrelated), /OWNER_STATEMENT_NOT_FOUND/);
  verifyOwnerSettlement("no-card-downgrade", 2300);

  const billing = billingPrepare();
  assert.equal(bindCheckout(billing.attemptId, "cs_test_BillingContinuityOriginal"), true);
  applyEvent("evt_BillingContinuityPaid", "invoice.paid", originalSubscription, "active", true, billing.attemptId);
  assert.equal(subscription().status, "active");
  applyEvent("evt_BillingContinuityFailed", "invoice.payment_failed", originalSubscription, "past_due", false);
  assert.equal(subscription().status, "past_due");
  assert.ok(addUnit().unitId);
  verifyHistoricalBalance();
  verifyExternalSettlement("past-due", 2000);
  applyEvent("evt_BillingContinuityUnpaid", "customer.subscription.updated", originalSubscription, "unpaid", false);
  assert.equal(subscription().status, "restricted");
  assert.throws(addUnit, /PLAN_UNAVAILABLE/);
  assert.throws(inviteStaff, /PLAN_UNAVAILABLE/);
  verifyHistoricalBalance();
  verifyExternalSettlement("unpaid-restricted", 3000);
  verifyOwnerSettlement("unpaid-restricted", 3400);
  applyEvent("evt_BillingContinuityGraceRecovered", "invoice.paid", originalSubscription, "active", true);
  assert.equal(subscription().status, "active");
  applyEvent("evt_BillingContinuityScheduledCancel", "customer.subscription.updated", originalSubscription, "active", true, null, true);
  assert.equal(subscription().cancelAtPeriodEnd, true);
  applyEvent("evt_BillingContinuityCanceled", "customer.subscription.deleted", originalSubscription, "canceled", true);
  assert.equal(subscription().status, "canceled");
  assert.equal(sql(`select status from public.organization_subscriptions where organization_id=${org};`), "restricted");
  assert.throws(addUnit, /PLAN_UNAVAILABLE/);
  assert.throws(inviteStaff, /PLAN_UNAVAILABLE/);
  assert.throws(chooseFree, /BILLING_FREE_REVIEW_REQUIRED/);
  assert.throws(() => billingPrepare("starter", "price_BillingContinuityStarter"), /BILLING_DOWNGRADE_UNAVAILABLE/);
  assert.equal(claim("evt_BillingContinuityLateOld", "invoice.paid", originalSubscription), null);
  verifyHistoricalBalance();
  verifyExternalSettlement("canceled", 4000);
  verifyOwnerSettlement("canceled", 4500);
  const workspaceStatus = sql(`select status from public.organizations where id=${org};`);
  sql(`update public.organizations set status='suspended' where id=${org};`);
  assert.throws(() => recordOwnerPayment(pendingOwnerPayment), /OWNER_REMITTANCE_PLAN_UNAVAILABLE/);
  sql(`update public.organizations set status=${quote(workspaceStatus)} where id=${org};`);

  assert.throws(() => rpc(unrelated, `prepare_portfolio_export(${org},false)`), /SCOPE_DENIED|WORKSPACE_OWNER_REQUIRED/);
  const exported = rpc(operator, `prepare_portfolio_export(${org},false)`);
  assert.equal(exported.snapshotSha256, createHash("sha256").update(exported.snapshotText).digest("hex"));
  assert.ok(JSON.parse(exported.snapshotText).datasets.tenancies.some(({ id, status }) => id === tenancyId && status === "closed"));

  const attemptKey = "billing-continuity-connected-payment";
  const providerAmount = remaining;
  const prepareRent = (run) => rpc(run, `prepare_resident_payment_session(${tenancy},${providerAmount},'USD',${allocations(providerAmount)},
    'card',${quote(returnUrl)},${quote(attemptKey)})`);
  assert.throws(() => prepareRent(unrelated), /TENANCY_SCOPE_DENIED/);
  const attempt = prepareRent(tenant);
  assert.equal(attempt.providerAccountId, rentAccount);
  const checkout = "cs_test_DirectRentContinuity";
  const intent = "pi_DirectRentContinuity";
  rpc(service, `complete_resident_payment_session(${quote(resident)},${org},${quote(attempt.paymentId)},${quote(attempt.paymentAttemptId)},
    ${tenancy},${providerAmount},'USD',${allocations(providerAmount)},'card',${quote(returnUrl)},${quote(connectionId)},${quote(rentAccount)},
    ${quote(checkout)},${quote(intent)},'open','https://checkout.stripe.com/c/pay/cs_test_DirectRentContinuity',
    now()+interval '30 minutes',${quote(attemptKey)})`);
  const providerAt = sql("select clock_timestamp()::text;");
  const confirmed = () => rpc(service, `process_stripe_webhook('evt_DirectRentContinuityPaid',${quote(rentAccount)},
    ${quote("c".repeat(64))},'payment_intent.succeeded',${quote(providerAt)},false,${json({ organizationId, paymentId: attempt.paymentId,
      paymentAttemptId: attempt.paymentAttemptId, paymentIntentId: intent, providerStatus: "succeeded", chargeId: "ch_DirectRentContinuity",
      amountMinor: providerAmount, currencyCode: "USD" })})`);
  const paid = confirmed();
  assert.equal(paid.paymentStatus, "succeeded");
  assert.ok(paid.journalTransactionId && paid.receiptDocumentId);
  assert.equal(confirmed().outcome, "duplicate");
  assert.equal(rpc(tenant, `get_payment_receipt(${quote(paid.receiptDocumentId)})`).amountMinor, providerAmount);
  remaining = 0;
  assert.equal(sql(`select c.amount_minor-coalesce(sum(p.amount_minor),0) from public.charges c
    left join public.payment_allocations p on p.organization_id=c.organization_id and p.charge_id=c.id and p.reversed_at is null
    where c.id=${quote(chargeId)} and c.organization_id=${org} group by c.id;`), "0");

  const paymentCount = () => sql(`select
    (select count(*) from public.payments where organization_id=${org}) || '|' ||
    (select count(*) from public.payment_attempts where organization_id=${org}) || '|' ||
    (select count(*) from private.outbox_events where organization_id=${org} and event_type ~ '^(payment|rent)');`);
  const paymentSnapshot = paymentCount();
  const replacement = billingPrepare();
  assert.notEqual(replacement.attemptId, billing.attemptId);
  assert.equal(replacement.customerId, billingCustomer);
  assert.equal(bindCheckout(replacement.attemptId, "cs_test_BillingContinuityReplacement"), true);
  applyEvent("evt_BillingContinuityReplacementIncomplete", "customer.subscription.created", replacementSubscription,
    "active", false, replacement.attemptId);
  assert.throws(addUnit, /PLAN_UNAVAILABLE/);
  applyEvent("evt_BillingContinuityReplacementPaid", "invoice.paid", replacementSubscription, "active", true);
  assert.equal(subscription().status, "active");
  assert.equal(ownerContext().settlementOnly, false);
  assert.ok(addUnit().unitId);
  assert.ok(inviteStaff().invitationId);
  assert.equal(paymentCount(), paymentSnapshot);
  const historyReceipts = amounts.length + 1;
  assert.equal(rpc(tenant, "get_resident_payment_history()").items.length, historyReceipts);
  assert.equal(sql(`select status from public.charge_schedules where id=${quote(chargeScheduleId)};`), "ended");

  assert.equal(sql(`select count(*) from (select journal_transaction_id from public.journal_entries where organization_id=${org}
    group by journal_transaction_id having sum(debit_minor)<>sum(credit_minor)) mismatches;`), "0");
  console.log(JSON.stringify({ postgres, migrations, verifiedBillingStates: states,
    formerTenancyManualSettlementsMinor: amounts, canceledStateDirectRentSettlementMinor: providerAmount,
    finalReceivableMinor: remaining, historyReceipts, restrictedOwnerExport: true, outsideReadsAndWritesDenied: true,
    verifiedNoCardDowngradeUnitLimit: 1, restoredPaidCapacity: true, rentAttemptCountUnchangedOnBillingRecovery: true,
    ownerSettlementStates: ownerSettlements, exactOwnerStatementReceiptAfterPlanLoss: true,
    preservedOwnerStatementHash: true, finalOwnerPayableMinor: ownerPayable,
    unbalancedJournals: 0,
    excluded: ["real Stripe calls or webhook signatures", "paid-plan downgrade policy", "live autopay mandates"],
  }));
});
