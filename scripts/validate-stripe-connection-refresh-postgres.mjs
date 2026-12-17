import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_stripe_connection_refresh";

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, actor, command, org, book, admin, resident } = prepareMaintenancePostgresFixture(psql, database);
  const entity = quote(sql(`select operating_entity_id from public.accounting_books where id=${book};`));
  const context = `get_stripe_connection_refresh_context(${org},${entity})`;
  assert.throws(() => command(admin, context), /STRIPE_CONNECTION_NOT_FOUND/);
  assert.throws(() => command(admin, context, "aal1"), /STRIPE_CONNECTION_SCOPE_DENIED/);
  assert.throws(() => command(resident, context), /STRIPE_CONNECTION_SCOPE_DENIED/);

  const service = (rpc) => JSON.parse(sql(`set role service_role; select public.${rpc};`));
  const accountId = `acct_RefreshFixture${randomUUID().replaceAll("-", "")}`;
  const returnUrl = quote("http://localhost/settings/payments?stripe=return");
  const refreshUrl = quote("http://localhost/settings/payments?stripe=refresh");
  const linkKey = quote(randomUUID());
  const onboard = `complete_stripe_onboarding_link(${quote(admin.id)},'aal2',${org},${entity},${quote(accountId)},
    '{"card_payments":"pending"}','{"currentlyDue":["company.tax_id"]}',false,false,
    'https://connect.stripe.com/setup/synthetic',now()+interval '30 minutes',${returnUrl},${refreshUrl},${linkKey})`;
  const connection = service(onboard);
  const before = command(admin, context);
  assert.deepEqual(before, command(admin, context));
  assert.equal(before.providerConnectionId, connection.providerConnectionId);
  assert.equal(before.providerAccountId, accountId);
  assert.match(before.revision, /^\d+$/);

  const snapshot = (revision, { who = admin, account = accountId, enabled = true } = {}) =>
    `record_stripe_connection_refresh(${quote(who.id)},'aal2',${org},${entity},${quote(connection.providerConnectionId)},
      ${quote(account)},${quote(revision)},${enabled ? `'{"card_payments":"active"}','{"currentlyDue":[]}',true,true` :
        `'{"card_payments":"inactive"}','{"currentlyDue":[],"disabledReason":"requirements.past_due"}',false,false`})`;
  assert.throws(() => command(admin, snapshot(before.revision)), /permission denied/);
  assert.throws(() => service(snapshot(before.revision, { account: "acct_Unrelated" })), /STRIPE_CONNECTION_NOT_FOUND/);
  assert.throws(() => service(snapshot(before.revision, { who: resident })), /STRIPE_CONNECTION_SCOPE_DENIED/);
  assert.throws(() => actor(admin, `select set_config('crecy.active_organization_id',${quote(randomUUID())},false); select public.${context};`),
    /STRIPE_CONNECTION_SCOPE_DENIED/);

  const state = () => JSON.parse(sql(`select jsonb_build_object(
    'connection',(select to_jsonb(c) from public.provider_connections c where c.organization_id=${org} and c.id=${quote(connection.providerConnectionId)}),
    'audits',(select coalesce(jsonb_agg(to_jsonb(a) order by a.id),'[]') from audit.audit_events a
      where a.organization_id=${org} and a.action_code='payment_connection.status_refreshed'),
    'events',(select coalesce(jsonb_agg(to_jsonb(e) order by e.id),'[]') from private.outbox_events e
      where e.organization_id=${org} and e.event_type='payment_connection.status_refreshed'));`));
  assert.equal(state().connection.status, "requirements_due");
  const changed = service(snapshot(before.revision));
  const expected = { providerConnectionId: connection.providerConnectionId, status: "enabled", chargesEnabled: true, payoutsEnabled: true };
  assert.deepEqual(changed, { ...expected, changed: true });
  const enabled = state();
  assert.equal(enabled.connection.status, "enabled");
  assert.ok(enabled.connection.verified_at);
  assert.deepEqual(enabled.audits.map(({ actor_user_id, resource_id, after_data }) => [actor_user_id, resource_id, after_data]),
    [[admin.id, connection.providerConnectionId, expected]]);
  assert.deepEqual(enabled.events.map(({ aggregate_id, correlation_id, payload }) => [aggregate_id, correlation_id, payload]),
    [[connection.providerConnectionId, enabled.audits[0].correlation_id, expected]]);
  const current = command(admin, context);
  assert.notEqual(current.revision, before.revision);
  assert.deepEqual(service(snapshot(before.revision)), { ...expected, changed: false });
  assert.throws(() => service(snapshot(before.revision, { enabled: false })), /STRIPE_CONNECTION_CHANGED/);
  assert.equal(command(admin, `get_payment_connection_settings(${org})`).items[0].status, "enabled");
  assert.deepEqual(service(onboard), connection);
  assert.deepEqual(state(), enabled);

  const staff = { id: randomUUID(), email: "stripe-refresh-staff@fixture.example.invalid" };
  sql(`insert into auth.users(id,email,email_confirmed_at) values(${quote(staff.id)},${quote(staff.email)},now());`);
  const token = createHash("sha256").update(randomUUID()).digest("hex");
  const invite = command(admin, `invite_staff_member(${org},${quote(staff.id)},${quote(staff.email)},'org_admin',
    array[]::uuid[],now(),null,false,'en-US',${quote(token)},${quote(token.slice(0, 10))},'Connect refresh fixture',${quote(randomUUID())})`);
  assert.equal(command(staff, `accept_staff_invitation(${quote(token)})`).status, "active");
  const staffContext = command(staff, context);
  assert.deepEqual(staffContext, current);
  const membership = quote(invite.membershipId);
  const staffVersion = sql(`select version from public.organization_memberships where id=${membership};`);
  command(admin, `revoke_staff_membership(${membership},${staffVersion},'End fixture assignment',${quote(randomUUID())})`);
  assert.throws(() => service(snapshot(staffContext.revision, { who: staff, enabled: false })), /STRIPE_CONNECTION_SCOPE_DENIED/);
  assert.deepEqual(state(), enabled);

  const restricted = service(snapshot(current.revision, { enabled: false }));
  assert.deepEqual(restricted, { providerConnectionId: connection.providerConnectionId, status: "restricted",
    chargesEnabled: false, payoutsEnabled: false, changed: true });
  assert.equal(state().connection.verified_at, null);
  assert.deepEqual([state().audits.length, state().events.length], [2, 2]);
  console.log(JSON.stringify({ postgres, migrations, pendingToEnabled: true, freshRestriction: true, staleSnapshotRejected: true,
    identicalReplayNoDomainWrites: true, revocationAfterPreparationDenied: true, exactConnectionScope: true, originalOnboardingReplayUnchanged: true }));
});
