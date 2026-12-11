import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_operator_payment_register";
const nullable = (value) => value == null ? "null" : quote(value);
const ids = (items) => items.map(({ paymentId }) => paymentId);

await withLocalPostgres(async ({ psql, postgres }) => {
  assert.equal(psql("postgres", "show listen_addresses"), "");
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, command, actor, admin, predecessor, successor, previousStaff, nextStaff, resident, org, episode, separateProperty, today } =
    prepareMaintenancePostgresFixture(psql, database);
  sql(`update public.organization_memberships set role_code='accountant' where id=${quote(previousStaff.membershipId)};
    update public.organization_memberships set role_code='accountant' where id=${quote(nextStaff.membershipId)};`);
  const scopedTenancy = quote(episode.tenancyId);
  const property = quote(separateProperty);
  const { unitId } = command(admin, `create_unit(${org},${property},null,'201','Apartment',1,1,620,'register-other-unit')`);
  const unit = quote(unitId);
  const document = quote(randomUUID());
  sql(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
    values(${document},${org},${property},${unit},'signed_lease','Synthetic register lease',${quote(admin.id)});
    insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,
      sha256_hex,original_filename,uploaded_by,upload_status)
    values(${org},${document},1,'private-documents','fixtures/operator-payment-register.pdf','application/pdf',100,
      repeat('f',64),'operator-payment-register.pdf',${quote(admin.id)},'clean');`);
  const other = command(admin, `activate_existing_lease(${org},${property},${unit},
    '{"displayName":"Other register household","members":[{"firstName":"Other","lastName":"Renter","email":"register-other@example.invalid","primaryContact":true,"financiallyResponsible":true}]}'::jsonb,
    jsonb_build_object('source','operator_supplied','startDate',${quote(today)},'endDate','','rentAmountMinor',100000,
      'currencyCode','USD','rentFrequency','monthly','signedDocumentId',${document}),0,null,'register-other-activate')`);
  const otherTenancy = quote(other.tenancyId);

  function insertPayments(tenancy, selectValues) {
    return sql(`insert into public.payments(organization_id,operating_entity_id,accounting_book_id,receivable_account_id,
      tenancy_id,public_reference,payment_source,amount_minor,currency_code,status,received_at,manual_external_reference)
    select t.organization_id,p.operating_entity_id,p.accounting_book_id,t.receivable_account_id,t.id,
      v.reference,v.source,500,'USD',v.status::public.payment_status,v.received_at::timestamptz,v.external_reference
    from public.tenancies t join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
    cross join (${selectValues}) v(reference,source,status,received_at,external_reference)
    where t.organization_id=${org} and t.id=${tenancy} returning id;`);
  }

  const timestamp = "2026-12-08T12:00:00.123456+00:00";
  const tie = `${quote(timestamp)}::text`;
  insertPayments(scopedTenancy, `select 'PAY-REGISTER-'||n,'check','succeeded',${tie},null::text from generate_series(1,1001) n`);
  const awaiting = insertPayments(scopedTenancy, `values('PAY-REGISTER-PENDING','provider','pending',null,null)`);
  const oldest = insertPayments(scopedTenancy, `values('PAY-REGISTER-OLDER','check','succeeded','2026-11-01T12:00:00Z','BANK-TRACE-75')`);
  const foreign = insertPayments(otherTenancy, `values('PAY-REGISTER-FOREIGN','external_bank_transfer','returned',${tie},'bAnK-trace-75')`);
  insertPayments(otherTenancy, `values('PAY-REGISTER-PREFIX','check','succeeded',${tie},'BANK-TRACE-750')`);

  const register = (who, { reference = null, after = null, afterDate = null, limit = 25 } = {}) => command(who,
    `get_operator_payment_register(${org},${nullable(reference)},${nullable(after)},${nullable(afterDate)},${limit})`, "aal1");
  const first = register(predecessor);
  assert.equal(first.total, 1003);
  assert.equal(first.items.length, 25);
  assert.equal(first.collected, 1002);
  assert.equal(first.review, 1);
  assert.equal(first.items[0].paymentId, awaiting);
  assert.equal(first.items[0].receivedAt, null);
  assert.equal(first.items[1].receivedAt, timestamp);
  assert.deepEqual(register(predecessor, { after: awaiting, afterDate: "unrecorded" }).items[0], first.items[1]);

  const firstCursor = first.items.at(-1);
  assert.equal(register(predecessor, { after: firstCursor.paymentId, afterDate: "unrecorded" }).invalidPage, true);
  assert.equal(register(predecessor, { after: foreign, afterDate: timestamp }).invalidPage, true);
  const scopes = register(predecessor, { reference: " bank-trace-75 " });
  assert.deepEqual(ids(scopes.items), [oldest]);
  assert.equal(scopes.collected, first.collected);
  assert.equal(scopes.review, first.review);
  assert.deepEqual(ids(register(admin, { reference: "bank-trace-75" }).items), [foreign, oldest]);
  assert.equal(register(admin, { reference: "bank-trace-75" }).review, 2);
  assert.deepEqual(ids(register(successor, { reference: "bank-trace-75" }).items), [foreign]);
  assert.equal(register(predecessor, { reference: "bank-trace-75", after: firstCursor.paymentId, afterDate: timestamp }).invalidPage, true);
  assert.throws(() => register(resident), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => register(predecessor, { limit: 51 }), /INVALID_PAYMENT_REGISTER_REQUEST/);
  for (const role of ["anon", "service_role"]) {
    assert.throws(() => sql(`set role ${role}; select public.get_operator_payment_register(null,null,null,null,25);`), /permission denied/);
  }

  const inserted = insertPayments(scopedTenancy, `values('PAY-REGISTER-NEW','provider','created',null,null)`);
  let page = register(predecessor, { after: firstCursor.paymentId, afterDate: firstCursor.receivedAt });
  assert.equal(page.start, 26);
  assert.equal(page.total, 1004);
  const pages = [first.items, page.items];
  while (page.start + page.items.length < page.total) {
    const cursor = page.items.at(-1);
    page = register(predecessor, { after: cursor.paymentId, afterDate: cursor.receivedAt });
    assert.equal(page.invalidPage, false);
    pages.push(page.items);
  }
  const walked = ids(pages.flat());
  assert.equal(walked.length, 1003);
  assert.equal(new Set(walked).size, 1003);
  assert.equal(walked.at(-1), oldest);
  assert.ok(!walked.includes(inserted) && !walked.includes(foreign));
  assert.equal(command(predecessor, `get_payment_detail(${org},${quote(oldest)})`, "aal1").paymentId, oldest);
  assert.throws(() => command(successor, `get_payment_detail(${org},${quote(oldest)})`, "aal1"), /PAYMENT_NOT_FOUND/);

  const old = command(predecessor, `get_operator_payment_summary(${org})`, "aal1").items;
  const sample = register(predecessor);
  assert.deepEqual(new Set(ids(old)), new Set([inserted, ...walked]));
  assert.equal(old.filter(({ status }) => status === "succeeded").length, sample.collected);
  assert.equal(sample.review, 2);
  const previousBytes = Buffer.byteLength(JSON.stringify(old));
  const pageBytes = Buffer.byteLength(JSON.stringify(sample));
  assert.ok(previousBytes > pageBytes * 20);

  sql(`update public.organization_memberships set status='revoked' where id=${quote(previousStaff.membershipId)};`);
  assert.throws(() => register(predecessor), /ORGANIZATION_SCOPE_DENIED/);
  const foreignOrg = "00000000-0000-4000-8000-000000000042";
  assert.throws(() => actor(admin, `set crecy.active_organization_id=${quote(foreignOrg)};
    select public.get_operator_payment_register(${org},null,null,null,25);`, "aal1"), /ORGANIZATION_SCOPE_DENIED/);

  console.log(JSON.stringify({ postgres, migrations, unixSocketOnly: true, distinctPayments: walked.length,
    pages: pages.length, returnedRows: sample.items.length, previousBytes, pageBytes, exactScopedReference: true,
    exactHistoricalDetail: true, tiedMicrosecondAndNullCursor: true, currentRankAfterInserting: true,
    oldSummaryScopeAndCountsMatch: true, staleFilteredAndRevokedScopeDenied: true }));
});
