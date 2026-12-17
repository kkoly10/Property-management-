import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_signed_receivable_balances";
const verifyPages = process.argv.includes("--pages");
const key = () => quote(randomUUID());
const json = (value) => quote(JSON.stringify(value)) + "::jsonb";

await withLocalPostgres(async ({ psql, postgres }) => {
  assert.equal(psql("postgres", "show listen_addresses"), "");
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, actor, command, admin, predecessor, successor, resident, org, property, separateProperty, today } =
    prepareMaintenancePostgresFixture(psql, database);
  const formerStart = sql("select current_date-10;");

  function activate(site, label, openingMinor, currencyCode = "USD") {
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
      currencyCode, rentFrequency: "monthly", signedDocumentId: evidence });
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

  if (!verifyPages) return;

  const secondProperty = quote(separateProperty);
  sql(`update public.properties set name='Tied balance properties' where organization_id=${org}
    and id in (${property},${secondProperty});`);
  for (let index = 1; index <= 13; index += 1) {
    for (const site of [property, secondProperty]) activate(site, `Tie-${index.toString().padStart(2, "0")}`, 0);
  }
  const closedWithoutCharge = activate(property, "Closed with no charge", 0);
  const closedWithCharge = activate(property, "Closed with open charge", -110000);
  const openCharge = JSON.parse(sql(`set role service_role; select public.generate_recurring_charges(${quote(today)},
    array[${quote(closedWithCharge.chargeScheduleId)}]::uuid[],${key()});`));
  assert.equal(openCharge.generatedCount, 1);
  for (const { tenancyId } of [closedWithoutCharge, closedWithCharge]) assert.equal(command(admin,
    `transition_tenancy_closeout(${org},${quote(tenancyId)},'record_return',0,${quote(today)},true,${key()})`).state, "returned");

  const canadian = command(admin, `create_operating_entity_and_book(${org},'Canadian fixture Ltd','Canadian fixture','CA',
    'company','CAD','Canadian fixture book',${key()})`);
  const canadianProperty = quote(command(admin, `create_property(${org},${quote(canadian.operatingEntityId)},
    ${quote(canadian.accountingBookId)},'CA_NATIONAL','Canada balance fixture','multifamily','101 Fixture Street',
    null,'Toronto','ON','M5V 2T6','CA','America/Toronto',${key()})`).propertyId);
  activate(canadianProperty, "CAD debt", 9325, "CAD");
  activate(canadianProperty, "CAD credit", -7500, "CAD");

  const auditor = { id: randomUUID(), email: "read-only-balance-fixture@example.invalid" };
  sql(`insert into auth.users(id,email,email_confirmed_at) values(${quote(auditor.id)},${quote(auditor.email)},now());`);
  const token = createHash("sha256").update(randomUUID()).digest("hex");
  const invitation = command(admin, `invite_staff_member(${org},${quote(auditor.id)},${quote(auditor.email)},'read_only_auditor',
    array[${property}]::uuid[],now()-interval '1 day',null,false,'en-US',${quote(token)},${quote(token.slice(0, 10))},
    'Read-only balance fixture',${key()})`);
  command(auditor, `accept_staff_invitation(${quote(token)})`);
  const secondWorkspace = quote(JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(${quote(admin.id)},
    'Second balance fixture','separate-receivable-pages','property_manager','US','en-US','America/New_York',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${key()});`)).organizationId);

  const readback = ledger();
  const legacy = (who) => command(who, `get_operator_receivables_summary(${org})`, "aal1").items;
  const nullable = (value) => value ? quote(value) : "null";
  const page = (who, { site = "null", after, focus, limit = 25 } = {}) => command(who,
    `get_operator_receivable_page(${org},${site},${nullable(after)},${nullable(focus)},${limit})`, "aal1");
  const known = legacy(admin).sort((a, b) => a.tenancyId.localeCompare(b.tenancyId));
  const first = page(admin);
  assert.equal(first.items.length, 25);
  assert.equal(first.total, known.length);
  assert.ok(first.nextId);
  const second = page(admin, { after: first.nextId });
  assert.equal(second.nextId, null);
  const returned = [...first.items, ...second.items];
  assert.equal(new Set(returned.map(({ tenancyId }) => tenancyId)).size, known.length);
  assert.deepEqual(returned.toSorted((a, b) => a.tenancyId.localeCompare(b.tenancyId)), known);
  assert.ok(returned.some((row, index) => row.unitCode.startsWith("Tie-")
    && row.unitCode === returned[index + 1]?.unitCode && row.tenancyId < returned[index + 1].tenancyId));
  assert.ok(!returned.some(({ tenancyId }) => tenancyId === closedWithoutCharge.tenancyId));
  assert.ok(returned.some(({ tenancyId, balanceMinor, nextDueStatus }) =>
    tenancyId === closedWithCharge.tenancyId && balanceMinor === 0 && nextDueStatus === "open"));

  const expectedTotals = [{ currencyCode: "CAD", outstandingMinor: 9325, creditMinor: 7500 },
    { currencyCode: "USD", outstandingMinor: 50000, creditMinor: 50000 }];
  assert.deepEqual(first.totals, expectedTotals);
  assert.deepEqual(second.totals, expectedTotals);
  const filtered = page(admin, { site: property });
  assert.ok(filtered.total < first.total);
  assert.deepEqual(filtered.totals, expectedTotals);
  const tied = page(admin, { after: first.items.find(({ unitCode }) => unitCode === "Tie-01").tenancyId, limit: 1 });
  assert.equal(tied.items[0].unitCode, "Tie-01");
  const older = second.items.at(-1);
  assert.deepEqual(page(admin, { focus: older.tenancyId }).items, [older]);
  assert.equal(page(admin, { site: property, after: debt.tenancyId }).unavailable, true);
  assert.equal(page(predecessor, { site: secondProperty }).unavailable, true);
  assert.equal(page(predecessor, { focus: debt.tenancyId }).unavailable, true);
  assert.equal(page(predecessor, { after: debt.tenancyId }).unavailable, true);
  assert.deepEqual(page(auditor), page(predecessor));
  assert.deepEqual(page(auditor).totals, [{ currencyCode: "USD", outstandingMinor: 0, creditMinor: 50000 }]);
  assert.throws(() => page(resident), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => actor(admin, `set crecy.active_organization_id=${secondWorkspace};
    select public.get_operator_receivable_page(${org},null,null,null,25);`, "aal1"), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => page(admin, { limit: 51 }), /INVALID_RECEIVABLE_PAGE_REQUEST/);
  assert.equal(ledger(), readback);

  sql(`update public.organization_memberships set ends_at=now()-interval '1 second' where id=${quote(invitation.membershipId)};`);
  assert.throws(() => page(auditor), /ORGANIZATION_SCOPE_DENIED/);
  console.log(JSON.stringify({ postgres, migrations, unixSocketOnly: true, rows: returned.length,
    pageSizes: [first.items.length, second.items.length], workspaceTotals: expectedTotals, oldSummaryParity: true,
    exactFocusAndTiedCursor: true, closedDuePolicy: true, authorizedAndRevokedStaff: true,
    wrongWorkspaceAndPropertyDenied: true, noJournalAuditOrOutboxChange: true }));
});
