import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const migrationsRoot = resolve(import.meta.dirname, "../supabase");
const migrationSources = [["migrations", "expandThrough"], ["migrations-contract", "contractThrough"]];
const migrationFilename = /^(\d{14})_([a-z0-9_]+)\.sql$/;

export function reviewedMigrationPhase(plan) {
  const phase = plan?.phase;
  const versionOrEmpty = (value) => value === null || (typeof value === "string" && /^\d{14}$/.test(value));
  if (!versionOrEmpty(phase?.expandThrough) || !versionOrEmpty(phase?.contractThrough)) {
    throw new Error("Review plan needs explicit phase.expandThrough and phase.contractThrough versions or null.");
  }
  return { expandThrough: phase.expandThrough, contractThrough: phase.contractThrough };
}

export function schemaMigrationPlan(phase = {}) {
  const selected = [];
  const pending = [];
  const counts = {};
  const versions = new Set();
  const digest = createHash("sha256");
  for (const [directory, cutoffKey] of migrationSources) {
    const folder = resolve(migrationsRoot, directory);
    const files = readdirSync(folder).filter((file) => file.endsWith(".sql")).sort();
    const cutoff = phase[cutoffKey];
    const through = cutoff === undefined ? files.length - 1 : files.findIndex((file) => file.slice(0, 14) === cutoff);
    if (cutoff !== null && cutoff !== undefined && through < 0) throw new Error(`Unknown migration cutoff for ${cutoffKey}.`);
    counts[directory] = through + 1;
    files.forEach((file, index) => {
      const [, version, name] = migrationFilename.exec(file) ?? [];
      if (!version || versions.has(version)) throw new Error(`Invalid or duplicate migration version in ${directory}/${file}.`);
      versions.add(version);
      const row = { directory, file, version, name };
      if (index > through) {
        pending.push(row);
        return;
      }
      const sql = readFileSync(resolve(folder, file), "utf8").replaceAll("\r\n", "\n");
      digest.update(`${directory}/${file}\n${sql}\n`);
      selected.push({ ...row, sql, sqlSha256: createHash("sha256").update(sql).digest("hex") });
    });
  }
  return { selected, pending, counts, sha256: digest.digest("hex") };
}
