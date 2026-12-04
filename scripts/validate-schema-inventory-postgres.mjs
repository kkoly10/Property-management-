import assert from "node:assert/strict";
import { compareInventories, inventorySql } from "./schema-inventory.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

await withLocalPostgres(({ psql, postgres }) => {
  const database = "crecy_catalog_regression";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const run = (sql) => psql(database, sql, { script: true });
  const inventory = () => JSON.parse(run(inventorySql));
  const before = inventory();
  const functionEntry = (manifest, identity) => manifest.functions.find((row) => row.identity === identity);
  const policyEntry = (manifest, identity) => manifest.policies.find((row) => row.identity === identity);

  const retired = functionEntry(before, "public.complete_notification_job(uuid, text, text)");
  const fenced = functionEntry(before, "public.complete_notification_attempt(uuid, text, text, text)");
  assert.deepEqual(retired?.execute, { PUBLIC: false, anon: false, authenticated: false, service_role: false });
  assert.deepEqual(fenced?.execute, { PUBLIC: false, anon: false, authenticated: false, service_role: true });
  assert.equal(fenced.securityDefiner, true);
  assert.match(fenced.definitionSha256, /^[0-9a-f]{64}$/);
  assert.match(policyEntry(before, "storage.objects.rental_evidence_exact_upload")?.withCheckSha256 ?? "", /^[0-9a-f]{64}$/);
  assert.ok(!before.functions.some((entry) => /^public\.(digest|gen_random_bytes)\(/.test(entry.identity)));
  assert.deepEqual(compareInventories({ migrations, inventory: before }, inventory()), { matches: true, differences: {} });

  // These disposable markers return a constant and always deny reads. Change each independent
  // metadata dimension so the regression can distinguish additions, grants, definitions and policies.
  const fixtureFunction = "public.inventory_fixture()";
  const fixturePolicy = "storage.objects.inventory_fixture_deny";
  run(`create function ${fixtureFunction} returns integer language sql immutable as $$ select 1 $$;
    revoke execute on function ${fixtureFunction} from public;
    create policy inventory_fixture_deny on storage.objects as restrictive for select to authenticated using (false);`);
  const added = inventory();
  assert.deepEqual(compareInventories(before, added), {
    matches: false,
    differences: {
      functions: { missing: [], unexpected: [fixtureFunction], changed: [] },
      policies: { missing: [], unexpected: [fixturePolicy], changed: [] },
    },
  });
  assert.deepEqual(compareInventories(added, before).differences.functions.missing, [fixtureFunction]);

  run(`grant execute on function ${fixtureFunction} to authenticated;`);
  const granted = inventory();
  assert.equal(functionEntry(granted, fixtureFunction).execute.authenticated, true);
  assert.equal(functionEntry(granted, fixtureFunction).definitionSha256, functionEntry(added, fixtureFunction).definitionSha256);
  assert.deepEqual(compareInventories(added, granted).differences.functions.changed, [fixtureFunction]);

  run(`create or replace function ${fixtureFunction} returns integer language sql immutable as $$ select 2 $$;
    alter policy inventory_fixture_deny on storage.objects using (null::boolean);`);
  const changed = inventory();
  assert.notEqual(functionEntry(changed, fixtureFunction).definitionSha256, functionEntry(granted, fixtureFunction).definitionSha256);
  assert.notEqual(policyEntry(changed, fixturePolicy).usingSha256, policyEntry(granted, fixturePolicy).usingSha256);
  assert.deepEqual(compareInventories(granted, changed), {
    matches: false,
    differences: {
      functions: { missing: [], unexpected: [], changed: [fixtureFunction] },
      policies: { missing: [], unexpected: [], changed: [fixturePolicy] },
    },
  });
  assert.throws(() => compareInventories(before, { ...before, formatVersion: 2 }), /Unsupported catalog inventory format/);
  run(`drop policy inventory_fixture_deny on storage.objects; drop function ${fixtureFunction};`);
  assert.deepEqual(inventory(), before);

  console.log(JSON.stringify({ postgres, migrations, stableCatalog: true, contractedGrants: true,
    grantDriftDetected: true, functionDefinitionDriftDetected: true, storagePolicyDriftDetected: true }));
});
