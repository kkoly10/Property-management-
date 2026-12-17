# Runtime heartbeat reconciliation

Use the offline comparator to check whether all four latest scheduled job heartbeats match a release. Prepare `expected-release.json` from the trusted release record. Include the full Vercel deployment ID, complete Git revision, and the UTC time of the alias cutover. Keep this record independent of the heartbeat download. The values below are synthetic.

```json
{
  "deploymentId": "dpl_SyntheticTarget12345678",
  "deploymentRevision": "1234567890abcdef1234567890abcdef12345678",
  "cutoverAt": "2026-12-04T03:30:00.000Z"
}
```

With a platform administrator session verified by an authenticator, select **Download runtime observations** in **Platform → Operations**. The download from `/api/v1/platform/runtime-observations` includes `generatedAt` and `operations.runtime.heartbeats`. PostgreSQL records `generatedAt` after reading the heartbeats. Collect a fresh download when confirming the current release. [Observation endpoint](../../src/app/api/v1/platform/runtime-observations/route.ts) · [Database capture clock](../../supabase/migrations/20261204022000_timestamp_runtime_observations_after_read.sql)

An observation taken after migration 22400 also contains `operations.runtime.restrictedEvidenceScans` with the current ready count and oldest ready time. Review those fields alongside the other queue and provider evidence. The heartbeat comparator evaluates scheduler provenance and outcomes. [Restricted evidence queue](./RUNTIME_WORKER_RECOVERY.md#restricted-evidence-queue)

Run from the repository root with Node.js 22.18 or later. The comparator reads the two local files and requires no application credentials or network access.

```sh
node scripts/reconcile-runtime-heartbeats.mjs \
  /path/to/expected-release.json \
  /path/to/crecy-runtime-observations.json
```

The report uses the checked-in cron schedules and freshness windows. Every heartbeat needs the exact deployment ID and revision, a start strictly after cutover, a finish at or after its start and no later than capture, and an **On schedule** status at `generatedAt`. Missing and legacy records, mismatched identifiers, clock-order violations, overdue runs, partial failures (`207`), and failed statuses block the check. The daily sweep can only qualify after a post-cutover invocation finishes. [Cron schedules](../../src/lib/runtime/schedule.ts) · [Freshness and status rules](../../src/lib/runtime/health.ts)

| Exit | Result |
| --- | --- |
| `0` | All four heartbeats match and are healthy as of capture. |
| `1` | The JSON report names the jobs with missing or insufficient evidence. |
| `2` | The input files could not be read, or their overall structure or capture time makes the comparison invalid. |

The download contains the latest recorded invocation per job. A successful invocation can have zero due items. Independently confirm the alias history, scheduler caller inventory, old-worker drain, queue progress, alerts, and provider outcomes before approving a rollout. Preserve the release record and capture with the report. The comparator trusts the supplied files and evaluates freshness as of the capture time. [Worker recovery](./RUNTIME_WORKER_RECOVERY.md) · [Heartbeat provenance migration](../../supabase/migrations/20261204021980_bind_runtime_heartbeats_to_deployment.sql)

The synthetic suite covers all four schedules, exact provenance, missing or legacy data, unsuccessful outcomes, freshness boundaries, sub-millisecond ordering, and CLI exit statuses. [Synthetic tests](../../src/lib/runtime/heartbeat-reconciliation.test.ts)

```sh
pnpm exec vitest run src/lib/runtime/heartbeat-reconciliation.test.ts src/lib/runtime/health.test.ts
```
