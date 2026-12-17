import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";

test("release evidence checks report divergence through a symlinked checkout", () => {
  const scratch = mkdtempSync(resolve(tmpdir(), "crecy-release-evidence-test-"));
  try {
    const checkout = resolve(scratch, "checkout");
    symlinkSync(resolve(import.meta.dirname, ".."), checkout, "junction");
    const writeJson = (name, value) => {
      const path = resolve(scratch, name + ".json");
      writeFileSync(path, JSON.stringify(value));
      return path;
    };
    const compare = (script, args) => {
      const direct = spawnSync(process.execPath, [resolve(import.meta.dirname, script), ...args], { encoding: "utf8" });
      const linked = spawnSync(process.execPath, [resolve(checkout, "scripts", script), ...args], { encoding: "utf8" });
      assert.equal(direct.status, 1, script + " direct: " + direct.stderr);
      assert.equal(linked.status, 1, script + " linked: " + linked.stderr);
      assert.ok(direct.stdout.trim(), direct.stderr);
      assert.ok(linked.stdout.trim(), linked.stderr);
      const result = JSON.parse(linked.stdout);
      assert.deepEqual(result, JSON.parse(direct.stdout));
      return result;
    };

    const first = schemaMigrationPlan().selected[0];
    const review = { phase: { expandThrough: first.version, contractThrough: null }, aliases: [] };
    const { counts, sha256 } = schemaMigrationPlan(review.phase);
    const inventory = { formatVersion: 2, relations: [], functions: [], policies: [], constraints: [], indexes: [], triggers: [] };
    const expected = writeJson("expected", { migrations: { counts, sha256 }, inventory });
    const observed = writeJson("observed", {
      ledger: { formatVersion: 1, migrations: [{ version: first.version, name: first.name, statementsSha256: null }] },
      inventory: { ...inventory, relations: [{ identity: "public.synthetic_drift", kind: "r", view: null }] },
    });
    const catalog = compare("schema-inventory.mjs", ["--compare", expected, observed]);
    assert.equal(catalog.matches, false);
    assert.deepEqual(catalog.differences.relations.unexpected, ["public.synthetic_drift"]);
    const ledger = compare("reconcile-migration-ledger.mjs", [writeJson("review", review), expected, observed]);
    assert.equal(ledger.matchesStage, false);
    assert.equal(ledger.catalog.matches, false);

    const release = writeJson("release", {
      deploymentId: "dpl_SyntheticRelease", deploymentRevision: "a".repeat(40), cutoverAt: "2026-12-10T12:00:00Z",
    });
    const observation = writeJson("runtime", {
      generatedAt: "2026-12-10T12:01:00Z", operations: { runtime: { heartbeats: {} } },
    });
    const runtime = compare("reconcile-runtime-heartbeats.mjs", [release, observation]);
    assert.equal(runtime.matchesExpectedRelease, false);
    assert.equal(runtime.jobs.length, 4);
    assert.ok(runtime.jobs.every((job) => job.issues.includes("Heartbeat is missing")));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
