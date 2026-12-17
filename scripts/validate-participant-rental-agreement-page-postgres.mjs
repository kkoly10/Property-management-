import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { seedOperatorRentalAgreementQueue, seedParticipantRentalAgreementHistory } from "./operator-rental-agreement-queue-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const quote = (value) => value === null ? "null" : "'" + String(value).replaceAll("'", "''") + "'";
const database = "crecy_participant_agreement_page";
const pageCall = (after = null) => `get_participant_rental_agreement_page(${quote(after)})`;

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const run = (sql) => psql(database, sql, { script: true });
  const asActor = (actor, rpc) => JSON.parse(run(`set role authenticated;
    set request.jwt.claim.sub=${quote(actor)}; set request.jwt.claim.aal='aal1'; select public.${rpc};`));
  const fixture = seedOperatorRentalAgreementQueue(run);
  const { renter, oldest, history, siblingAgreement, otherAgreement, unverified, otherOwner, manager } = fixture;
  const expectedIds = seedParticipantRentalAgreementHistory(run, fixture);
  const page = (actor = renter, after = null) => asActor(actor, pageCall(after));
  const artifact = (actor, id) => asActor(actor, `get_rental_agreement_artifacts(${quote(id)},null)`);

  const legacy = asActor(renter, "list_rental_agreements(null)");
  assert.equal(legacy.length, 100);
  assert.ok(!legacy.some(({ agreementId }) => agreementId === oldest));
  assert.equal(Number(run(`select max(n) from (select count(*) n from private.rental_agreements
    where id in (${history.map(quote).join(",")}) group by issued_at) ties;`)), 37);

  const items = [];
  let after = null;
  for (let offset = 0; offset < expectedIds.length; offset += 20) {
    const result = page(renter, after);
    const expected = expectedIds.slice(offset, offset + 20);
    assert.deepEqual(Object.keys(result).sort(), ["items", "nextId"]);
    assert.deepEqual(result.items.map(({ agreementId }) => agreementId), expected);
    assert.equal(result.nextId, offset + 20 < expectedIds.length ? expected.at(-1) : null);
    assert.ok(result.items.every(({ myCapacity }) => myCapacity === "lessee"));
    items.push(...result.items);
    after = result.nextId;
  }
  assert.deepEqual(new Set(items.map(({ status }) => status)), new Set(["open", "expired", "declined", "void", "executed"]));
  assert.deepEqual(items.at(-1), asActor(renter, `get_rental_agreement(${quote(oldest)},null)`));
  assert.equal(items.at(-1).status, "executed");
  assert.equal(items.at(-1).iSigned, true);
  assert.equal(items.at(-1).signedCount, 2);

  const retained = artifact(renter, oldest);
  assert.equal(retained.source.versionId, fixture.home.version);
  assert.equal(retained.source.sha256, "a".repeat(64));
  assert.equal(retained.evidenceSha256, createHash("sha256").update(retained.evidenceText).digest("hex"));
  assert.throws(() => artifact(manager, oldest), /AGREEMENT_FORBIDDEN/);
  assert.throws(() => artifact(otherOwner, oldest), /AGREEMENT_FORBIDDEN/);
  assert.deepEqual(page(manager), { items: [], nextId: null });
  assert.deepEqual(page(otherOwner).items.map(({ agreementId }) => agreementId), [otherAgreement]);
  assert.throws(() => page(otherOwner, oldest), /AGREEMENT_QUEUE_CURSOR_UNAVAILABLE/);
  assert.throws(() => page(renter, siblingAgreement), /AGREEMENT_QUEUE_CURSOR_UNAVAILABLE/);
  assert.throws(() => page(renter, randomUUID()), /AGREEMENT_QUEUE_CURSOR_UNAVAILABLE/);
  assert.throws(() => page(unverified), /AGREEMENT_FORBIDDEN/);
  for (const role of ["anon", "service_role"]) {
    assert.throws(() => run(`set role ${role}; select public.${pageCall()};`), /permission denied/);
  }

  const first = page();
  run(`update private.rental_agreements set expires_at=statement_timestamp()-interval '1 second' where id=${quote(otherAgreement)};`);
  assert.equal(page().items[0].status, "expired");
  assert.deepEqual(page(renter, first.nextId).items.map(({ agreementId }) => agreementId), expectedIds.slice(20, 40));
  assert.deepEqual(page(renter, oldest), { items: [], nextId: null });
  console.log(JSON.stringify({ postgres, migrations, namedParticipantAgreements: items.length,
    pages: Math.ceil(items.length / 20), maximumTimestampTie: 37, expiredAndTerminalHistory: true,
    crossedNamedWorkspaces: true, exactOlderExecutedArtifact: true, artifactScopeDenied: true,
    unnamedAndForeignCursorsDenied: true, legacyCapPreserved: true }));
});
