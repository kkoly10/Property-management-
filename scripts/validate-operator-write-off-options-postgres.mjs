import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_operator_write_off_options";
const key = () => quote(randomUUID());
const json = (value) => quote(JSON.stringify(value)) + "::jsonb";
const nullable = (value) => value ? quote(value) : "null";

await withLocalPostgres(async ({ psql, postgres }) => {
  assert.equal(psql("postgres", "show listen_addresses"), "");
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, command, admin, successor, resident, org, property, separateProperty, episode, today } =
    prepareMaintenancePostgresFixture(psql, database);
  const selected = quote(episode.tenancyId);

  function activate(site, label) {
    const unit = quote(command(admin, `create_unit(${org},${site},null,${quote(label)},'Fixture rental',1,1,750,${key()})`).unitId);
    const evidence = randomUUID();
    sql(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
      values(${quote(evidence)},${org},${site},${unit},'signed_lease','Synthetic private evidence title',${quote(admin.id)});
      insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,
        sha256_hex,original_filename,uploaded_by,upload_status) values(${org},${quote(evidence)},1,'private-documents',${key()},
        'application/pdf',100,repeat('b',64),'fixture.pdf',${quote(admin.id)},'clean');`);
    const start = sql("select current_date-10;");
    const household = json({ displayName: `Synthetic ${label} household`, members: [{ firstName: label, lastName: "Fixture",
      primaryContact: true, financiallyResponsible: true }] });
    const lease = json({ source: "operator_supplied", startDate: start, endDate: "", rentAmountMinor: 110000,
      currencyCode: "USD", rentFrequency: "monthly", signedDocumentId: evidence });
    return command(admin, `activate_existing_lease(${org},${site},${unit},${household},${lease},0,${quote(today)},${key()})`);
  }

  const beyond = Array.from({ length: 25 }, (_, index) => activate(property, `Fixture-${index.toString().padStart(2, "0")}`));
  const outside = activate(quote(separateProperty), "Outside property");
  const schedules = [episode, ...beyond, outside].map(({ chargeScheduleId }) => quote(chargeScheduleId)).join(",");
  const generated = JSON.parse(sql(`set role service_role;
    select public.generate_recurring_charges(${quote(today)},array[${schedules}]::uuid[],${key()});`));
  assert.equal(generated.generatedCount, 27);
  const originalChargeId = sql(`select c.id from public.charges c where c.organization_id=${org} and c.tenancy_id=${selected};`);
  const outsideChargeId = sql(`select c.id from public.charges c where c.organization_id=${org} and c.tenancy_id=${quote(outside.tenancyId)};`);
  const original = quote(originalChargeId);
  assert.equal(command(admin, `transition_tenancy_closeout(${org},${selected},'record_return',0,${quote(today)},true,${key()})`).state, "returned");

  // Each extra tied charge has its own balanced journal copied from the fixture's booked charge.
  sql(`begin;
    with base as (select * from public.charges where organization_id=${org} and id=${original}),
    ids as materialized (select gen_random_uuid() as journal_id,gen_random_uuid() as charge_id from generate_series(1,25)),
    posted as (insert into public.journal_transactions(id,organization_id,operating_entity_id,accounting_book_id,
      transaction_type,effective_date,source_type,source_id,idempotency_key,currency_code)
      select i.journal_id,j.organization_id,j.operating_entity_id,j.accounting_book_id,j.transaction_type,j.effective_date,
        j.source_type,i.charge_id,'fixture-write-off:'||i.journal_id,j.currency_code
      from base b join public.journal_transactions j on j.organization_id=b.organization_id and j.id=b.journal_transaction_id
      cross join ids i returning id),
    filed as (insert into public.charges(id,organization_id,accounting_book_id,receivable_account_id,tenancy_id,charge_type,
      description,due_date,amount_minor,currency_code,journal_transaction_id,created_at)
      select i.charge_id,b.organization_id,b.accounting_book_id,b.receivable_account_id,b.tenancy_id,b.charge_type,
        'Synthetic opening charge',b.due_date,b.amount_minor,b.currency_code,j.id,b.created_at
      from base b cross join ids i join posted j on j.id=i.journal_id returning id)
    insert into public.journal_entries(journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,debit_minor,
      credit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo)
    select j.id,e.organization_id,e.accounting_book_id,e.ledger_account_id,e.debit_minor,e.credit_minor,e.property_id,e.unit_id,
      e.tenancy_id,e.receivable_account_id,'Synthetic tied booked charge'
    from base b join public.journal_entries e on e.organization_id=b.organization_id and e.journal_transaction_id=b.journal_transaction_id
    cross join posted j;
    commit;`);

  function invite(role) {
    const who = { id: randomUUID(), email: `${role}@write-off-fixture.example.invalid` };
    sql(`insert into auth.users(id,email,email_confirmed_at) values(${quote(who.id)},${quote(who.email)},now());`);
    const token = createHash("sha256").update(randomUUID()).digest("hex");
    command(admin, `invite_staff_member(${org},${quote(who.id)},${quote(who.email)},${quote(role)},
      array[${property}]::uuid[],now(),null,false,'en-US',${quote(token)},${quote(token.slice(0, 10))},'Scoped fixture staff',${key()})`);
    command(who, `accept_staff_invitation(${quote(token)})`);
    return who;
  }
  const finance = invite("accountant");
  const auditor = invite("read_only_auditor");
  const page = (who, { tenancy, after } = {}) => command(who,
    `get_operator_write_off_options(${org},${nullable(tenancy)},${nullable(after)},25)`, "aal1");
  const snapshot = () => sql(`select jsonb_build_object(
    'journal',(select jsonb_agg(to_jsonb(j) order by j.id) from public.journal_transactions j where j.organization_id=${org}),
    'entries',(select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e where e.organization_id=${org}),
    'charges',(select jsonb_agg(to_jsonb(c) order by c.id) from public.charges c where c.organization_id=${org}),
    'audit',(select count(*) from audit.audit_events a where a.organization_id=${org}),
    'outbox',(select count(*) from private.outbox_events o where o.organization_id=${org}));`);
  const before = snapshot();
  const first = page(finance);
  const second = page(finance, { after: first.nextId });
  assert.deepEqual([first.total, first.tenancies.length, second.tenancies.length], [26, 25, 1]);
  assert.deepEqual(first.charges, []);
  assert.equal(new Set([...first.tenancies, ...second.tenancies].map(({ tenancyId }) => tenancyId)).size, 26);
  assert.equal(page(finance, { after: outside.tenancyId }).unavailable, true);
  const scoped = page(finance, { tenancy: episode.tenancyId });
  const older = page(finance, { tenancy: episode.tenancyId, after: scoped.nextId });
  assert.deepEqual([scoped.total, scoped.charges.length, older.charges.length], [26, 25, 1]);
  assert.equal(scoped.selected.tenancyStatus, "closed");
  const legacy = command(admin, `get_manual_payment_options(${org})`, "aal1").tenancies.find((row) => row.tenancyId === episode.tenancyId);
  assert.deepEqual([...scoped.charges, ...older.charges].sort((a, b) => a.chargeId.localeCompare(b.chargeId)),
    legacy.charges.map(({ chargeId, description, dueDate, remainingMinor }) => ({ chargeId, description, dueDate, remainingMinor }))
      .sort((a, b) => a.chargeId.localeCompare(b.chargeId)));
  assert.ok(!JSON.stringify([first, scoped, older]).includes("evidence"));
  for (const who of [auditor, successor]) assert.equal(page(who, { tenancy: episode.tenancyId }).unavailable, true);
  assert.equal(page(finance, { tenancy: episode.tenancyId, after: outsideChargeId }).unavailable, true);
  assert.throws(() => page(resident), /ORGANIZATION_SCOPE_DENIED/);
  assert.equal(snapshot(), before);

  const write = `write_off_receivable(${org},${selected},array[${original}]::uuid[],'Synthetic elected write-off',${key()})`;
  const written = command(finance, write);
  assert.deepEqual(command(finance, write), written);
  assert.equal(written.chargeCount, 1);
  assert.equal(written.writtenOffMinor, legacy.charges.find(({ chargeId }) => chargeId === originalChargeId).remainingMinor);
  const after = snapshot();
  assert.equal(page(finance, { tenancy: episode.tenancyId, after: originalChargeId }).unavailable, true);
  assert.equal(page(finance, { tenancy: episode.tenancyId }).total, 25);
  assert.equal(snapshot(), after);
  assert.equal(sql(`select count(*) from (select journal_transaction_id from public.journal_entries where organization_id=${org}
    group by journal_transaction_id having sum(debit_minor-credit_minor)<>0) invalid;`), "0");
  console.log(JSON.stringify({ postgres, migrations, tenancyPages: [25, 1], closedChargePages: [25, 1],
    oldChargeDisplayParity: true, evidenceExcluded: true, foreignCursorAndFinanceReadDenied: true,
    writtenOffMinor: written.writtenOffMinor, balanced: true, replay: true, readOnly: true }));
});
