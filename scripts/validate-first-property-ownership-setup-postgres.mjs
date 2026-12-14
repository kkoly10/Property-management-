import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_first_property_ownership_setup";
const signature = "public.get_first_property_ownership_setup(uuid,uuid)";
const binding = "operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef";

export function prepareFirstPropertyOwnershipFixture(psql, database) {
  const sql = (statement) => psql(database, statement, { script: true });
  const actor = (id, statement) => sql(`set role authenticated;
    set request.jwt.claims=${quote(JSON.stringify({ sub: id, aal: "aal2" }))};
    set request.jwt.claim.sub=${quote(id)}; ${statement}`);
  const command = (id, call) => JSON.parse(actor(id, `select public.${call};`) || "null");
  const [operator, scoped, outsider] = Array.from({ length: 3 }, () => randomUUID());
  sql(`insert into auth.users(id,email,email_confirmed_at) values ${[operator, scoped, outsider].map((id, index) =>
    `(${quote(id)},'ownership-${index}@first-setup.example.invalid',now())`).join(",")};`);

  function createWorkspace(slug, customerPath = "property_manager") {
    const { organizationId } = JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(
      ${quote(operator)},${quote(slug)},${quote(slug)},${quote(customerPath)},'US','en-US','America/New_York',
      ${quote(binding)},${quote(randomUUID())});`));
    return organizationId;
  }

  function propertyFactory(organizationId, title) {
    const { operatingEntityId, accountingBookId } = command(operator, `create_operating_entity_and_book(
      ${quote(organizationId)},${quote(`${title} LLC`)},${quote(title)},'US','company','USD',
      ${quote(`${title} Book`)},${quote(randomUUID())})`);
    return (propertyName, address) => {
      const { propertyId } = command(operator, `create_property(${quote(organizationId)},${quote(operatingEntityId)},
        ${quote(accountingBookId)},'US_NATIONAL',${quote(propertyName)},'multifamily',${quote(address)},null,
        'Richmond','VA','23220','US','America/New_York',${quote(randomUUID())})`);
      return { organizationId, propertyId, propertyName };
    };
  }

  const org = createWorkspace("ownership-setup-primary");
  const otherOrg = createWorkspace("ownership-setup-separate");
  const landlordOrg = createWorkspace("ownership-setup-landlord", "self_managing");
  const emptyOrg = createWorkspace("ownership-setup-empty");
  const createProperty = propertyFactory(org, "First Owner Setup");
  const first = createProperty("First imported property", "10 Synthetic Street");
  const other = propertyFactory(otherOrg, "Separate Operator")("Other workspace property", "30 Synthetic Street");
  sql(`update public.organization_subscriptions set plan_code='growth', status='active' where organization_id=${quote(landlordOrg)};`);
  const landlord = propertyFactory(landlordOrg, "Private Rental")("Landlord property", "40 Synthetic Street");
  const scopedMembership = sql(`insert into public.organization_memberships(organization_id,user_id,role_code,status)
    values(${quote(org)},${quote(scoped)},'accountant','active') returning id;`);
  sql(`insert into public.membership_property_scopes(organization_id,membership_id,property_id)
    values(${quote(org)},${quote(scopedMembership)},${quote(first.propertyId)});`);

  return { sql, actor, command, operator, scoped, outsider, org, otherOrg, landlordOrg, emptyOrg, createProperty, first, other, landlord };
}

export function verifyFirstPropertyOwnershipSetup(fixture) {
  const { sql, actor, command, operator, scoped, outsider, org, otherOrg, landlordOrg, emptyOrg, createProperty, first, other, landlord } = fixture;
  const setupCall = (id, propertyId) => `get_first_property_ownership_setup(${id ? quote(id) : "null"}${
    propertyId === undefined ? "" : `,${propertyId ? quote(propertyId) : "null"}`})`;
  const getSetup = (id = org, propertyId, who = operator) => command(who, setupCall(id, propertyId));
  assert.equal(getSetup(emptyOrg), null);
  assert.equal(getSetup(null), null);

  assert.deepEqual(getSetup(), first);
  assert.deepEqual(getSetup(org, null), first);
  assert.deepEqual(getSetup(org, first.propertyId), first);
  assert.equal(getSetup(org, randomUUID()), null);

  assert.deepEqual(getSetup(otherOrg, other.propertyId), other);
  assert.equal(getSetup(org, other.propertyId), null);
  assert.equal(getSetup(otherOrg, other.propertyId, outsider), null);
  const staleContext = actor(operator, `begin;
    set local crecy.active_organization_id=${quote(otherOrg)};
    select public.${setupCall(org, first.propertyId)};
    rollback;`);
  assert.equal(staleContext, "");

  assert.equal(getSetup(landlordOrg, landlord.propertyId), null);
  assert.equal(getSetup(org, first.propertyId, scoped), null);

  sql(`update public.organization_subscriptions set status='restricted' where organization_id=${quote(org)};`);
  assert.equal(getSetup(org, first.propertyId), null);
  sql(`update public.organization_subscriptions set status='trialing', trial_ends_at=now()-interval '1 second'
    where organization_id=${quote(org)};`);
  assert.equal(getSetup(org, first.propertyId), null);
  sql(`update public.organization_subscriptions set plan_code='starter', status='active' where organization_id=${quote(org)};`);
  assert.equal(getSetup(org, first.propertyId), null);
  sql(`update public.organization_subscriptions set plan_code='pro' where organization_id=${quote(org)};`);
  assert.deepEqual(getSetup(org, first.propertyId), first);

  const second = createProperty("Second imported property", "20 Synthetic Street");
  assert.equal(getSetup(), null);
  assert.deepEqual(getSetup(org, first.propertyId), first);
  assert.deepEqual(getSetup(org, second.propertyId), second);

  const { ownerEntityId } = command(operator, `create_owner_entity(${quote(org)},'Synthetic first owner','person',null,null,${quote(randomUUID())})`);
  assert.deepEqual(getSetup(org, first.propertyId), first);
  const { ownershipInterestId } = command(operator, `create_ownership_interest(${quote(org)},${quote(first.propertyId)},
    ${quote(ownerEntityId)},0.75,current_date-30,current_date-1,${quote(randomUUID())})`);
  assert.ok(ownershipInterestId);
  assert.equal(getSetup(org, first.propertyId), null);
  assert.equal(getSetup(), null);
  assert.deepEqual(getSetup(org, second.propertyId), second);

  sql(`update public.properties set status='archived', archived_at=now() where id=${quote(first.propertyId)};`);
  assert.equal(getSetup(org, first.propertyId), null);
  assert.deepEqual(getSetup(), second);
  sql(`update public.organizations set status='closing' where id=${quote(org)};`);
  assert.equal(getSetup(org, second.propertyId), null);

  assert.equal(sql(`select has_function_privilege('authenticated',${quote(signature)},'execute')`), "t");
  for (const role of ["anon", "service_role"]) {
    assert.throws(() => sql(`set role ${role}; select public.${setupCall(org, second.propertyId)};`), /permission denied/);
  }
  assert.equal(sql(`select has_table_privilege('authenticated','public.owner_entities','select')
    or has_table_privilege('authenticated','public.ownership_interests','select');`), "f");

  const readback = JSON.parse(sql(`select jsonb_build_object(
    'ownerEntities',(select count(*) from public.owner_entities where organization_id=${quote(org)}),
    'ownershipInterests',(select count(*) from public.ownership_interests where organization_id=${quote(org)}),
    'invitations',(select count(*) from public.invitations where organization_id=${quote(org)}),
    'relationships',(select count(*) from public.user_relationships where organization_id=${quote(org)}),
    'notificationJobs',(select count(*) from private.notification_jobs where organization_id=${quote(org)})
  );`));
  assert.deepEqual(readback, { ownerEntities: 1, ownershipInterests: 1, invitations: 0, relationships: 0, notificationJobs: 0 });
  return { exactProperty: first.propertyId, omittedPropertyVerified: true, ambiguousAndStaleDenied: true,
    historicalInterestSuppressesPrompt: true, rolesAndPlansVerified: true, readback };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await withLocalPostgres(async ({ psql, postgres }) => {
    psql("postgres", `create database ${database}`);
    const migrations = replayCurrentSchema(psql, database);
    const result = verifyFirstPropertyOwnershipSetup(prepareFirstPropertyOwnershipFixture(psql, database));
    console.log(JSON.stringify({ postgres, migrations, ...result }));
  });
}
