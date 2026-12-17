import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_manual_payment_reference_history";
const key = () => quote(randomUUID());
const json = (value) => quote(JSON.stringify(value)) + "::jsonb";
const originalReference = "SYNTHETIC-ORIGINAL-CHECK";
const correctedReference = "SYNTHETIC-CORRECTED-CHECK";
const amount = 110000;

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, actor, command, org, property, admin, successor, resident, today, episode } =
    prepareMaintenancePostgresFixture(psql, database);
  const tenancy = quote(episode.tenancyId);
  const { generatedCount, chargeIds: [chargeId] } = JSON.parse(sql(`set role service_role;
    select public.generate_recurring_charges(${quote(today)},array[${quote(episode.chargeScheduleId)}]::uuid[],${key()});`));
  assert.equal(generatedCount, 1);
  const handback = command(admin, `transition_tenancy_closeout(${org},${tenancy},'record_return',0,${quote(today)},true,${key()})`);
  assert.equal(handback.state, "returned");

  const evidence = key();
  sql(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
    select ${evidence},${org},${property},t.unit_id,'payment_evidence','Synthetic check evidence',${quote(admin.id)}
    from public.tenancies t where t.organization_id=${org} and t.id=${tenancy};
    insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,
      sha256_hex,original_filename,uploaded_by,upload_status) values(${org},${evidence},1,'private-documents',
      'fixture/ordinary-check.pdf','application/pdf',128,${quote("a".repeat(64))},'ordinary-check.pdf',${quote(admin.id)},'clean');`);
  const { paymentId, receiptDocumentId, publicReference } = command(admin, `record_manual_payment(
    ${org},${tenancy},'check',${amount},'USD',now(),'Synthetic external check received after handback',
    ${evidence},${json([{ chargeId, amountMinor: amount }])},${quote(originalReference)},${key()})`);
  const payment = quote(paymentId);
  const receipt = quote(receiptDocumentId);

  const auditor = { id: randomUUID(), email: "read-only-check-history@fixture.example.invalid" };
  sql(`insert into auth.users(id,email,email_confirmed_at) values(${quote(auditor.id)},${quote(auditor.email)},now());`);
  const token = createHash("sha256").update(randomUUID()).digest("hex");
  const invited = command(admin, `invite_staff_member(${org},${quote(auditor.id)},${quote(auditor.email)},'read_only_auditor',
    array[${property}]::uuid[],now(),null,false,'en-US',${quote(token)},${quote(token.slice(0, 10))},'Synthetic read-only reviewer',${key()})`);
  assert.equal(command(auditor, `accept_staff_invitation(${quote(token)})`).membershipId, invited.membershipId);
  const otherWorkspace = quote(JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(${quote(admin.id)},
    'Second reference history fixture','second-reference-history-fixture','property_manager','US','en-US','America/New_York',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${key()});`)).organizationId);

  const detail = (user, selected = org) => command(user, `get_payment_detail(${selected},${payment})`, "aal1");
  const residentReceipt = () => command(resident, `get_payment_receipt(${receipt})`, "aal1");
  const residentBalances = () => command(resident, "get_resident_balance_summary()", "aal1");
  const economics = () => sql(`select jsonb_build_object(
    'payment',to_jsonb(p)-array['version','updated_at','manual_reason','manual_external_reference'],
    'receipt',(select to_jsonb(d) from public.documents d where d.organization_id=p.organization_id and d.id=p.receipt_document_id),
    'journal',(select to_jsonb(j) from public.journal_transactions j where j.organization_id=p.organization_id and j.id=p.journal_transaction_id),
    'bookTransactions',(select count(*) from public.journal_transactions j where j.organization_id=p.organization_id and j.accounting_book_id=p.accounting_book_id),
    'entries',(select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e
      where e.organization_id=p.organization_id and e.journal_transaction_id=p.journal_transaction_id),
    'allocations',(select jsonb_agg(to_jsonb(a) order by a.id) from public.payment_allocations a
      where a.organization_id=p.organization_id and a.payment_id=p.id),
    'charge',(select to_jsonb(c) from public.charges c where c.organization_id=p.organization_id and c.id=${quote(chargeId)}))
    from public.payments p where p.organization_id=${org} and p.id=${payment};`);
  const initial = economics();
  const originalReceipt = residentReceipt();
  const balances = residentBalances();
  assert.equal(originalReceipt.documentId, receiptDocumentId);
  assert.equal(originalReceipt.externalReference, originalReference);
  assert.equal(originalReceipt.amountMinor, amount);
  assert.equal(detail(admin).corrections.length, 0);

  const correct = (version, reason, changes, idempotency = key()) =>
    `reverse_or_correct_payment(${payment},'metadata_correction',${quote(reason)},'succeeded',${version},null,${json(changes)},${idempotency})`;
  const firstCall = correct(1, "Correct synthetic check number", { externalReference: correctedReference });
  const first = command(admin, firstCall);
  assert.deepEqual(command(admin, firstCall), first);
  const note = command(admin, correct(2, "Correct a note only", { manualReason: "Synthetic note was reviewed" }));
  const cleared = command(admin, correct(3, "Clear unmatched synthetic check reference", { externalReference: "" }));
  for (const [result, version] of [[first, 2], [note, 3], [cleared, 4]]) {
    assert.equal(result.version, version);
    assert.equal(result.correctiveJournalTransactionId, null);
  }

  const manager = detail(admin);
  const readOnly = detail(auditor);
  assert.equal(manager.receiptDocumentId, receiptDocumentId);
  assert.equal(manager.publicReference, publicReference);
  assert.equal(manager.externalReference, null);
  assert.deepEqual(manager.corrections.map(({ version, referenceChange }) => [version, referenceChange]), [
    [2, { before: originalReference, after: correctedReference }],
    [3, undefined],
    [4, { before: correctedReference, after: null }],
  ]);
  const publicTimeline = manager.corrections.map((correction) => {
    const item = { ...correction };
    delete item.referenceChange;
    return item;
  });
  assert.deepEqual(readOnly.corrections, publicTimeline);
  assert.equal(readOnly.canCorrect, false);
  assert.doesNotMatch(JSON.stringify(readOnly), /SYNTHETIC-(ORIGINAL|CORRECTED)-CHECK/);
  assert.throws(() => detail(successor), /PAYMENT_NOT_FOUND/);
  assert.throws(() => detail(admin, otherWorkspace), /PAYMENT_NOT_FOUND/);
  assert.throws(() => actor(admin, `set crecy.active_organization_id=${otherWorkspace};
    select public.get_payment_detail(${org},${payment});`), /ORGANIZATION_SCOPE_DENIED/);
  assert.deepEqual(residentReceipt(), { ...originalReceipt, reason: "Synthetic note was reviewed", externalReference: null });
  assert.deepEqual(residentBalances(), balances);
  assert.equal(economics(), initial);
  assert.equal(sql(`select count(*) from audit.audit_events where organization_id=${org} and resource_id=${payment}
    and action_code='payment.corrected';`), "3");
  assert.equal(sql(`select count(*) from private.outbox_events where organization_id=${org} and aggregate_id=${payment}
    and event_type='payment.corrected';`), "3");

  // Exercise a historical audit shape that omitted a key. Missing evidence must not become a cleared reference.
  sql(`insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,
    correlation_id,reason,before_data,after_data) values(${org},${quote(admin.id)},'user','payment.corrected','payment',
      ${payment},${key()},'Synthetic legacy correction without prior field','{}'::jsonb,
      '{"correctionType":"metadata_correction","status":"succeeded","version":5,"externalReference":null}'::jsonb);`);
  const legacy = detail(admin).corrections.find(({ version }) => version === 5);
  assert.ok(legacy);
  assert.equal(Object.hasOwn(legacy, "referenceChange"), false);

  console.log(JSON.stringify({ postgres, migrations, amountMinor: amount, formerTenancy: handback.state,
    exactReceiptRetained: true, recordedReferenceChanges: 2, noteOnlyUnchanged: true, explicitClear: true,
    missingAuditKeyOmitted: true, readOnlyStaffUnchanged: true, unrelatedPropertyDenied: true, wrongWorkspaceDenied: true,
    residentReceiptScopeUnchanged: true, noJournalOrAllocationChange: true, correctionEvents: 3 }));
});
