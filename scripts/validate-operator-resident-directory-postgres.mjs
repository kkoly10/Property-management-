import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { seedOperatorResidentDirectoryTenancies } from "./operator-resident-directory-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const configuredCap = Number(readFileSync(new URL("../supabase/config.toml", import.meta.url), "utf8").match(/^max_rows\s*=\s*(\d+)/m)?.[1]);
assert.equal(configuredCap, 1000);

await withLocalPostgres(async ({ psql, postgres }) => {
  const database = "crecy_resident_directory";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const fixture = prepareMaintenancePostgresFixture(psql, database, null, { successorRole: "maintenance_coordinator" });
  const { sql, actor, command, org, property, separateProperty, admin, predecessor, successor, resident, episode } = fixture;
  const original = JSON.parse(sql(`select jsonb_build_object('personId',person_id,'householdId',household_id)
    from public.household_members where organization_id=${org} and household_id=${quote(episode.householdId)};`));

  const repeatedName = seedOperatorResidentDirectoryTenancies(fixture, property, 1200, "Tied");
  const [outside] = seedOperatorResidentDirectoryTenancies(fixture, quote(separateProperty), 1, "Protected other property");
  const [anotherEpisode] = seedOperatorResidentDirectoryTenancies(fixture, property, 1, "Same household successor", original.householdId);
  anotherEpisode.personId = original.personId;
  const directory = (who, view = "all", after = null, exact = null, workspace = org) => command(who,
    `get_operator_resident_directory_page(${workspace},${quote(view)},${after ? quote(after.personId) : "null"},
      ${after ? quote(after.tenancyId) : "null"},${exact ? quote(exact) : "null"},50)`, "aal1");

  // The former page used eight separate REST reads. Model just its capped people read under the same RLS.
  const oldPeople = new Set(JSON.parse(actor(predecessor, `select jsonb_agg(id) from (
    select id from public.people where organization_id=${org} and archived_at is null limit ${configuredCap}) capped;`, "aal1")));
  assert.equal(oldPeople.size, configuredCap);
  const previouslyMissing = repeatedName.find(({ personId }) => !oldPeople.has(personId));
  assert.ok(previouslyMissing);

  const expected = [{ personId: original.personId, tenancyId: episode.tenancyId }, anotherEpisode]
    .sort((left, right) => left.tenancyId.localeCompare(right.tenancyId))
    .concat(repeatedName.toSorted((left, right) => left.personId.localeCompare(right.personId)));
  const seen = [];
  let next = null;
  let pages = 0;
  do {
    const result = directory(predecessor, "all", next);
    assert.deepEqual(result.summary, { all: 1202, current: 901, scheduled: 301 });
    assert.equal(result.invalidCursor, false);
    assert.ok(result.items.length > 0 && result.items.length <= 50);
    seen.push(...result.items.map(({ personId, tenancyId }) => ({ personId, tenancyId })));
    next = result.next;
    pages += 1;
  } while (next && pages < 26);
  assert.equal(next, null);
  assert.equal(pages, 25);
  assert.deepEqual(seen, expected);
  const recovered = directory(predecessor, "all", null, previouslyMissing.tenancyId);
  assert.deepEqual(recovered.items.map(({ personId, tenancyId }) => ({ personId, tenancyId })), [previouslyMissing]);
  const closeout = command(predecessor, `get_tenancy_closeout(${org},${quote(previouslyMissing.tenancyId)})`, "aal1");
  assert.equal(closeout.tenancyId, previouslyMissing.tenancyId);
  assert.equal(closeout.householdName, recovered.items[0].householdName);
  assert.equal(directory(admin, "all", null, episode.tenancyId).items[0].invitationState, "active");
  assert.equal(directory(predecessor, "all", null, episode.tenancyId).items[0].invitationState, "not_invited");
  assert.deepEqual(directory(predecessor, "all", null, outside.tenancyId).items, []);
  assert.deepEqual(directory(successor, "all", null, outside.tenancyId).items, []);
  assert.equal(directory(admin, "all", null, outside.tenancyId).items[0].personId, outside.personId);
  assert.ok(!JSON.stringify(directory(predecessor)).includes("protected-other-property"));
  assert.equal(directory(predecessor, "current", anotherEpisode).invalidCursor, true);
  assert.equal(directory(predecessor, "scheduled", outside).invalidCursor, true);
  assert.equal(directory(predecessor, "all", { personId: outside.personId, tenancyId: episode.tenancyId }).invalidCursor, true);
  assert.throws(() => directory(resident), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => directory(admin, "all", null, null, quote(randomUUID())), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => sql(`set role service_role; select public.get_operator_resident_directory_page(${org},'all',null,null,null,25);`), /permission denied/);

  console.log(JSON.stringify({ postgres, migrations, originalPeopleCap: oldPeople.size, residentTenancies: seen.length, pages,
    sameNameTies: true, sameHouseholdEpisodes: true, earlierCappedRecordRecovered: true, exactCloseoutAvailable: true,
    invitationVisibilityPreserved: true, separatePropertyAndNonOperatorDenied: true }));
});
