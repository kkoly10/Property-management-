import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const quote = (value) => value == null ? "null" : "'" + String(value).replaceAll("'", "''") + "'";
const json = (value) => `${quote(JSON.stringify(value))}::jsonb`;
const database = "crecy_effective_term_finance";
const priorZone = "Etc/GMT+12";
const nextZone = "Pacific/Kiritimati";
const rentAccount = "acct_EffectiveTermFixture";
const returnUrl = "https://crecyliving.com/payments/new?payment=returned";
const originalRent = 125000;
const amended = process.argv.includes("--signed-rent-change");
const renewedRent = amended ? 137500 : originalRent;
const lateOnlinePayment = 40000;
const openRent = 95000;
const openOpeningBalance = 1750;

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const sql = (statement) => psql(database, statement, { script: true });
  const asUser = (id, assurance = "aal2") => (statement) => sql(
    `set role authenticated; set request.jwt.claim.sub=${quote(id)}; set request.jwt.claim.aal=${quote(assurance)}; set time zone ${quote(nextZone)}; ${statement}`,
  );
  const service = (statement) => sql(`set role service_role; ${statement}`);
  const rpc = (run, call) => JSON.parse(run(`select to_json(public.${call});`) || "null");
  const [owner, resident, otherResident, auditor, propertyManager] = Array.from({ length: 5 }, randomUUID);
  const ownerRpc = (call) => rpc(asUser(owner), call);
  const fixedResidentRpc = (call) => rpc(asUser(resident), call);
  const rollingResidentRpc = (call) => rpc(asUser(otherResident), call);
  const [ownerEmail, fixedEmail, rollingEmail, auditorEmail, managerEmail] = ["owner", "fixed", "rolling", "auditor", "manager"]
    .map((name) => `${name}@effective-term.example.invalid`);
  sql(`insert into auth.users(id,email,email_confirmed_at) values
    (${quote(owner)},${quote(ownerEmail)},now()),(${quote(resident)},${quote(fixedEmail)},now()),
    (${quote(otherResident)},${quote(rollingEmail)},now()),(${quote(auditor)},${quote(auditorEmail)},now()),
    (${quote(propertyManager)},${quote(managerEmail)},now());`);
  const { organizationId } = rpc(service, `create_organization_as_actor(${quote(owner)},'Effective Term Fixture','effective-term-fixture',
    'self_managing','US','en-US',${quote(priorZone)},
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${quote(randomUUID())})`);
  const org = quote(organizationId);
  const [priorEnd, firstDue, followingEnd, rollingStart, propertyDate, sessionDate] = sql(`select boundary-1,
    ${amended ? "boundary-14" : "(boundary-1-interval '1 month')::date"},boundary+75,(earliest-interval '3 months')::date,earliest,boundary
    from (select (now() at time zone ${quote(nextZone)})::date as boundary,
      (now() at time zone ${quote(priorZone)})::date as earliest) days;`).split("|");

  const space = (name) => ({ name, type: "apartment", bedrooms: 1, bathrooms: 1, entrance: "private",
    kitchen: "private", bathroom: "private", laundry: "shared", utilitiesNotes: "", parkingNotes: "" });
  const createRental = (property, name) => ownerRpc(`create_homeowner_rental(${org},${json({ property, space: space(name) })},${quote(randomUUID())})`);
  const fixed = createRental({ kind: "new", accountingBookId: null, legalName: "Effective Term Fixture Owner",
    entityType: "individual", name: "Effective Term Fixture Rental", addressLine1: "14 Fixture Street", addressLine2: "",
    locality: "Richmond", subdivisionCode: "VA", postalCode: "23220", countryCode: "US", timeZone: priorZone }, "Fixed lease");
  const rolling = createRental({ kind: "existing", propertyId: fixed.propertyId }, "Existing open-ended lease");
  const parcel = quote(fixed.propertyId);
  sql(`with staff as (insert into public.organization_memberships(organization_id,user_id,role_code,status)
      values(${org},${quote(auditor)},'read_only_auditor','active'),(${org},${quote(propertyManager)},'property_manager','active')
      returning id)
    insert into public.membership_property_scopes(organization_id,membership_id,property_id)
      select ${org},id,${parcel} from staff;`);
  function document(unitId, title, type = "signed_lease", tenancyId = null) {
    const [id, version] = [randomUUID(), randomUUID()];
    const digest = createHash("sha256").update(title).digest("hex");
    sql(`insert into public.documents(id,organization_id,property_id,unit_id,tenancy_id,document_type,title,created_by)
        values(${quote(id)},${org},${parcel},${quote(unitId)},${quote(tenancyId)},${quote(type)},${quote(title)},${quote(owner)});
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
        values(${quote(version)},${org},${quote(id)},1,'private-documents',
          ${quote(`organizations/${organizationId}/unit/${unitId}/${version}/fixture.pdf`)},
          'application/pdf',128,${quote(digest)},'fixture.pdf',${quote(owner)},'clean');`);
    return { id, version };
  }
  function activate(unitId, residentId, email, startOn, endOn, amount, evidence, openingMinor = 0) {
    const lease = { source: "operator_supplied", signedDocumentId: evidence.id, startDate: startOn,
      endDate: endOn, rentAmountMinor: amount, currencyCode: "USD", rentFrequency: amended && endOn ? "weekly" : "monthly",
      ...(amended && endOn ? { signedDocumentVersionId: evidence.version } : {}) };
    const household = { displayName: email, members: [{ firstName: "Resident", lastName: "Fixture",
      email, primaryContact: true, financiallyResponsible: true }] };
    const record = ownerRpc(`activate_existing_lease(${org},${parcel},${quote(unitId)},${json(household)},${json(lease)},${openingMinor},
      ${quote(startOn)},${quote(randomUUID())})`);
    sql(`insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status)
      select ${quote(residentId)},${org},'resident_person',h.person_id,'active' from public.household_members h
      where h.organization_id=${org} and h.household_id=${quote(record.householdId)};`);
    return record;
  }
  const originalProof = document(fixed.unitId, "Synthetic original term signed evidence");
  const checkedRenewal = document(fixed.unitId, "Synthetic continuing term signed evidence");
  const openProof = document(rolling.unitId, "Synthetic existing open-ended term signed evidence");
  assert.ok(priorEnd >= propertyDate && priorEnd < sessionDate);
  const original = activate(fixed.unitId, resident, fixedEmail, firstDue, priorEnd, originalRent, originalProof);
  const open = activate(rolling.unitId, otherResident, rollingEmail, rollingStart, "", openRent, openProof, openOpeningBalance);
  assert.equal(sql(`select effective_date from public.journal_transactions where organization_id=${org} and source_id=${quote(open.tenancyId)}
    and source_type='tenancy' and transaction_type='opening_balance';`), propertyDate);
  const oldSchedule = quote(original.chargeScheduleId);
  const tenancy = quote(original.tenancyId);
  const schedule = (id) => JSON.parse(sql(`select row_to_json(s)::text from (
    select id, starts_on, ends_on, next_run_on, status, amount_minor
    from public.charge_schedules where id=${quote(id)} and organization_id=${org}
  ) s;`));
  const generate = (date, ids, key) => rpc(service,
    `generate_recurring_charges(${quote(date)},array[${ids.map(quote).join(",")}]::uuid[],${quote(key)})`);
  const readCharges = (id) => JSON.parse(sql(`select coalesce(jsonb_agg(jsonb_build_object('id',id,'due',due_date,
    'amount',amount_minor,'status',status,'schedule',charge_schedule_id,'receivable',receivable_account_id,
    'journal',journal_transaction_id) order by due_date),'[]'::jsonb) from public.charges
    where organization_id=${org} and tenancy_id=${quote(id)};`));
  const initialBatch = generate(firstDue, [original.chargeScheduleId], "t11-prior-first-due");
  assert.equal(initialBatch.generatedCount, 1);
  const firstCharge = readCharges(original.tenancyId)[0];
  assert.equal(firstCharge.id, initialBatch.chargeIds[0]);
  assert.equal(firstCharge.amount, originalRent);
  const oldCutoff = schedule(original.chargeScheduleId);
  assert.equal(oldCutoff.status, "active");
  assert.equal(oldCutoff.ends_on, priorEnd);
  assert.ok(oldCutoff.next_run_on > firstDue && oldCutoff.next_run_on <= priorEnd);

  const connectionId = sql(`insert into public.provider_connections(organization_id,operating_entity_id,provider_code,provider_account_id,
    account_configuration,dashboard_access,fees_payer,losses_collector,status,capabilities,charges_enabled,payouts_enabled)
    select ${org},operating_entity_id,'stripe',${quote(rentAccount)},'standard','full','connected_account','stripe',
      'enabled','{"us_bank_account_ach_payments":"active"}',true,true from public.properties
      where id=${parcel} and organization_id=${org} returning id;`);
  const allocations = (items) => json(items.map(([chargeId, amountMinor]) => ({ chargeId, amountMinor })));
  const target = allocations([[firstCharge.id, lateOnlinePayment]]);
  const debit = fixedResidentRpc(`prepare_resident_payment_session(${tenancy},${lateOnlinePayment},'USD',${target},
    'bank',${quote(returnUrl)},'t11-prior-term-pending-ach')`);
  const checkout = "cs_test_EffectiveTermFixture";
  const intent = "pi_EffectiveTermFixture";
  rpc(service, `complete_resident_payment_session(${quote(resident)},${org},${quote(debit.paymentId)},${quote(debit.paymentAttemptId)},
    ${tenancy},${lateOnlinePayment},'USD',${target},'bank',${quote(returnUrl)},${quote(connectionId)},${quote(rentAccount)},
    ${quote(checkout)},${quote(intent)},'open','https://checkout.stripe.com/c/pay/cs_test_EffectiveTermFixture',
    now()+interval '30 minutes','t11-prior-term-pending-ach')`);
  function callback(eventId, eventType, data) {
    const providerAt = sql("select clock_timestamp()::text;");
    return () => rpc(service, `process_stripe_webhook(${quote(eventId)},${quote(rentAccount)},${quote("b".repeat(64))},
      ${quote(eventType)},${quote(providerAt)},false,${json({ organizationId, paymentId: debit.paymentId,
        paymentAttemptId: debit.paymentAttemptId, paymentIntentId: intent, checkoutSessionId: checkout,
        amountMinor: lateOnlinePayment, currencyCode: "USD", ...data })})`);
  }
  const pending = callback("evt_EffectiveTermProcessing", "checkout.session.completed", { providerStatus: "complete", checkoutPaymentStatus: "unpaid" });
  assert.equal(pending().paymentStatus, "pending");
  const paymentState = () => JSON.parse(sql(`select jsonb_build_object(
    'payments',(select jsonb_agg(to_jsonb(p) order by p.id) from public.payments p where p.organization_id=${org}),
    'attempts',(select jsonb_agg(to_jsonb(a) order by a.id) from public.payment_attempts a where a.organization_id=${org})
  );`));
  const priorPaymentState = paymentState();

  const readRenewal = `get_tenancy_renewal(${org},${tenancy})`;
  const backlogCount = 104;
  const backlogRows = JSON.parse(sql(`with added as (
    insert into public.documents(organization_id,property_id,unit_id,document_type,title,created_by)
    select ${org},${parcel},${quote(fixed.unitId)},'signed_lease','A Renewal picker fixture '||lpad(n::text,3,'0'),${quote(owner)}
    from generate_series(1,${backlogCount}) as candidate(n) returning id,title
  ), versions as (
    insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
    select ${org},id,1,'private-documents','effective-term-picker/'||id::text||'/fixture.pdf',
      'application/pdf',128,repeat('a',64),'fixture.pdf',${quote(owner)},'clean' from added returning id,document_id
  ) select jsonb_agg(versions.id order by added.title) from versions join added on added.id=versions.document_id;`));
  assert.equal(backlogRows.length, backlogCount);
  const siblingPdf = document(rolling.unitId, "Renewal picker PDF for another unit");
  const picker = ({ query = "", after = null, selectedId = null, run = asUser(owner) } = {}) => rpc(run,
    `get_tenancy_renewal_document_page(${org},${tenancy},${quote(query)},${quote(after)},${quote(selectedId)},25)`);
  const reviewedOption = { id: checkedRenewal.version, documentId: checkedRenewal.id,
    label: "Synthetic continuing term signed evidence · version 1" };
  const eligibleIds = [...backlogRows, reviewedOption.id];
  const pages = [];
  let after = null;
  do {
    const page = picker({ after, selectedId: reviewedOption.id });
    assert.equal(page.total, eligibleIds.length);
    assert.equal(page.invalidCursor, false);
    assert.equal(page.scopeUnavailable, false);
    assert.deepEqual(page.selected, reviewedOption);
    const ids = page.items.map(({ id }) => id);
    assert.equal(page.nextId, pages.length * 25 + ids.length < eligibleIds.length ? ids.at(-1) : null);
    pages.push(ids);
    assert.ok(pages.length <= Math.ceil(eligibleIds.length / 25));
    after = page.nextId;
  } while (after);
  assert.deepEqual(pages.map(({ length }) => length), [25, 25, 25, 25, 5]);
  assert.deepEqual(pages.flat(), eligibleIds);
  const filtered = picker({ query: "a renewal picker fixture 001", selectedId: reviewedOption.id });
  assert.deepEqual(filtered.items.map(({ id }) => id), backlogRows.slice(0, 1));
  assert.equal(filtered.total, 1);
  assert.deepEqual(filtered.selected, reviewedOption);
  assert.deepEqual(picker({ after: siblingPdf.version, selectedId: siblingPdf.version }), {
    items: [], total: eligibleIds.length, nextId: null, selected: null, invalidCursor: true, scopeUnavailable: false,
  });
  assert.deepEqual(picker({ query: "other unit", selectedId: siblingPdf.version }), {
    items: [], total: 0, nextId: null, selected: null, invalidCursor: false, scopeUnavailable: false,
  });
  for (const reader of [auditor, propertyManager]) {
    assert.deepEqual(picker({ run: asUser(reader), selectedId: reviewedOption.id }), {
      items: [], total: 0, nextId: null, selected: null, invalidCursor: false, scopeUnavailable: true,
    });
  }
  assert.throws(() => picker({ run: asUser(resident), selectedId: reviewedOption.id }), /RENEWAL_TENANCY_NOT_FOUND/);

  const renewalRead = ownerRpc(readRenewal);
  assert.deepEqual(renewalRead.documents.map(({ id }) => id).sort(), [...eligibleIds].sort());
  const superseded = document(fixed.unitId, "Synthetic superseded renewal");
  assert.equal(picker({ selectedId: superseded.version }).selected?.id, superseded.version);
  const supersedingVersion = randomUUID();
  sql(`insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
    mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
    values(${quote(supersedingVersion)},${org},${quote(superseded.id)},2,'private-documents',${quote(supersedingVersion + "/replacement.pdf")},
      'application/pdf',128,repeat('b',64),'replacement.pdf',${quote(owner)},'quarantined');`);
  assert.deepEqual(picker({ after: superseded.version, selectedId: superseded.version }), {
    items: [], total: eligibleIds.length, nextId: null, selected: null, invalidCursor: true, scopeUnavailable: false,
  });
  assert.equal(picker({ selectedId: supersedingVersion }).selected, null);

  function assertRenewalEvidence(renewalId, state) {
    const record = ownerRpc(readRenewal);
    const reviewed = record.renewals.find(({ id }) => id === renewalId);
    assert.equal(record.canManage, true);
    assert.equal(reviewed?.state, state);
    assert.deepEqual(reviewed.signedDocument, { documentId: checkedRenewal.id, versionId: checkedRenewal.version });
    for (const reader of [auditor, propertyManager]) {
      const restricted = rpc(asUser(reader), readRenewal);
      const history = restricted.renewals.find(({ id }) => id === renewalId);
      assert.equal(restricted.canManage, false);
      assert.equal(history?.state, state);
      assert.equal(history.signedDocument, null);
    }
  }
  const firstRenewedChargeDate = renewalRead.firstContinuingChargeOn;
  assert.ok(renewalRead.canSchedule && firstRenewedChargeDate > priorEnd);
  const termCommand = (action, pieces, operationKey = randomUUID(), run = asUser(owner)) => rpc(
    run, `transition_tenancy_renewal(${org},${tenancy},${quote(action)},${quote(operationKey)},${pieces})`,
  );
  const termDates = (end, documentVersion = checkedRenewal.version) =>
    `null,${quote(original.leaseId)},${quote(end)},${quote(firstRenewedChargeDate)},${quote(documentVersion)},true`;
  const review = renewalRead.rentChange?.revision;
  const reviewFields = (amount = renewedRent, revision = review) => `,${amount},${quote(revision)}`;
  if (amended) {
    assert.equal(firstRenewedChargeDate, sessionDate);
    assert.match(review, /^[a-f0-9]{64}$/);
    assert.equal(renewalRead.rentChange.mfaVerified, true);
    const reviewed = termDates(followingEnd) + reviewFields();
    assert.throws(() => termCommand("schedule", reviewed, randomUUID(), asUser(owner,"aal1")), /MFA_REQUIRED/);
    assert.throws(() => termCommand("schedule", termDates(followingEnd) + reviewFields(originalRent)), /RENEWAL_RENT_CHANGE_UNAVAILABLE/);
    assert.throws(() => termCommand("schedule", termDates(followingEnd) + reviewFields(renewedRent,"a".repeat(64))), /RENEWAL_APPROVAL_CHANGED/);
    assert.throws(() => termCommand("schedule", termDates(followingEnd,superseded.version) + reviewFields()), /RENEWAL_DOCUMENT_NOT_READY/);
  }
  const readOriginalTerm = () => JSON.parse(sql(`select jsonb_build_object('lease',to_jsonb(l),'possessionEnd',t.possession_end,
    'household',t.household_id,'receivable',t.receivable_account_id,'renewalDocumentTenancy',d.tenancy_id,
    'schedules',(select jsonb_agg(to_jsonb(s) order by s.id) from public.charge_schedules s
      where s.organization_id=t.organization_id and s.tenancy_id=t.id),
    'journals',(select jsonb_agg(to_jsonb(j) order by j.id) from public.journal_entries j
      where j.organization_id=t.organization_id and j.tenancy_id=t.id))
    from public.tenancies t join public.leases l on l.organization_id=t.organization_id and l.id=t.lease_id
    join public.documents d on d.organization_id=t.organization_id and d.id=${quote(checkedRenewal.id)}
    where t.organization_id=${org} and t.id=${tenancy};`));
  const beforeSchedule = amended ? readOriginalTerm() : null;
  const scheduleKey = randomUUID();
  assert.throws(() => termCommand("schedule", termDates(null)), /INVALID_RENEWAL_REQUEST/);
  const scheduling = termDates(followingEnd) + (amended ? reviewFields() : "");
  let renewal = termCommand("schedule", scheduling, scheduleKey);
  assert.deepEqual(termCommand("schedule", scheduling, scheduleKey), renewal);
  assertRenewalEvidence(renewal.renewalId, "scheduled");
  const reservedPicker = picker({ selectedId: reviewedOption.id });
  assert.equal(reservedPicker.selected, null);
  assert.equal(reservedPicker.total, backlogCount);
  const transitionFields = (renewalId, revision) =>
    `${quote(renewalId)},null,null,null,null,false${revision ? `,null,${quote(revision)}` : ""}`;
  if (amended) {
    const approvalRevision = renewal.amendedRent.approvalRevision;
    const originalApproval = transitionFields(renewal.renewalId, approvalRevision);
    assert.match(approvalRevision, /^[a-f0-9]{64}$/);
    assert.equal(renewal.amendedRent.amountMinor, renewedRent.toString());
    assert.throws(() => termCommand("apply", transitionFields(renewal.renewalId)), /RENEWAL_APPROVAL_CHANGED/);
    assert.throws(() => termCommand("cancel", transitionFields(renewal.renewalId, "b".repeat(64))), /RENEWAL_APPROVAL_CHANGED/);
    assert.throws(() => termCommand("schedule", termDates(followingEnd) + reviewFields(renewedRent+1), scheduleKey), /RENEWAL_RETRY_CONFLICT/);
    assert.throws(() => termCommand("apply", originalApproval), /RENEWAL_EFFECTIVE_DATE_UNAVAILABLE/);
    assert.throws(() => termCommand("cancel", originalApproval, randomUUID(), asUser(owner, "aal1")), /MFA_REQUIRED/);
    assert.deepEqual(readOriginalTerm(), { ...beforeSchedule, possessionEnd: followingEnd });
    assert.ok(!ownerRpc(`get_tenancy_renewal(${org},${tenancy})`).documents.some(({ id }) => id === checkedRenewal.version));

    const cancellationKey = randomUUID();
    const canceled = termCommand("cancel", originalApproval, cancellationKey);
    assert.deepEqual(canceled, { ...renewal, state: "canceled" });
    assert.deepEqual(termCommand("cancel", originalApproval, cancellationKey), canceled);
    assert.throws(() => termCommand("apply", originalApproval), /RENEWAL_TERM_UNAVAILABLE/);
    assert.deepEqual(readOriginalTerm(), beforeSchedule);
    assert.deepEqual(readCharges(original.tenancyId), [firstCharge]);
    assert.deepEqual(paymentState(), priorPaymentState);
    const afterCancellation = ownerRpc(`get_tenancy_renewal(${org},${tenancy})`);
    assertRenewalEvidence(canceled.renewalId, "canceled");
    assert.ok(afterCancellation.canSchedule && afterCancellation.documents.some(({ id }) => id === checkedRenewal.version));
    assert.deepEqual(picker({ selectedId: reviewedOption.id }).selected, reviewedOption);
    const cancellationEffects = JSON.parse(sql(`select jsonb_build_object(
      'audit',(select count(*) from audit.audit_events where organization_id=${org} and action_code='tenancy.renewal_canceled'
        and resource_id=${quote(canceled.renewalId)} and correlation_id=${quote(cancellationKey)}
        and after_data->>'documentVersionId'=${quote(checkedRenewal.version)}),
      'event',(select count(*) from private.outbox_events where organization_id=${org} and event_type='tenancy.renewal_canceled'
        and aggregate_id=${quote(canceled.renewalId)} and correlation_id=${quote(cancellationKey)})
    );`));
    assert.deepEqual(cancellationEffects, { audit: 1, event: 1 });

    renewal = termCommand("schedule", termDates(followingEnd) + reviewFields(renewedRent, afterCancellation.rentChange.revision));
    assert.notEqual(renewal.renewalId, canceled.renewalId);
    assert.notEqual(renewal.amendedRent.approvalRevision, approvalRevision);
  } else {
    const cancellationKey = randomUUID();
    const fields = transitionFields(renewal.renewalId);
    const canceled = termCommand("cancel", fields, cancellationKey);
    assert.deepEqual(canceled, { ...renewal, state: "canceled" });
    assert.deepEqual(termCommand("cancel", fields, cancellationKey), canceled);
    assertRenewalEvidence(canceled.renewalId, "canceled");
    assert.deepEqual(picker({ selectedId: reviewedOption.id }).selected, reviewedOption);
    renewal = termCommand("schedule", scheduling);
    assert.notEqual(renewal.renewalId, canceled.renewalId);
  }
  const change = transitionFields(renewal.renewalId, renewal.amendedRent?.approvalRevision);
  assert.throws(() => termCommand("apply", change), /RENEWAL_EFFECTIVE_DATE_UNAVAILABLE/);
  assert.deepEqual(readCharges(original.tenancyId), [firstCharge]);
  assert.deepEqual(schedule(original.chargeScheduleId), oldCutoff);
  sql(`update public.properties set time_zone=${quote(nextZone)} where id=${parcel};`);
  if (amended) {
    const activeHousehold = quote(original.householdId);
    sql(`update public.household_members set is_financially_responsible=false where household_id=${activeHousehold};`);
    assert.throws(() => termCommand("apply", change), /RENEWAL_APPROVAL_CHANGED/);
    sql(`update public.household_members set is_financially_responsible=true where household_id=${activeHousehold};`);
    assertRenewalEvidence(renewal.renewalId, "scheduled");
  }
  const applyKey = randomUUID();
  const effective = termCommand("apply", change, applyKey);
  assert.equal(effective.state, "effective");
  assert.deepEqual(termCommand("apply", change, applyKey), effective);
  assertRenewalEvidence(effective.renewalId, "effective");
  assert.deepEqual(paymentState(), priorPaymentState);
  assert.equal(sql(`select count(*) from public.payment_attempts where organization_id=${org};`), "1");
  assert.equal(sql(`select count(*) from public.payments where organization_id=${org};`), "1");
  assert.deepEqual(readCharges(original.tenancyId), [firstCharge]);
  const renewedScheduleId = sql(`select id from public.charge_schedules where organization_id=${org} and tenancy_id=${tenancy} and id<>${oldSchedule};`);
  assert.deepEqual(schedule(renewedScheduleId), { id: renewedScheduleId, starts_on: firstRenewedChargeDate,
    ends_on: followingEnd, next_run_on: firstRenewedChargeDate, status: "active", amount_minor: renewedRent });

  const nextBatch = generate(firstRenewedChargeDate, [original.chargeScheduleId, renewedScheduleId], "t11-prior-catchup-and-new-due");
  assert.equal(nextBatch.generatedCount, 2);
  assert.equal(generate(firstRenewedChargeDate, [original.chargeScheduleId, renewedScheduleId], "t11-prior-catchup-and-new-due").replayed, true);
  const [first, second, next] = readCharges(original.tenancyId);
  assert.deepEqual(first, firstCharge);
  assert.deepEqual([second.schedule, second.due, second.amount], [original.chargeScheduleId, oldCutoff.next_run_on, originalRent]);
  assert.deepEqual([next.schedule, next.due, next.amount], [renewedScheduleId, firstRenewedChargeDate, renewedRent]);
  assert.equal(schedule(original.chargeScheduleId).status, "ended");
  assert.equal(generate(firstRenewedChargeDate, [original.chargeScheduleId], "t11-prior-after-cutoff").generatedCount, 0);

  const complete = callback("evt_EffectiveTermSucceeded", "payment_intent.succeeded", { providerStatus: "succeeded", chargeId: "ch_EffectiveTermFixture" });
  const confirmed = complete();
  assert.equal(confirmed.paymentStatus, "succeeded");
  assert.ok(confirmed.journalTransactionId && confirmed.receiptDocumentId);
  assert.equal(complete().outcome, "duplicate");
  const oldReceipt = fixedResidentRpc(`get_payment_receipt(${quote(confirmed.receiptDocumentId)})`);
  assert.deepEqual(oldReceipt.allocations.map(({ chargeId, amountMinor }) => [chargeId, amountMinor]), [[first.id, lateOnlinePayment]]);
  assert.throws(() => rollingResidentRpc(`get_payment_receipt(${quote(confirmed.receiptDocumentId)})`), /RECEIPT_NOT_FOUND/);

  const paymentProof = document(fixed.unitId, "Synthetic historical check evidence", "payment_evidence", original.tenancyId);
  const remainder = 2 * originalRent - lateOnlinePayment;
  const receivedAt = sql("select clock_timestamp()::text;");
  const recordRemaining = () => ownerRpc(`record_manual_payment(${org},${tenancy},'check',${remainder},'USD',${quote(receivedAt)},
    'External payment for exact original term arrears',${quote(paymentProof.id)},
    ${allocations([[first.id, originalRent - lateOnlinePayment], [second.id, originalRent]])},'T11-old-balance','t11-prior-term-check')`);
  const advance = recordRemaining();
  assert.deepEqual(recordRemaining(), advance);
  assert.deepEqual(readCharges(original.tenancyId).map(({ status, receivable }) => [status, receivable]),
    [["paid", original.receivableAccountId], ["paid", original.receivableAccountId], ["open", original.receivableAccountId]]);
  assert.equal(fixedResidentRpc("get_resident_balance_summary()").items.find(({ tenancyId }) => tenancyId === original.tenancyId).balanceMinor, renewedRent);
  const leaseProofs = JSON.parse(asUser(resident)(`select jsonb_agg(jsonb_build_object('version',signed_document_version_id,
    'end',end_date,'previous',supersedes_lease_id,'amount',rent_amount_minor) order by start_date) from public.leases
    where id in (${quote(original.leaseId)},${quote(effective.leaseId)});`));
  assert.deepEqual(leaseProofs, [{ version: amended ? originalProof.version : null, end: priorEnd, previous: null, amount: originalRent },
    { version: checkedRenewal.version, end: followingEnd, previous: original.leaseId, amount: renewedRent }]);
  const visibleVersions = JSON.parse(asUser(resident)(`select jsonb_agg(v.id order by v.id) from public.document_versions v
    join public.documents d on d.organization_id=v.organization_id and d.id=v.document_id
    where d.tenancy_id=${tenancy} and v.id in (${quote(originalProof.version)},${quote(checkedRenewal.version)});`));
  assert.deepEqual(visibleVersions, [originalProof.version, checkedRenewal.version].sort());
  assert.deepEqual(rollingResidentRpc("get_resident_balance_summary()").items.map(({ tenancyId }) => tenancyId), [open.tenancyId]);

  const openLeaseRead = ownerRpc(`get_tenancy_renewal(${org},${quote(open.tenancyId)})`);
  assert.equal(openLeaseRead.currentEnd, null);
  assert.equal(openLeaseRead.canSchedule, false);
  assert.equal(schedule(open.chargeScheduleId).ends_on, null);
  for (const month of [1, 2, 3]) {
    const due = schedule(open.chargeScheduleId).next_run_on;
    assert.equal(generate(due, [open.chargeScheduleId], `t11-open-existing-period-${month}`).generatedCount, 1);
  }
  const recurring = readCharges(open.tenancyId);
  assert.equal(new Set(recurring.map(({ due }) => due)).size, 3);
  assert.deepEqual(recurring.map(({ amount, receivable }) => [amount, receivable]),
    Array.from({ length: 3 }, () => [openRent, open.receivableAccountId]));
  assert.equal(rollingResidentRpc("get_resident_balance_summary()").items.find(({ tenancyId }) => tenancyId === open.tenancyId).balanceMinor,
    openOpeningBalance + 3 * openRent);
  assert.equal(sql(`select count(*) from (select journal_transaction_id from public.journal_entries where organization_id=${org}
    group by journal_transaction_id having sum(debit_minor)<>sum(credit_minor)) mismatches;`), "0");
  console.log(JSON.stringify({ postgres, migrations, originalTermCharges: 2, renewedTermCharges: 1, priorTermCaughtUpOnOriginalSchedule: true,
    priorTermLateConnectedPaymentMinor: lateOnlinePayment, priorTermLateExternalPaymentMinor: remainder,
    unchangedRenewedTermReceivableMinor: renewedRent, originalAndRenewedDocumentsVisible: true, renewedSignedVersionPinned: true,
    exactRenewalPdfHistory: ["scheduled", "canceled", "effective"], renewalPdfHiddenWithoutFullManagePermissions: true,
    renewalPdfPicker: { eligible: eligibleIds.length, pages: pages.map(({ length }) => length), exactSelectionAcrossFilters: true,
      staleVersionDenied: true, siblingUnitDenied: true, reservedVersionExcludedUntilCancellation: true },
    ...(amended && { signedAmendedRentMinor: renewedRent, mfaExactApprovalAndRoster: true, oldRateAndPaymentAllocationsPreserved: true,
      exactCancellationReplay: true, reservationAndPdfReleased: true, canceledApprovalIneligible: true }),
    openEndedRecordedTermCharges: recurring.length,
    openEndedReceivableMinor: openOpeningBalance + 3 * openRent, activationAndOpeningBalanceUsePropertyDate: true,
    renewalCreatedNoPaymentAttempt: true, unauthorizedHistoricalReceiptDenied: true,
    unbalancedJournals: 0,
    excluded: [...(amended ? [] : ["changed rate"]), "changed cadence", "roommate liability change", "fixed-to-open term conversion", "real provider settlement"] }));
});
