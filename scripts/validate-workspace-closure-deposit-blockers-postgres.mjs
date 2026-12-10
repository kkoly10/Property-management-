import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";

const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const key = () => quote(randomUUID());
const database = "crecy_closure_deposits";

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", "create database " + database);
  const { selected, counts, sha256 } = schemaMigrationPlan();
  const migration = selected.findIndex(({ version }) => version === "20261204022540");
  assert.ok(migration > 0);
  replayCurrentSchema(psql, database, { phase: { expandThrough: selected[migration - 1].version, contractThrough: null } });
  const sql = (statement) => psql(database, statement, { script: true });
  const readinessIdentity = () => sql(`select jsonb_build_object('oid',p.oid::text,'acl',p.proacl::text,'result',pg_get_function_result(p.oid),
    'volatility',p.provolatile,'securityDefiner',p.prosecdef,'settings',p.proconfig)
    from pg_catalog.pg_proc p where p.oid='public.get_organization_closure_readiness(uuid)'::regprocedure;`);
  const before = readinessIdentity();
  for (const row of selected.slice(migration)) sql(row.sql);
  assert.equal(readinessIdentity(), before);
  const [owner, otherOwner, admin, scopedAdmin] = Array.from({ length: 4 }, key);
  sql(`insert into auth.users(id,email) values (${owner},'owner@example.invalid'),(${otherOwner},'other-owner@example.invalid'),
    (${admin},'admin@example.invalid'),(${scopedAdmin},'scoped@example.invalid');`);

  function workspace(actor, name) {
    const [id, entity, book, property, unit, household] = Array.from({ length: 6 }, key);
    sql(`insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,created_by)
        values(${id},${quote(name)},${id},'US','en-US','UTC','property_manager',${actor});
      insert into public.organization_memberships(organization_id,user_id,role_code,status) values(${id},${actor},'org_owner','active');
      insert into public.organization_subscriptions(organization_id,plan_code,country_price_book,trial_ends_at)
        values(${id},'growth','US',now()+interval '1 day');
      insert into public.operating_entities(id,organization_id,legal_name,display_name,country_code,entity_type,created_by)
        values(${entity},${id},'Fixture entity','Fixture entity','US','company',${actor});
      insert into public.accounting_books(id,organization_id,operating_entity_id,name,functional_currency_code)
        values(${book},${id},${entity},'Fixture book','USD');
      insert into public.properties(id,organization_id,operating_entity_id,accounting_book_id,country_profile_id,name,property_type,country_code,address_line1,time_zone)
        values(${property},${id},${entity},${book},(select id from public.country_profiles where code='US_NATIONAL'),
          ${quote(name)},'single_family','US','Fixture address','UTC');
      insert into public.units(id,organization_id,property_id,unit_code) values(${unit},${id},${property},'Unit A');
      insert into public.households(id,organization_id,display_name) values(${household},${id},'Private fixture household');`);
    return { id, book, property, unit, household };
  }

  function episode({ id, book, property, unit, household }, from, to, status) {
    const [lease, account, tenancy] = Array.from({ length: 3 }, key);
    sql(`insert into public.receivable_accounts(id,organization_id,accounting_book_id,public_reference,currency_code)
        values(${account},${id},${book},${account},'USD');
      insert into public.leases(id,organization_id,property_id,unit_id,household_id,country_profile_id,start_date,end_date,rent_amount_minor,currency_code)
        values(${lease},${id},${property},${unit},${household},(select country_profile_id from public.properties where id=${property}),
          current_date+(${from}),current_date+(${to}),100,'USD');
      insert into public.tenancies(id,organization_id,property_id,unit_id,household_id,lease_id,receivable_account_id,possession_start,possession_end,status)
        values(${tenancy},${id},${property},${unit},${household},${lease},${account},current_date+(${from}),current_date+(${to}),${quote(status)});`);
    return tenancy.slice(1, -1);
  }

  const workspaceA = workspace(owner, "First property");
  const workspaceB = workspace(otherOwner, "Foreign property");
  const org = workspaceA.id, otherOrg = workspaceB.id;
  const active = episode(workspaceA, -10, 10, "active");
  const closed = episode(workspaceA, -32, -11, "closed");
  const settled = episode(workspaceA, -60, -33, "closed");
  const foreign = episode(workspaceB, -10, 10, "active");
  const membership = key();
  sql(`insert into public.organization_memberships(id,organization_id,user_id,role_code,status)
      values(gen_random_uuid(),${org},${admin},'org_admin','active'),(${membership},${org},${scopedAdmin},'org_admin','active');
    insert into public.membership_property_scopes(organization_id,membership_id,property_id) values(${org},${membership},${workspaceA.property});`);

  const auth = (actor, aal = "aal2") => `set role authenticated; set request.jwt.claim.sub=${actor}; set request.jwt.claim.aal=${quote(aal)};`;
  const rpc = (actor, call, aal) => JSON.parse(sql(auth(actor, aal) + "select public." + call + ";"));
  const read = (actor = owner, id = org, aal) => rpc(actor, `get_organization_closure_readiness(${id})`, aal);
  const list = (id = org, after = null, limit = 25) =>
    `get_workspace_closure_deposit_blockers(${id},${after ? quote(after) : "null"},${limit})`;
  const deposit = (actor, id, tenancy, version, entry) => rpc(actor,
    `record_tenancy_deposit_entry(${id},${quote(tenancy)},${version},${key()},${quote(JSON.stringify(entry))}::jsonb)`);
  const today = sql("select current_date;");
  const obligation = (amountMinor) => ({ kind: "obligation", amountMinor, effectiveOn: today });
  const receipt = { kind: "receipt", amountMinor: 50, effectiveOn: today, reference: "Private receipt", custodian: "Private custodian", confirmed: true };
  const refund = (targetId) => ({ kind: "refund", amountMinor: 50, effectiveOn: today, reference: "Private refund", confirmed: true, targetId });
  deposit(owner, org, active, 0, obligation(100));
  deposit(owner, org, closed, 0, obligation(100));
  const held = deposit(owner, org, closed, 1, receipt);
  deposit(owner, org, settled, 0, obligation(50));
  const fullyReceived = deposit(owner, org, settled, 1, receipt);
  deposit(owner, org, settled, 2, refund(fullyReceived.entryId));
  deposit(otherOwner, otherOrg, foreign, 0, obligation(20));

  const initialReadiness = read();
  assert.equal(initialReadiness.counts.unresolvedDepositTenancies, 2);
  assert.equal(read(admin).counts.unresolvedDepositTenancies, 2);
  const ordered = [active, closed].sort();
  const expectedItems = {
    [active]: { tenancyId: active, tenancyStatus: "active", propertyName: "First property", unitCode: "Unit A",
      heldFunds: false, receiptShortfall: true },
    [closed]: { tenancyId: closed, tenancyStatus: "closed", propertyName: "First property", unitCode: "Unit A",
      heldFunds: true, receiptShortfall: true },
  };
  const snapshot = rpc(owner, list());
  assert.deepEqual(snapshot, { organizationId: org.slice(1, -1), items: ordered.map((id) => expectedItems[id]), nextId: null });
  assert.deepEqual(rpc(owner, list(org, null, 1)), { ...snapshot, items: [expectedItems[ordered[0]]], nextId: ordered[0] });
  assert.deepEqual(rpc(owner, list(org, ordered[0], 1)), { ...snapshot, items: [expectedItems[ordered[1]]] });
  assert.throws(() => rpc(owner, list(org, foreign)), /CLOSURE_DEPOSIT_CURSOR_UNAVAILABLE/);
  assert.throws(() => rpc(owner, list(org, null, 26)), /INVALID_CLOSURE_DEPOSIT_PAGE/);
  assert.throws(() => rpc(owner, list(), "aal1"), /MFA_REQUIRED/);
  assert.throws(() => rpc(admin, list()), /WORKSPACE_OWNER_REQUIRED/);
  assert.throws(() => rpc(scopedAdmin, list()), /WORKSPACE_OWNER_REQUIRED/);
  assert.throws(() => rpc(otherOwner, list()), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => rpc(owner, list(otherOrg)), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => sql(auth(owner) + `set crecy.active_organization_id=${otherOrg}; select public.${list()};`), /ORGANIZATION_SCOPE_DENIED/);
  for (const role of ["anon", "service_role"]) {
    assert.throws(() => sql(`set role ${role}; select public.${list()};`), /permission denied/);
  }
  for (const permission of ["lease.read", "finance.read"]) {
    // A sandbox-only authorization check. A closure owner must still be able to read both halves of the destination.
    const masked = JSON.parse(sql(`begin; delete from public.role_permissions where role_code='org_owner';
      insert into public.role_permissions(role_code,permission_code) values('org_owner','organization.manage'),('org_owner',${quote(permission)});
      ${auth(owner)} select public.${list()}; rollback;`));
    assert.deepEqual(masked, { ...snapshot, items: [] });
  }

  const requested = rpc(owner, `record_workspace_closure_action(${org},null,0,'request',${key()})`);
  rpc(owner, `record_workspace_closure_action(${org},${quote(requested.caseId)},1,'review',${key()})`);
  const saved = () => rpc(owner, `get_workspace_closure_review(${org})`).case.reviewedReadiness;
  const priorReview = saved();
  assert.equal(priorReview.readiness.counts.unresolvedDepositTenancies, 2);
  const disposed = deposit(owner, org, closed, 2, refund(held.entryId));
  assert.deepEqual(rpc(owner, list()).items.find((item) => item.tenancyId === closed), { ...expectedItems[closed], heldFunds: false });
  deposit(owner, org, closed, 3, { ...obligation(50), detail: "Previously estimated obligation adjusted." });
  assert.equal(read().counts.unresolvedDepositTenancies, 1);
  assert.deepEqual(rpc(owner, list()).items, [expectedItems[active]]);
  assert.deepEqual(rpc(owner, list(org, closed)).items, active > closed ? [expectedItems[active]] : []);
  deposit(owner, org, closed, 4, { kind: "correction", targetId: disposed.entryId, detail: "Receipt disposition was corrected." });
  assert.deepEqual(rpc(owner, list()).items.find((item) => item.tenancyId === closed), { ...expectedItems[closed], receiptShortfall: false });
  assert.equal(read().counts.unresolvedDepositTenancies, 2);
  assert.deepEqual(saved(), priorReview);
  assert.equal(rpc(otherOwner, list(otherOrg)).items[0].tenancyId, foreign);

  console.log(JSON.stringify({ postgres, migrations: { counts, sha256 }, readinessIdentityPreserved: true, exactBlockerPage: true,
    disposeAndCorrect: true, scopedCursor: true, destinationPermissionIntersection: true, immutableSnapshot: true }));
});
