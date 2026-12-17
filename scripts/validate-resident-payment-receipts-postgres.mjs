import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { seedResidentPaymentReceipts } from "./resident-payment-receipt-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_resident_payment_receipts";

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const fixture = prepareMaintenancePostgresFixture(psql, database);
  const { sql, command, resident, admin, org } = fixture;
  const incoming = { id: randomUUID(), email: "incoming-receipt@example.invalid" };
  sql(`insert into auth.users(id,email,email_confirmed_at) values(${quote(incoming.id)},${quote(incoming.email)},now());`);
  const { receipts, newReceipt, accounting, originalTenancyId, incomingTenancyId } = seedResidentPaymentReceipts(fixture, incoming);
  const page = (who, after = null, limit = 20) => command(who,
    `get_resident_payment_receipt_page(${after === null ? "null" : quote(after)},${limit})`, "aal1");
  const balances = (who) => command(who, "get_resident_balance_summary()", "aal1");
  const exactReceipt = (who, id) => command(who, `get_payment_receipt(${quote(id)})`, "aal1");
  const before = accounting();
  const formerBalance = balances(resident);
  const incomingBalance = balances(incoming);
  assert.deepEqual(formerBalance.items.map(({ tenancyId, tenancyStatus, balanceMinor }) => [tenancyId, tenancyStatus, balanceMinor]),
    [[originalTenancyId, "closed", 107400]]);
  assert.deepEqual(incomingBalance.items.map(({ tenancyId, tenancyStatus, balanceMinor }) => [tenancyId, tenancyStatus, balanceMinor]),
    [[incomingTenancyId, "active", 119900]]);

  const first = page(resident);
  const second = page(resident, first.nextId);
  const all = [...first.items, ...second.items];
  assert.equal(first.items.length, 20);
  assert.equal(first.nextId, receipts[19].paymentId);
  assert.equal(second.nextId, null);
  assert.deepEqual(all.map(({ paymentId, receiptDocumentId }) => [paymentId, receiptDocumentId]),
    receipts.map(({ paymentId, receiptDocumentId }) => [paymentId, receiptDocumentId]));
  assert.equal(new Set(all.map(({ receivedAt }) => receivedAt)).size, 1);
  assert.deepEqual(Object.keys(all[0]).sort(), [
    "amountMinor", "currencyCode", "paymentId", "propertyName", "publicReference", "receiptDocumentId", "receivedAt", "status", "unitCode",
  ]);
  const oldest = receipts.at(-1);
  const exact = exactReceipt(resident, oldest.receiptDocumentId);
  assert.equal(exact.paymentId, oldest.paymentId);
  assert.equal(exact.documentId, oldest.receiptDocumentId);
  assert.equal(exact.amountMinor, 100);
  assert.throws(() => exactReceipt(incoming, oldest.receiptDocumentId), /RECEIPT_NOT_FOUND/);
  assert.deepEqual(page(incoming).items.map(({ receiptDocumentId }) => receiptDocumentId), [newReceipt.receiptDocumentId]);
  assert.deepEqual(page(admin), { items: [], nextId: null });
  assert.throws(() => page(incoming, first.nextId), /INVALID_RESIDENT_RECEIPT_CURSOR/);
  assert.throws(() => page(resident, newReceipt.paymentId), /INVALID_RESIDENT_RECEIPT_CURSOR/);
  assert.throws(() => page(resident, null, 51), /INVALID_RESIDENT_RECEIPT_LIMIT/);
  assert.throws(() => sql("set role anon; select public.get_resident_payment_receipt_page(null,20);"), /permission denied/);
  assert.deepEqual(balances(resident), formerBalance);
  assert.deepEqual(balances(incoming), incomingBalance);

  sql(`update public.user_relationships set status='revoked' where organization_id=${org}
    and user_id=${quote(resident.id)} and relationship_type='resident_person';`);
  assert.deepEqual(page(resident), { items: [], nextId: null });
  assert.throws(() => page(resident, first.nextId), /INVALID_RESIDENT_RECEIPT_CURSOR/);
  assert.throws(() => exactReceipt(resident, oldest.receiptDocumentId), /RECEIPT_NOT_FOUND/);
  assert.equal(accounting(), before);

  console.log(JSON.stringify({ postgres, migrations, pages: [first.items.length, second.items.length],
    receivedTimestampTie: true, postedReceiptsOnly: true, exactFormerReceipt: true, successorDenied: true,
    revokedCursorDenied: true, roleScopedProjection: true, journalAndBalanceUnchanged: true }));
});
