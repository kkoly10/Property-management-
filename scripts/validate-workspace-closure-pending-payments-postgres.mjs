import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_closure_pending_payments";
const migrationVersion = "20261211101100";
const readPage = (org, after = null, limit = 25) =>
  `get_workspace_closure_pending_payment_blockers(${org},${after ? quote(after) : "null"},${limit})`;

function addPayments(fixture, references) {
  const { sql, org, book, episode } = fixture;
  sql(`insert into public.payments(id,organization_id,operating_entity_id,accounting_book_id,receivable_account_id,tenancy_id,
    public_reference,payment_source,amount_minor,currency_code,status,created_at)
    select rows.id::uuid,t.organization_id,p.operating_entity_id,${book},t.receivable_account_id,t.id,
      rows.reference,'provider',100,'USD',rows.status::public.payment_status,'2026-12-10T12:00:00.123456Z'
    from public.tenancies t join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
    cross join (values ${references.map(({ id, reference, status }) => `(${quote(id)},${quote(reference)},${quote(status)})`).join(",")})
      rows(id,reference,status)
    where t.organization_id=${org} and t.id=${quote(episode.tenancyId)};`);
}

await withLocalPostgres(async ({ psql, postgres }) => {
  assert.equal(psql("postgres", "show listen_addresses"), "");
  psql("postgres", `create database ${database}`);
  const target = schemaMigrationPlan({ expandThrough: migrationVersion });
  const expansions = target.selected.filter(({ directory }) => directory === "migrations");
  const migration = expansions.at(-1);
  assert.equal(migration?.version, migrationVersion);
  const baseline = replayCurrentSchema(psql, database, { phase: { expandThrough: expansions.at(-2).version } });
  const fixture = prepareMaintenancePostgresFixture(psql, database);
  const { sql, command, actor, admin, predecessor, ownerA, org } = fixture;
  const foreignIdentities = Array.from({ length: 6 }, (_, i) => ({ id: randomUUID(), email: `foreign-${i}@closure-fixture.example.invalid` }));
  sql(`insert into auth.users(id,email,email_confirmed_at) values ${foreignIdentities
    .map(({ id, email }) => `(${quote(id)},${quote(email)},now())`).join(",")};`);
  const foreign = prepareMaintenancePostgresFixture(psql, database, foreignIdentities);
  const foreignPayment = randomUUID();
  addPayments(foreign, [{ id: foreignPayment, reference: "PAY-FOREIGN-CLOSURE", status: "pending" }]);
  const pending = Array.from({ length: 27 }, (_, i) => ({
    id: `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    reference: `PAY-CLOSURE-${i + 1}`, status: i % 2 === 0 ? "pending" : "created",
  }));
  const historic = { id: randomUUID(), reference: "PAY-CLOSURE-ALREADY-FAILED", status: "failed" };
  addPayments(fixture, [...pending, historic]);
  const readiness = () => command(admin, `get_organization_closure_readiness(${org})`);
  const prior = readiness();
  assert.equal(prior.counts.pendingPayments, 27);

  const snapshot = () => sql(`select jsonb_build_object(
    'payments',(select jsonb_agg(to_jsonb(p) order by p.id) from public.payments p where p.organization_id in (${org},${foreign.org})),
    'attempts',(select count(*) from public.payment_attempts where organization_id in (${org},${foreign.org})),
    'allocations',(select count(*) from public.payment_allocations where organization_id in (${org},${foreign.org})),
    'journals',(select count(*) from public.journal_transactions where organization_id in (${org},${foreign.org})),
    'audit',(select count(*) from audit.audit_events where organization_id in (${org},${foreign.org})),
    'outbox',(select count(*) from private.outbox_events where organization_id in (${org},${foreign.org})),
    'events',(select count(*) from private.provider_webhook_events where organization_id in (${org},${foreign.org})));`);
  const baselineData = snapshot();
  sql(migration.sql);
  assert.deepEqual(readiness().counts, prior.counts, "The populated workspace-wide readiness counts stay the same after expansion.");

  const page = (after, limit) => command(admin, readPage(org, after, limit));
  const first = page();
  const second = page(first.nextId);
  const sorted = [...pending].reverse();
  assert.equal(first.total, 27);
  assert.equal(second.total, 27);
  assert.equal(first.items.length, 25);
  assert.equal(first.nextId, sorted[24].id);
  assert.equal(second.nextId, null);
  assert.deepEqual([...first.items, ...second.items].map(({ paymentId, paymentReference, status, createdAt }) =>
    ({ id: paymentId, reference: paymentReference, status, createdAt })),
  sorted.map((row) => ({ ...row, createdAt: "2026-12-10T12:00:00.123456+00:00" })));
  assert.deepEqual(Object.keys(first.items[0]).sort(), ["createdAt", "paymentId", "paymentReference", "status"]);
  const oldest = command(admin, `get_payment_detail(${org},${quote(pending[0].id)})`);
  assert.equal(oldest.publicReference, pending[0].reference);
  assert.equal(oldest.status, "pending");
  assert.equal(oldest.receiptDocumentId, null);
  assert.equal(oldest.journalTransactionId, null);

  assert.equal(command(predecessor, `get_payment_detail(${org},${quote(pending[0].id)})`).paymentId, pending[0].id);
  assert.throws(() => command(predecessor, readPage(org)), /WORKSPACE_OWNER_REQUIRED/);
  assert.throws(() => command(ownerA, readPage(org)), /ORGANIZATION_SCOPE_DENIED|WORKSPACE_OWNER_REQUIRED/);
  assert.throws(() => command(admin, readPage(org, null, 0), "aal1"), /MFA_REQUIRED/);
  assert.throws(() => page(null, 26), /INVALID_CLOSURE_PAYMENT_PAGE/);
  assert.throws(() => page(foreignPayment), /CLOSURE_PAYMENT_CURSOR_UNAVAILABLE/);
  assert.throws(() => page(historic.id), /CLOSURE_PAYMENT_CURSOR_UNAVAILABLE/);
  assert.throws(() => command(foreign.admin, readPage(org)), /ORGANIZATION_SCOPE_DENIED|WORKSPACE_OWNER_REQUIRED/);
  assert.throws(() => actor(admin, `set crecy.active_organization_id=${foreign.org}; select public.${readPage(org)};`), /ORGANIZATION_SCOPE_DENIED/);
  for (const role of ["anon", "service_role"]) {
    assert.throws(() => sql(`set role ${role}; select public.${readPage(org)};`), /permission denied/);
  }
  assert.throws(() => actor(admin, `select * from private.workspace_pending_payments(${org});`), /permission denied/);
  assert.equal(snapshot(), baselineData, "The upgrade and reads preserve all original records and side-effect inventories.");

  // Advance only the fixture's recorded payment state to represent an observed terminal attempt.
  sql(`update public.organizations set status='closing' where id=${org};
    update public.payments set status='failed' where organization_id=${org} and id=${quote(first.nextId)};`);
  const terminalData = snapshot();
  assert.equal(readiness().counts.pendingPayments, 26);
  assert.throws(() => page(first.nextId), /CLOSURE_PAYMENT_CURSOR_UNAVAILABLE/);
  assert.equal(page().total, 26);
  assert.equal(command(admin, `get_payment_detail(${org},${quote(pending[0].id)})`).status, "pending");
  assert.equal(command(foreign.admin, readPage(foreign.org)).total, 1);
  assert.equal(snapshot(), terminalData);

  sql(`update public.payments set status='failed' where organization_id=${org} and status in ('created','pending');`);
  assert.equal(readiness().counts.pendingPayments, 0);
  assert.deepEqual(page(), { organizationId: prior.organizationId, items: [], total: 0, nextId: null });
  console.log(JSON.stringify({ postgres, baseline, target: { counts: target.counts, sha256: target.sha256 },
    migrationSha256: migration.sqlSha256, pageSizes: [25, 2], liveCounts: [27, 26, 0], beforeAfterUpgradeEqual: true,
    exactDetailAndForeignScopes: true, staleCursorRecovers: true, readSideEffects: 0, externalProviderCalls: 0 }));
});
