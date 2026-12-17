// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { reconcileRuntimeHeartbeats } from "../../../scripts/reconcile-runtime-heartbeats.mjs";

const release = {
  deploymentId: "dpl_SyntheticTarget12345678",
  deploymentRevision: "1234567890abcdef1234567890abcdef12345678",
  cutoverAt: "2026-12-04T03:30:00.000Z",
};

type SyntheticHeartbeat = {
  deploymentId?: string | null;
  deploymentRevision?: string | null;
  startedAt: string;
  finishedAt: string;
  status: number | string;
};

function snapshot() {
  const heartbeat = (startedAt: string, finishedAt: string): SyntheticHeartbeat => ({ deploymentId: release.deploymentId,
    deploymentRevision: release.deploymentRevision, startedAt, finishedAt, status: 200 });
  return { generatedAt: "2026-12-04T04:20:06.000Z", operations: { runtime: { heartbeats: {
    "recurring-charges": heartbeat("2026-12-04T04:00:00.001Z", "2026-12-04T04:00:05.000221+00:00"),
    notifications: heartbeat("2026-12-04T04:20:00.001Z", "2026-12-04T04:20:01.000221+00:00"),
    "document-scans": heartbeat("2026-12-04T04:20:00.001Z", "2026-12-04T04:20:04.000221+00:00"),
    "operational-sweep": heartbeat("2026-12-04T04:17:00.001Z", "2026-12-04T04:18:01.000221+00:00"),
  } } } };
}

function job(report: ReturnType<typeof reconcileRuntimeHeartbeats>, name: string) {
  const entry = report.jobs.find((item) => item.job === name);
  if (!entry) throw new Error(`Runtime report omitted ${name}.`);
  return entry;
}

