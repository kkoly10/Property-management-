import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_manual_receipt_adjustments";
const version = "20261211054143";
const key = () => quote(randomUUID());
const json = (value) => quote(JSON.stringify(value)) + "::jsonb";

await withLocalPostgres(async ({ psql, postgres }) => {
  assert.equal(psql("postgres", "show listen_addresses"), "");
  psql("postgres", `create database ${database}`);
  const plan = schemaMigrationPlan({ expandThrough: version });
  const expanded = plan.selected.filter(({ directory }) => directory === "migrations");
  const migration = expanded.at(-1);
  const baseline = replayCurrentSchema(psql, database, { phase: { expandThrough: expanded.at(-2).version } });
  const { sql, command, org, book, property, admin, predecessor, successor, resident, ownerA, today, episode } =
    prepareMaintenancePostgresFixture(psql, database);
  const tenancy = quote(episode.tenancyId);
  const { generatedCount, chargeIds: [chargeId] } = JSON.parse(sql(`set role service_role;
    select public.generate_recurring_charges(${quote(today)},array[${quote(episode.chargeScheduleId)}]::uuid[],${key()});`));
  assert.equal(generatedCount, 1);
  assert.equal(command(admin, `transition_tenancy_closeout(${org},${tenancy},'record_return',0,${quote(today)},true,${key()})`).state, "returned");

  const getReceipt = (who, documentId) => command(who, `get_payment_receipt(${quote(documentId)})`, "aal1");
  const balance = () => command(resident, "get_resident_balance_summary()", "aal1").items
    .find(({ tenancyId }) => tenancyId === episode.tenancyId).balanceMinor;
  const originalBalance = balance();
  const inspectJournal = (id) => sql(`select jsonb_build_object('transaction',to_jsonb(j),
    'entries',(select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e
      where e.organization_id=j.organization_id and e.journal_transaction_id=j.id))
    from public.journal_transactions j where j.organization_id=${org} and j.id=${quote(id)};`);
  const cases = [
    { type: "return", status: "returned", kind: "manual_payment_return", amountMinor: 3000 },
    { type: "reversal", status: "reversed", kind: "manual_payment_reversal", amountMinor: 4500 },
  ];
  const receipts = [];

  for (const { type, status, kind, amountMinor } of cases) {
    const evidence = key();
    sql(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
      select ${evidence},${org},${property},t.unit_id,'payment_evidence','Synthetic manual check evidence',${quote(admin.id)}
      from public.tenancies t where t.organization_id=${org} and t.id=${tenancy};
      insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
        size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
      values(${org},${evidence},1,'private-documents',${quote(`fixture/manual-check-${type}.pdf`)},'application/pdf',128,
        ${quote("a".repeat(64))},'manual-check.pdf',${quote(admin.id)},'clean');`);
    const check = command(admin, `record_manual_payment(${org},${tenancy},'check',${amountMinor},'USD',now(),
      'Synthetic external check received after handback',${evidence},${json([{ chargeId, amountMinor }])},
      ${quote(`SYNTHETIC-CHECK-${type}`)},${key()})`);
    const { paymentId, receiptDocumentId } = check;
    const journalTransactionId = sql(`select p.journal_transaction_id from public.payments p
      where p.organization_id=${org} and p.id=${quote(paymentId)};`);
    const original = getReceipt(resident, receiptDocumentId);
    const posted = inspectJournal(journalTransactionId);
    assert.ok(posted);
    assert.equal(original.documentId, receiptDocumentId);
    assert.equal(original.amountMinor, amountMinor);
    assert.equal(original.allocations[0].amountMinor, amountMinor);
    assert.equal(balance(), originalBalance - amountMinor);

    const correctionReason = "Synthetic staff-only check correction";
    const correct = `reverse_or_correct_payment(${quote(paymentId)},${quote(type)},${quote(correctionReason)},
      'succeeded',1,null,null,${key()})`;
    const corrected = command(admin, correct);
    assert.equal(corrected.paymentStatus, status);
    assert.deepEqual(command(admin, correct), corrected);
    const retained = { ...original, status, allocations: [] };
    assert.deepEqual(getReceipt(resident, receiptDocumentId), retained);
    assert.deepEqual(retained.postedAdjustments, []);
    assert.equal(balance(), originalBalance);
    assert.equal(inspectJournal(journalTransactionId), posted);

    const journal = quote(corrected.correctiveJournalTransactionId);
    const booked = JSON.parse(sql(`select jsonb_build_object('effectiveOn',j.effective_date,
      'originalJournal',j.reversal_of_transaction_id,'receivableDebit',sum(e.debit_minor),
      'totalCredit',sum(e.credit_minor)) from public.journal_transactions j join public.journal_entries e
      on e.organization_id=j.organization_id and e.journal_transaction_id=j.id
      where j.organization_id=${org} and j.id=${journal} and j.accounting_book_id=${book} group by j.id;`));
    assert.equal(booked.originalJournal, journalTransactionId);
    assert.equal(booked.receivableDebit, amountMinor);
    assert.equal(booked.totalCredit, amountMinor);
    receipts.push({ retained, correctionReason, adjustment: { kind, amountMinor, currencyCode: "USD", effectiveOn: booked.effectiveOn } });
  }

  const acl = () => sql(`select jsonb_build_array(oid,proacl) from pg_catalog.pg_proc
    where oid='public.get_payment_receipt(uuid)'::regprocedure;`);
  const financialState = () => sql(`select jsonb_build_object(
    'payments',(select jsonb_agg(to_jsonb(p) order by p.id) from public.payments p where p.organization_id=${org}),
    'receipts',(select jsonb_agg(to_jsonb(d) order by d.id) from public.documents d where d.organization_id=${org} and d.document_type='payment_receipt'),
    'allocations',(select jsonb_agg(to_jsonb(a) order by a.id) from public.payment_allocations a where a.organization_id=${org}),
    'journals',(select jsonb_agg(to_jsonb(j) order by j.id) from public.journal_transactions j where j.organization_id=${org}),
    'entries',(select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e where e.organization_id=${org}),
    'audit',(select count(*) from audit.audit_events a where a.organization_id=${org}),
    'outbox',(select count(*) from private.outbox_events o where o.organization_id=${org}));`);
  const privileges = acl();
  const originalState = financialState();
  sql(migration.sql);
  assert.equal(acl(), privileges);
  for (const { retained, correctionReason, adjustment } of receipts) {
    const authorized = getReceipt(resident, retained.documentId);
    assert.deepEqual(authorized, { ...retained, postedAdjustments: [adjustment] });
    assert.deepEqual(getReceipt(predecessor, retained.documentId), authorized);
    assert.ok(!JSON.stringify(authorized).includes(correctionReason));
    for (const unauthorized of [successor, ownerA]) {
      assert.throws(() => getReceipt(unauthorized, retained.documentId), /RECEIPT_NOT_FOUND/);
    }
  }
  assert.equal(financialState(), originalState);
  assert.equal(balance(), originalBalance);
  const { counts, sha256 } = plan;
  console.log(JSON.stringify({ postgres, baseline, migrations: { counts, sha256 }, migration: migration.file,
    unixSocketOnly: true, formerReceiptAdjustments: receipts.map(({ adjustment }) => adjustment),
    originalBalanceMinor: originalBalance, originalAndCorrectiveJournalsRetained: true,
    exactReplay: true, receiptScopeAndGrantsUnchanged: true, noReadSideEffects: true }));
});
