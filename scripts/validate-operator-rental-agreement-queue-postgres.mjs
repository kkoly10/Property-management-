import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { seedOperatorRentalAgreementQueue } from "./operator-rental-agreement-queue-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const call = (organizationId, view, after = null) => `get_operator_rental_agreement_page(
  ${organizationId === null ? "null" : quote(organizationId)},${quote(view)},${after === null ? "null" : quote(after)})`;

async function validate({ psql, postgres }) {
  const database = "crecy_operator_agreement_queue";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const run = (sql) => psql(database, sql, { script: true });
  const read = (sql) => JSON.parse(run(sql));
  const asActor = (actor, rpc) => read(`set role authenticated;
    set request.jwt.claim.sub=${quote(actor)}; set request.jwt.claim.aal='aal2'; select public.${rpc};`);
  const { owner, manager, renter, unverified, otherOwner, bookkeeper, primary, home, open, history, siblingAgreement,
    otherAgreement, oldest } = seedOperatorRentalAgreementQueue(run);
  const legacy = (actor, org) => asActor(actor, `list_rental_agreements(${org === null ? "null" : quote(org)})`);
  const page = (actor, view, after = null, org = primary.org) => asActor(actor, call(org, view, after));
  const counts = (actor, result, openTotal, historyTotal, view) => {
    assert.equal(result.organizationId, primary.org);
    assert.equal(result.view, view);
    assert.equal(result.openTotal, openTotal, actor + " scoped open total");
    assert.equal(result.historyTotal, historyTotal, actor + " scoped history total");
  };

  const previouslyVisible = legacy(owner, primary.org);
  assert.equal(previouslyVisible.length, 100);
  assert.ok(previouslyVisible.every(({ agreementId }) => !open.includes(agreementId)));
  assert.deepEqual(legacy(renter, null).map(({ agreementId }) => agreementId), [oldest]);
  assert.equal(asActor(owner, `get_organization_closure_readiness(${quote(primary.org)})`).counts.pendingAgreements, 124);
  assert.equal(Number(run(`select max(n) from (select count(*) n from private.rental_agreements where property_id=${quote(home.property)}
    group by issued_at) ties;`)), 37);

  function allPages(actor, view, expectedIds, openTotal, historyTotal) {
    const items = [];
    let after = null;
    for (let offset = 0; offset < expectedIds.length; offset += 20) {
      const current = page(actor, view, after);
      counts(actor, current, openTotal, historyTotal, view);
      assert.deepEqual(current.items.map(({ agreementId }) => agreementId), expectedIds.slice(offset, offset + 20));
      assert.equal(current.nextId, offset + 20 < expectedIds.length ? current.items.at(-1).agreementId : null);
      items.push(...current.items);
      after = current.nextId;
    }
    return items;
  }

  const ownerOpen = allPages(owner, "open", [siblingAgreement, ...open], 124, 120);
  assert.ok(ownerOpen.every(({ status }) => status === "open"));
  assert.deepEqual(ownerOpen.at(-1), asActor(owner, `get_rental_agreement(${quote(oldest)},${quote(primary.org)})`));
  const ownerHistory = allPages(owner, "history", history, 124, 120);
  assert.deepEqual(new Set(ownerHistory.map(({ status }) => status)), new Set(["expired", "declined", "void", "executed"]));
  assert.ok(allPages(manager, "open", open, 123, 120).every(({ myCapacity }) => myCapacity === null));
  assert.deepEqual(page(bookkeeper, "open"), { organizationId: primary.org, view: "open", openTotal: 0, historyTotal: 0, items: [], nextId: null });
  assert.throws(() => page(otherOwner, "open"), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => page(renter, "open"), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => page(unverified, "open"), /AGREEMENT_FORBIDDEN/);
  assert.throws(() => page(owner, "open", null, null), /ORGANIZATION_REQUIRED/);
  assert.throws(() => page(owner, "invalid"), /INVALID_AGREEMENT_QUEUE_VIEW/);
  assert.throws(() => page(manager, "open", siblingAgreement), /AGREEMENT_QUEUE_CURSOR_UNAVAILABLE/);
  assert.throws(() => page(owner, "open", otherAgreement), /AGREEMENT_QUEUE_CURSOR_UNAVAILABLE/);
  assert.throws(() => page(owner, "open", randomUUID()), /AGREEMENT_QUEUE_CURSOR_UNAVAILABLE/);
  for (const role of ["anon", "service_role"]) {
    assert.throws(() => run(`set role ${role}; select public.${call(primary.org, "open")};`), /permission denied/);
  }

  const anchor = page(manager, "open").nextId;
  run(`update private.rental_agreements set expires_at=statement_timestamp()-interval '1 microsecond' where id=${quote(anchor)};`);
  const shifted = page(manager, "open", anchor);
  counts(manager, shifted, 122, 121, "open");
  assert.deepEqual(shifted.items.map(({ agreementId }) => agreementId), open.slice(20, 40));
  assert.equal(asActor(owner, `get_organization_closure_readiness(${quote(primary.org)})`).counts.pendingAgreements, 123);
  assert.deepEqual(legacy(renter, null).map(({ agreementId }) => agreementId), [oldest]);
  console.log(JSON.stringify({ postgres, migrations, operatorOpen: 124, operatorHistory: 120, scopedOpen: 123, maximumTimestampTie: 37,
    openOlderThanLegacyCap: true, anchorRemainedValidAfterExpiry: true, closureAndQueueCountMatch: true,
    namedParticipantUnchanged: true, invalidAndCrossScopeAnchorsDenied: true }));
}

await withLocalPostgres(validate);
