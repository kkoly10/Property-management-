import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_signed_receivable_balances";
const key = () => quote(randomUUID());
const json = (value) => quote(JSON.stringify(value)) + "::jsonb";

await withLocalPostgres(async ({ psql, postgres }) => {
  assert.equal(psql("postgres", "show listen_addresses"), "");
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, command, admin, predecessor, successor, resident, org, property, separateProperty, today } =
    prepareMaintenancePostgresFixture(psql, database);
  const formerStart = sql("select current_date-10;");

  function activate(site, label, openingMinor) {
    const unit = command(admin, `create_unit(${org},${site},null,${quote(label)},'Fixture rental',1,1,750,${key()})`).unitId;
    const evidence = randomUUID();
    sql(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
      values(${quote(evidence)},${org},${site},${quote(unit)},'signed_lease','Synthetic signed balance fixture',${quote(admin.id)});
      insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,
        sha256_hex,original_filename,uploaded_by,upload_status) values(${org},${quote(evidence)},1,'private-documents',${key()},
        'application/pdf',100,repeat('b',64),'signed-balance-fixture.pdf',${quote(admin.id)},'clean');`);
    const household = json({ displayName: `Synthetic ${label} household`, members: [{ firstName: label, lastName: "Fixture",
      primaryContact: true, financiallyResponsible: true }] });
    const lease = json({ source: "operator_supplied", startDate: formerStart, endDate: "", rentAmountMinor: 110000,
      currencyCode: "USD", rentFrequency: "monthly", signedDocumentId: evidence });
    return command(admin, `activate_existing_lease(${org},${site},${quote(unit)},${household},${lease},${openingMinor},${quote(today)},${key()})`);
  }

  const credit = activate(property, "Former", -50000);
  const debt = activate(quote(separateProperty), "Current", 50000);
  const closeout = command(admin, `transition_tenancy_closeout(${org},${quote(credit.tenancyId)},'record_return',0,${quote(today)},true,${key()})`);
  assert.equal(closeout.state, "returned");

  const relevant = [credit.tenancyId, debt.tenancyId];
  const ledger = () => sql(`select jsonb_build_object(
    'journals',(select jsonb_agg(to_jsonb(t) order by t.id) from public.journal_transactions t where t.organization_id=${org}),
    'entries',(select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e where e.organization_id=${org}),
    'audit',(select count(*) from audit.audit_events a where a.organization_id=${org}),
    'outbox',(select count(*) from private.outbox_events o where o.organization_id=${org}));`);
  const before = ledger();
  const scoped = (who) => command(who, `get_operator_receivables_summary(${org})`, "aal1").items
    .filter(({ tenancyId }) => relevant.includes(tenancyId));
  const summarized = new Map(scoped(admin).map((row) => [row.tenancyId, row]));
  assert.equal(summarized.size, 2);
  const expectedCredit = summarized.get(credit.tenancyId);
  const expectedDebt = summarized.get(debt.tenancyId);
  assert.deepEqual([expectedCredit.balanceMinor, expectedCredit.currencyCode, expectedCredit.tenancyStatus], [-50000, "USD", "closed"]);
  assert.deepEqual([expectedDebt.balanceMinor, expectedDebt.currencyCode, expectedDebt.tenancyStatus], [50000, "USD", "active"]);
  assert.equal(expectedCredit.balanceMinor + expectedDebt.balanceMinor, 0);
  assert.deepEqual(scoped(predecessor), [expectedCredit]);
  assert.deepEqual(scoped(successor), [expectedDebt]);
  assert.throws(() => scoped(resident), /ORGANIZATION_SCOPE_DENIED/);

  const positions = JSON.parse(sql(`select jsonb_object_agg(q.tenancy_id,q.balance) from (
    select e.tenancy_id,sum(e.debit_minor-e.credit_minor) as balance
    from public.journal_entries e join public.ledger_accounts a on a.organization_id=e.organization_id and a.id=e.ledger_account_id
    where e.organization_id=${org} and a.account_code='1100' and e.tenancy_id in (${relevant.map(quote).join(",")})
    group by e.tenancy_id) q;`));
  assert.deepEqual(positions, { [credit.tenancyId]: -50000, [debt.tenancyId]: 50000 });
  assert.equal(sql(`select count(*) from public.journal_transactions t where t.organization_id=${org}
    and t.transaction_type='opening_balance' and t.source_id in (${relevant.map(quote).join(",")});`), "2");
  assert.equal(sql(`select count(*) from (select journal_transaction_id from public.journal_entries where organization_id=${org}
    group by journal_transaction_id having sum(debit_minor-credit_minor)<>0) unbalanced;`), "0");
  assert.equal(ledger(), before);
  console.log(JSON.stringify({ postgres, migrations, unixSocketOnly: true, formerTenancyCreditMinor: expectedCredit.balanceMinor,
    currentTenancyReceivableMinor: expectedDebt.balanceMinor, currency: "USD", openingJournals: 2,
    separatelyScopedAndBalanced: true, matchingLedgerReadback: true }));
});
