import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const json = (value) => quote(JSON.stringify(value)) + "::jsonb";
const database = "crecy_reservation_release_fixture";
const disclosure = "esign_consent@1.0.0#260463bcf84a7827";
const binding = "operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef";
const postalAddress = {
  kind: "new", accountingBookId: null, legalName: "Reservation Fixture Landlord", entityType: "individual",
  name: "Reservation Fixture Rental", addressLine1: "10 Fixture Street", addressLine2: "", locality: "Richmond",
  subdivisionCode: "VA", postalCode: "23220", countryCode: "US", timeZone: "America/New_York",
};
const rentalSpace = {
  name: "Suite", type: "basement", bedrooms: 1, bathrooms: 1, entrance: "private",
  kitchen: "private", bathroom: "private", laundry: "shared", utilitiesNotes: "", parkingNotes: "",
};

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const sql = (statement) => psql(database, statement, { script: true });
  const actor = (userId, statement, level = "aal1") => sql(
    `set role authenticated; set request.jwt.claim.sub=${quote(userId)}; set request.jwt.claim.aal=${quote(level)}; ${statement}`,
  );
  const owner = randomUUID();
  const outsider = randomUUID();
  const reviewer = randomUUID();
  const operator = (statement) => actor(owner, statement, "aal2");
  const service = (statement) => sql(`set role service_role; ${statement}`);
  const rpc = (run, call) => JSON.parse(run(`select public.${call};`) || "null");
  sql(`insert into auth.users(id,email,email_confirmed_at) values
    (${quote(owner)},'owner@reservation-fixture.example.invalid',now()),
    (${quote(outsider)},'outsider@reservation-fixture.example.invalid',now()),
    (${quote(reviewer)},'reviewer@reservation-fixture.example.invalid',now());`);
  const { today, tomorrow } = JSON.parse(sql(`select jsonb_build_object('today',local_day,'tomorrow',local_day+1)
    from (select (now() at time zone 'America/New_York')::date local_day) fixture;`));
  const tenancyRevision = (tenancy) => sql(`select xmin::text from public.tenancies where id=${tenancy};`);

  function reservation(label, openingBalanceMinor = 0) {
    const resident = randomUUID();
    const email = `${label}@reservation-fixture.example.invalid`;
    sql(`insert into auth.users(id,email,email_confirmed_at) values (${quote(resident)},${quote(email)},now());`);
    const { organizationId } = rpc(service, `create_organization_as_actor(
      ${quote(owner)},${quote(`Reservation fixture ${label}`)},${quote(`reservation-${label}`)},'self_managing',
      'US','en-US','America/New_York',${quote(binding)},${quote(randomUUID())})`);
    const org = quote(organizationId);
    const { propertyId, unitId } = rpc(operator, `create_homeowner_rental(${org},
      ${json({ property: postalAddress, space: rentalSpace })},${quote(randomUUID())})`);
    const property = quote(propertyId);
    const unit = quote(unitId);
    const agreementId = quote(randomUUID());
    const documentId = randomUUID();
    const versionId = randomUUID();
    const title = `Synthetic signed reservation ${label}`;
    const digest = createHash("sha256").update(title).digest("hex");
    // File metadata stands in for fixture PDF bytes. All execution and filing commands run normally.
    sql(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
        values (${quote(documentId)},${org},${property},${unit},'rental_agreement_source',${quote(title)},${quote(owner)});
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
        values (${quote(versionId)},${org},${quote(documentId)},1,'private-documents',
          ${quote(`organizations/${organizationId}/unit/${unitId}/${versionId}/reservation.pdf`)},
          'application/pdf',128,${quote(digest)},'reservation.pdf',${quote(owner)},'clean');`);
    assert.equal(rpc(operator, `issue_rental_agreement(${org},${agreementId},${unit},${quote(versionId)},
      array[${quote(email)}]::text[],14,true)`).status, "open");
    const sign = (user, name) => rpc(service, `sign_rental_agreement(${quote(user)},${agreementId},${quote(versionId)},
      ${quote(digest)},${quote(name)},${quote(disclosure)},true,true)`);
    assert.equal(sign(owner, "Reservation Fixture Landlord").status, "open");
    assert.equal(sign(resident, "Fixture Resident").status, "executed");
    assert.equal(rpc(operator, `file_executed_rental_agreement(${org},${agreementId})`).documentId, documentId);
    const household = { displayName: "Reservation fixture household", members: [{ firstName: "Fixture", lastName: "Resident",
      email, primaryContact: true, financiallyResponsible: true }] };
    const lease = { source: "operator_supplied", startDate: tomorrow, endDate: "", rentAmountMinor: 120000,
      currencyCode: "USD", rentFrequency: "monthly", signedDocumentId: documentId };
    const activated = rpc(operator, `activate_existing_lease(${org},${property},${unit},${json(household)},${json(lease)},
      ${openingBalanceMinor},${quote(tomorrow)},${quote(randomUUID())})`);
    assert.equal(activated.possessionStatus, "scheduled");
    const tenancy = quote(activated.tenancyId);
    // Model the instant a preexisting scheduled reservation becomes due in this disposable fixture.
    // The signed terms and original charge schedule dates remain pinned to their recorded values.
    sql(`update public.tenancies set possession_start=${quote(today)} where id=${tenancy} and status='scheduled';`);
    const moveIn = (version, action, operation = randomUUID()) => rpc(operator, `record_tenancy_move_in(${org},${tenancy},${version},
      ${quote(operation)},${quote(action)},${quote(today)},null,null,false)`);
    const beforePlan = tenancyRevision(tenancy);
    assert.equal(moveIn(0, "plan").state, "planned");
    assert.notEqual(tenancyRevision(tenancy), beforePlan);
    const noShowKey = randomUUID();
    const noShow = moveIn(1, "no_show", noShowKey);
    assert.equal(noShow.version, 2);
    assert.equal(noShow.state, "no_show");
    const afterNoShow = tenancyRevision(tenancy);
    assert.deepEqual(moveIn(1, "no_show", noShowKey), noShow);
    assert.equal(tenancyRevision(tenancy), afterNoShow);
    const evidence = `Written cancellation record ${label}`;
    const releaseKey = randomUUID();
    const release = (run = operator, version = 2, operation = releaseKey) => rpc(run,
      `release_unstarted_tenancy_reservation(${org},${tenancy},${version},${quote(operation)},${quote(evidence)},true)`);
    const snapshot = () => JSON.parse(sql(`select jsonb_build_object(
      'status',t.status,'leaseStatus',l.status,'termStart',l.start_date,'termEnd',l.end_date,
      'signedVersion',l.signed_document_version_id,'schedule',s.status,'firstDue',s.starts_on,'nextRun',s.next_run_on,
      'filedEpisode',d.tenancy_id,'noShowState',m.state,'handedOverOn',m.handed_over_on,
      'closeouts',(select count(*) from private.tenancy_closeouts c where c.tenancy_id=t.id),
      'charges',(select count(*) from public.charges c where c.tenancy_id=t.id),
      'payments',(select count(*) from public.payments p where p.tenancy_id=t.id),
      'ar',(select coalesce(sum(j.debit_minor-j.credit_minor),0) from public.journal_entries j
        join public.ledger_accounts a on a.id=j.ledger_account_id where j.tenancy_id=t.id and a.account_code='1100'),
      'entries',(select count(*) from public.journal_entries j where j.tenancy_id=t.id),
      'depositRecords',(select count(*) from private.tenancy_deposit_entries e where e.tenancy_id=t.id),
      'audits',(select count(*) from audit.audit_events a where a.resource_id=t.id and a.action_code='tenancy.reservation_released'),
      'events',(select count(*) from private.outbox_events e where e.aggregate_id=t.id and e.event_type='tenancy.reservation_released'),
      'releaseRecords',(select count(*) from private.tenancy_reservation_releases r where r.tenancy_id=t.id))
      from public.tenancies t join public.leases l on l.id=t.lease_id
      join public.charge_schedules s on s.tenancy_id=t.id join private.tenancy_move_in m on m.tenancy_id=t.id
      join public.document_versions v on v.id=l.signed_document_version_id join public.documents d on d.id=v.document_id
      where t.id=${tenancy};`));
    const artifacts = (user = resident) => rpc((statement) => actor(user, statement), `get_rental_agreement_artifacts(${agreementId},null)`);
    const review = (run = operator, reviewOrg = org) => rpc(run, `get_tenancy_reservation_release(${reviewOrg},${tenancy})`);
    return { ...activated, tenancy, org, property, versionId, evidence, release, snapshot, artifacts, review };
  }

  const unfunded = reservation("unfunded");
  const before = unfunded.snapshot();
  const signedBefore = unfunded.artifacts();
  assert.deepEqual(unfunded.review(), { canRelease: true, releasedAt: null, evidenceReference: null });
  assert.equal(signedBefore.source.versionId, unfunded.versionId);
  assert.throws(() => unfunded.release(operator, 1), /MOVE_IN_VERSION_CONFLICT/);
  assert.throws(() => unfunded.release((statement) => actor(owner, statement)), /MFA_REQUIRED/);
  assert.throws(() => unfunded.release((statement) => actor(outsider, statement, "aal2")), /ORGANIZATION_SCOPE_DENIED/);
  assert.deepEqual(unfunded.snapshot(), before);
  const released = unfunded.release();
  assert.equal(released.replayed, false);
  assert.deepEqual(unfunded.release(), { ...released, replayed: true });
  assert.throws(() => unfunded.release(operator, 2, randomUUID()), /RESERVATION_RELEASE_ALREADY_RECORDED/);
  assert.deepEqual(unfunded.review(), {
    canRelease: false, releasedAt: released.releasedAt, evidenceReference: unfunded.evidence,
  });
  assert.deepEqual(unfunded.snapshot(), { ...before, status: "closed", leaseStatus: "terminated", schedule: "ended", nextRun: null,
    closeouts: 0, charges: 0, payments: 0, entries: 0, depositRecords: 0, audits: 1, events: 1, releaseRecords: 1 });
  assert.equal(unfunded.artifacts().evidenceSha256, signedBefore.evidenceSha256);
  assert.equal(unfunded.artifacts().source.versionId, signedBefore.source.versionId);
  assert.throws(() => unfunded.artifacts(outsider), /AGREEMENT_FORBIDDEN/);
  assert.equal(rpc(service, `generate_recurring_charges(${quote(tomorrow)},array[${quote(unfunded.chargeScheduleId)}]::uuid[],
    'reservation-fixture-after-release')`).generatedCount, 0);

  const handedOver = reservation("handed-over");
  const beforeHandover = tenancyRevision(handedOver.tenancy);
  const handover = rpc(operator, `record_tenancy_move_in(${handedOver.org},${handedOver.tenancy},2,
    ${quote(randomUUID())},'handover',${quote(today)},1,'Synthetic key transfer',true)`);
  assert.equal(handover.state, "handed_over");
  assert.notEqual(tenancyRevision(handedOver.tenancy), beforeHandover);
  assert.equal(handedOver.review().canRelease, false);
  assert.throws(() => handedOver.release(operator, handover.version), /RESERVATION_RELEASE_UNAVAILABLE/);

  function assertBlocked(item, financialBlockers) {
    const original = item.snapshot();
    const evidence = item.artifacts().evidenceSha256;
    assert.equal(original.status, "scheduled");
    assert.deepEqual(item.review(), { canRelease: false, releasedAt: null, evidenceReference: null, financialBlockers });
    assert.throws(() => item.release(), /RESERVATION_RELEASE_FINANCIAL_REVIEW_REQUIRED/);
    assert.deepEqual(item.snapshot(), original);
    assert.equal(item.artifacts().evidenceSha256, evidence);
  }
  const accountsReceivable = reservation("receivable", 115);
  assert.equal(accountsReceivable.snapshot().ar, 115);
  assert.equal(accountsReceivable.snapshot().entries, 2);
  assertBlocked(accountsReceivable, ["ledger_entries"]);
  assert.equal(accountsReceivable.review((statement) => actor(outsider, statement, "aal2")), null);
  assert.equal(accountsReceivable.review(operator, unfunded.org), null);
  const reviewerMembership = sql(`insert into public.organization_memberships(organization_id,user_id,role_code,status)
    values(${accountsReceivable.org},${quote(reviewer)},'leasing_agent','active') returning id;`);
  sql(`insert into public.membership_property_scopes(organization_id,membership_id,property_id)
    values(${accountsReceivable.org},${quote(reviewerMembership)},${accountsReceivable.property});`);
  const scopedReviewer = (statement) => actor(reviewer, statement, "aal2");
  assert.deepEqual(accountsReceivable.review(scopedReviewer), { canRelease: false, releasedAt: null, evidenceReference: null });
  assert.throws(() => scopedReviewer(`select private.reservation_release_financial_blockers(${accountsReceivable.org},${accountsReceivable.tenancy});`),
    /permission denied/);

  function prepareOpeningBalance(reservation) {
    const source = randomUUID();
    const version = randomUUID();
    const row = JSON.parse(sql(`select jsonb_build_object('Property',p.name,'Address',p.address_line1,'Country',p.country_code,
      'City',p.locality,'Unit',u.unit_code,'Balance','3500','Effective',${quote(today)})
      from public.tenancies t join public.properties p on p.id=t.property_id join public.units u on u.id=t.unit_id
      where t.id=${reservation.tenancy};`));
    const digest = createHash("sha256").update(JSON.stringify(row)).digest("hex");
    sql(`insert into public.documents(id,organization_id,document_type,title,created_by)
      values(${quote(source)},${reservation.org},'portfolio_import','Synthetic opening balance',${quote(owner)});
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
      values(${quote(version)},${reservation.org},${quote(source)},1,'private-documents',${quote(`${version}/opening-balance.csv`)},
        'text/csv',128,${quote(digest)},'opening-balance.csv',${quote(owner)},'clean');`);
    const { importJobId } = rpc(operator, `create_import_job(${reservation.org},'opening_balances',${quote(source)},
      ${quote(version)},${json(Object.keys(row))},${json([row])},${quote(randomUUID())})`);
    const mapping = { propertyName: "Property", addressLine1: "Address", locality: "City", countryCode: "Country",
      unitCode: "Unit", openingBalanceMinor: "Balance", effectiveDate: "Effective" };
    const prepared = rpc(operator, `validate_opening_balance_import(${quote(importJobId)},${json(mapping)},
      '{"dedupeMode":"strict","dateLocale":"en-US"}'::jsonb)`);
    assert.equal(prepared.status, "ready", JSON.stringify(prepared.errors));
    return () => rpc(operator, `commit_opening_balance_import(${quote(importJobId)},${quote(prepared.validationHash)})`);
  }

  const importedBalance = reservation("imported-balance");
  const beforeBalance = tenancyRevision(importedBalance.tenancy);
  const importBalance = prepareOpeningBalance(importedBalance);
  const imported = importBalance();
  assert.equal(imported.status, "completed");
  assert.deepEqual(importBalance(), imported);
  assert.notEqual(tenancyRevision(importedBalance.tenancy), beforeBalance);
  assert.equal(importedBalance.snapshot().ar, 3500);
  assertBlocked(importedBalance, ["ledger_entries"]);

  const releasedBeforeImport = reservation("released-before-import");
  const commitAfterRelease = prepareOpeningBalance(releasedBeforeImport);
  assert.equal(releasedBeforeImport.release().replayed, false);
  assert.deepEqual(commitAfterRelease(), { status: "failed", error: "OPENING_BALANCE_RESERVATION_RELEASED" });
  assert.equal(releasedBeforeImport.snapshot().entries, 0);

  const posted = reservation("posted-activity");
  assert.equal(posted.review().canRelease, true);
  // Exercise charge generation, then restore the scheduled episode state to
  // model retained posted activity before possession. The release creates no money.
  sql(`update public.tenancies set status='active' where id=${posted.tenancy};`);
  assert.equal(rpc(service, `generate_recurring_charges(${quote(tomorrow)},array[${quote(posted.chargeScheduleId)}]::uuid[],
    'reservation-fixture-posted-activity')`).generatedCount, 1);
  sql(`update public.tenancies set status='scheduled' where id=${posted.tenancy};`);
  assertBlocked(posted, ["charges", "ledger_entries"]);
  sql(`insert into public.payments(organization_id,operating_entity_id,accounting_book_id,receivable_account_id,tenancy_id,
    public_reference,payment_source,amount_minor,currency_code,status)
    select t.organization_id,p.operating_entity_id,p.accounting_book_id,t.receivable_account_id,t.id,
      'PAY-RELEASE-FIXTURE','provider',1500,'USD','created'
    from public.tenancies t join public.properties p on p.id=t.property_id and p.organization_id=t.organization_id
    where t.id=${posted.tenancy};`);
  assertBlocked(posted, ["charges", "payments", "ledger_entries"]);

  const external = reservation("external-deposit");
  const writeDeposit = (version, entry) => rpc(operator, `record_tenancy_deposit_entry(${external.org},${external.tenancy},${version},
    ${quote(randomUUID())},${json({ ...entry, effectiveOn: today })})`);
  const deposit = () => rpc(operator, `get_tenancy_deposit(${external.org},${external.tenancy})`);
  const amountMinor = 25000;
  const beforeObligation = tenancyRevision(external.tenancy);
  writeDeposit(0, { kind: "obligation", amountMinor });
  assert.notEqual(tenancyRevision(external.tenancy), beforeObligation);
  const received = writeDeposit(1, { kind: "receipt", amountMinor, custodian: "Fixture external custodian",
    reference: "Fixture deposit receipt", confirmed: true });
  assert.equal(deposit().heldMinor, String(amountMinor));
  assertBlocked(external, ["deposit_records"]);
  writeDeposit(2, { kind: "refund", amountMinor, targetId: received.entryId, reference: "Fixture external refund receipt", confirmed: true });
  writeDeposit(3, { kind: "obligation", amountMinor: 0, detail: "Fixture cancellation waives deposit obligation" });
  const settledRegister = deposit();
  assert.equal(settledRegister.heldMinor, "0");
  assert.equal(settledRegister.obligationMinor, "0");
  assert.equal(settledRegister.entries.find((entry) => entry.id === received.entryId).remainingMinor, "0");
  assert.equal(external.snapshot().entries, 0);
  assert.equal(external.snapshot().payments, 0);
  assertBlocked(external, ["deposit_records"]);
  assert.deepEqual(deposit(), settledRegister);

  console.log(JSON.stringify({ postgres, migrations, signedNoShowUnfundedRelease: true, exactReplay: true,
    zeroFutureRent: true, historicalSignatureEvidence: true, accountsReceivableReleaseDenied: true,
    heldAndExternallyResolvedDepositReleaseDenied: true, noMoneyMoved: true,
    scopedBlockerCategories: true, foreignAndLeaseOnlyAccessDenied: true, newlyPostedActivityBlocksRelease: true,
    handoverBlocksRelease: true, moveInAndDepositRefreshTenancyRevision: true,
    importedBalanceBlocksRelease: true, releaseBlocksPreparedOpeningBalance: true }));
});