describe("offline runtime release reconciliation", () => {
  it("requires four fresh, successful post-cutover runs with exact provenance", () => {
    const observation = snapshot();
    const report = reconcileRuntimeHeartbeats(release, observation);
    expect(report.matchesExpectedRelease).toBe(true);
    expect(report.generatedAt).toBe(observation.generatedAt);
    expect(report.jobs.map(({ job: name, schedule, health }) => [name, schedule, health])).toEqual([
      ["recurring-charges", "0 * * * *", "On schedule"],
      ["notifications", "*/10 * * * *", "On schedule"],
      ["document-scans", "*/10 * * * *", "On schedule"],
      ["operational-sweep", "17 4 * * *", "On schedule"],
    ]);
  });

  it("rejects stale-build provenance even when the displayed prefixes match", () => {
    const observation = snapshot();
    const heartbeats = observation.operations.runtime.heartbeats;
    heartbeats.notifications.deploymentId = release.deploymentId.slice(0, -1) + "9";
    heartbeats["document-scans"].deploymentRevision = release.deploymentRevision.slice(0, -1) + "9";
    const report = reconcileRuntimeHeartbeats(release, observation);
    expect(report.matchesExpectedRelease).toBe(false);
    expect(job(report, "notifications").issues).toEqual(["Deployment ID differs from the expected release"]);
    expect(job(report, "document-scans").issues).toEqual(["Deployment revision differs from the expected release"]);
  });

  it("reports absent jobs, legacy rows, and incomplete or malformed provenance", () => {
    const observation = snapshot();
    const heartbeats = observation.operations.runtime.heartbeats;
    Reflect.deleteProperty(heartbeats, "recurring-charges");
    heartbeats.notifications.deploymentId = null;
    delete heartbeats.notifications.deploymentRevision;
    heartbeats["document-scans"].deploymentRevision = null;
    heartbeats["operational-sweep"].deploymentId = "dpl_short";
    const report = reconcileRuntimeHeartbeats(release, observation);
    expect(report.matchesExpectedRelease).toBe(false);
    expect(job(report, "recurring-charges").issues).toEqual(["Heartbeat is missing"]);
    expect(job(report, "notifications").issues).toEqual(["Deployment ID is missing", "Deployment revision is missing"]);
    expect(job(report, "document-scans").issues).toEqual(["Deployment revision is missing"]);
    expect(job(report, "operational-sweep").issues).toEqual(["Deployment ID is invalid"]);
  });

  it("blocks partial failure, total failure, and malformed HTTP status", () => {
    const observation = snapshot();
    const heartbeats = observation.operations.runtime.heartbeats;
    heartbeats.notifications.status = 207;
    heartbeats["document-scans"].status = 502;
    heartbeats["operational-sweep"].status = "200";
    const report = reconcileRuntimeHeartbeats(release, observation);
    expect(report.matchesExpectedRelease).toBe(false);
    expect(job(report, "notifications").issues).toEqual(["Needs attention"]);
    expect(job(report, "document-scans").issues).toEqual(["Failed"]);
    expect(job(report, "operational-sweep").issues).toEqual(["HTTP status is invalid"]);
  });

  it("shares the notification and daily-sweep freshness rejection boundaries", () => {
    const observation = snapshot();
    const expected = { ...release, cutoverAt: "2026-12-03T02:00:00.000Z" };
    const heartbeats = observation.operations.runtime.heartbeats;
    heartbeats.notifications.startedAt = "2026-12-04T03:55:04.000Z";
    heartbeats.notifications.finishedAt = "2026-12-04T03:55:06.000Z";
    heartbeats["operational-sweep"].startedAt = "2026-12-03T02:19:00.000Z";
    heartbeats["operational-sweep"].finishedAt = "2026-12-03T02:20:06.000Z";
    expect(reconcileRuntimeHeartbeats(expected, observation).matchesExpectedRelease).toBe(true);
    heartbeats.notifications.finishedAt = "2026-12-04T03:55:05.999Z";
    heartbeats["operational-sweep"].finishedAt = "2026-12-03T02:20:05.999Z";
    const report = reconcileRuntimeHeartbeats(expected, observation);
    expect(report.matchesExpectedRelease).toBe(false);
    expect(job(report, "notifications").issues).toEqual(["Overdue"]);
    expect(job(report, "operational-sweep").issues).toEqual(["Overdue"]);
  });

  it("checks UTC offsets, strict cutoff, and PostgreSQL sub-millisecond ordering", () => {
    const observation = snapshot();
    const expected = { ...release, cutoverAt: "2026-12-04T03:30:00.001003Z" };
    const heartbeats = observation.operations.runtime.heartbeats;
    heartbeats["recurring-charges"].startedAt = "2026-12-03T22:30:00.001003-05:00";
    heartbeats.notifications.startedAt = "2026-12-04T04:20:01.000222Z";
    heartbeats["document-scans"].finishedAt = "2026-12-04T04:20:06.000001Z";
    const report = reconcileRuntimeHeartbeats(expected, observation);
    expect(report.matchesExpectedRelease).toBe(false);
    expect(job(report, "recurring-charges").issues).toEqual(["Invocation did not start after cutover"]);
    expect(job(report, "notifications").issues).toEqual(["Invocation finished before it started"]);
    expect(job(report, "document-scans").issues).toEqual(["Invocation finished after the snapshot was generated"]);
  });

  it("rejects missing time zones, calendar rollover, shortened revisions, and pre-cutover snapshots", () => {
    const observation = snapshot();
    expect(() => reconcileRuntimeHeartbeats({ ...release, cutoverAt: "2026-12-04T03:30:00" }, observation)).toThrow(/cutoverAt/);
    expect(() => reconcileRuntimeHeartbeats({ ...release, deploymentRevision: release.deploymentRevision.slice(0, 12) }, observation))
      .toThrow(/full deployment ID and lowercase Git revision/);
    expect(() => reconcileRuntimeHeartbeats(release, { ...observation, generatedAt: release.cutoverAt })).toThrow(/after the cutover/);
    expect(() => reconcileRuntimeHeartbeats(release, { generatedAt: observation.generatedAt })).toThrow(/operations.runtime.heartbeats/);
    observation.operations.runtime.heartbeats.notifications.startedAt = "2026-11-31T04:20:00Z";
    expect(job(reconcileRuntimeHeartbeats(release, observation), "notifications").issues)
      .toEqual(["Start and finish require valid timestamps with a time zone"]);
  });

  it("returns exit statuses for a matching release, insufficient evidence, and invalid input", () => {
    const script = fileURLToPath(new URL("../../../scripts/reconcile-runtime-heartbeats.mjs", import.meta.url));
    const scratch = mkdtempSync(resolve(tmpdir(), "crecy-heartbeat-test-"));
    const expectedFile = resolve(scratch, "release.json");
    const observationFile = resolve(scratch, "runtime.json");
    const run = () => spawnSync(process.execPath, [script, expectedFile, observationFile], { encoding: "utf8" });
    try {
      writeFileSync(expectedFile, JSON.stringify(release));
      writeFileSync(observationFile, JSON.stringify(snapshot()));
      const pass = run();
      expect(pass.status, pass.stderr).toBe(0);
      expect(JSON.parse(pass.stdout).matchesExpectedRelease).toBe(true);
      const observation = snapshot();
      observation.operations.runtime.heartbeats.notifications.deploymentId = null;
      writeFileSync(observationFile, JSON.stringify(observation));
      const blocked = run();
      expect(blocked.status, blocked.stderr).toBe(1);
      expect(JSON.parse(blocked.stdout).matchesExpectedRelease).toBe(false);
      writeFileSync(observationFile, "{");
      const invalid = run();
      expect(invalid.status).toBe(2);
      expect(invalid.stderr).toContain("Could not read the runtime observation JSON file");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
