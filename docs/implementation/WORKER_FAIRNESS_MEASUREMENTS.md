# Notification and document scan queue fairness

The ordinary email and document scan workers claim ready rows globally by `available_at` and `created_at`. PostgreSQL skips rows locked by another claimant. The current settlement commands fence results to the exact claim identifier. Rental fast mail uses a separate exact-job claim. The qualification replays the guarded batch and settlement commands with a busy workspace and a quiet workspace in the same disposable PostgreSQL database. [Email claim](../../supabase/migrations/20261204020110_name_verified_application_co_lessees.sql) · [Scan claim](../../supabase/migrations/20260828100000_phase_2_document_scan_lifecycle.sql) · [Settlement fencing](../../supabase/migrations/20261122144012_queue_attempt_and_runtime_health.sql)

## Reproduce the measurement

The harness reads the scheduled cadences and batch sizes from the repository. The default run models 48 ten-minute ticks after a backlog of 48 full busy batches. Each tick adds one busy job above batch capacity. The quiet workspace adds one due job every four ticks, starting at tick zero. After arrivals stop, the same worker continues until the last job settles. Synthetic enqueue timestamps place work in the order it would become eligible. Bulk seeding supplies ready queue rows and quarantined scan metadata. The actual database claims and fenced settlements run against those rows. [Qualification harness](../../scripts/validate-worker-fairness-postgres.mjs) · [Cadences](../../vercel.json) · [Batch sizes](../../src/lib/runtime/budget.ts)

```sh
node scripts/validate-worker-fairness-postgres.mjs
node scripts/validate-worker-fairness-postgres.mjs --scanner sandbox
node scripts/validate-worker-fairness-postgres.mjs --backlog-ticks 3 --busy-arrival-delta=-1
```

Set `CRECY_TEST_POSTGRES_BIN` to the PostgreSQL 17 binary directory when needed. The sandbox option uses the checked-in one-slot batch size. Scanner verdicts and mail receipts are synthetic in all runs. Claim round trips include starting `psql` and local contention. Modeled lag counts simulated cron intervals from eligibility to claim. Provider time, settlement retries, and capacity from overlapping workers are outside this load measurement. [Separate overlapping-claim and recovery proof](../../scripts/validate-worker-cutover-postgres.mjs)

## Measurements

All three runs used PostgreSQL 17.12 with 181 expand and seven contract migrations. The ordered migration digest was `431dac6507dd69b2a49a39cebea6103bc65cd4a9a4ef707a7fecea8b9e3119ac`. Every seeded job settled once, and every completed synthetic scan applied its exact version verdict.

| Scenario | Busy / quiet claims in the 48 ticks | First quiet claim after its arrival | Busy lag p50 / p95 | Quiet lag p50 / p95 / max | Drain ticks |
|---|---:|---:|---:|---:|---:|
| Overloaded email, six slots | 288 / 0 | 490 min | 490 / 570 min | 530 / 580 / 580 min | 58 |
| Overloaded relay scan, three slots | 144 / 0 | 490 min | 510 / 660 min | 570 / 670 / 670 min | 68 |
| Overloaded sandbox scan, one slot | 48 / 0 | 500 min | 630 / 1,030 min | 750 / 1,050 / 1,050 min | 108 |
| Email with headroom, six slots | 258 / 12 | 30 min | 0 / 30 min | 0 / 30 / 30 min | 0 |
| Relay scan with headroom, three slots | 105 / 12 | 30 min | 0 / 30 min | 0 / 30 / 30 min | 0 |

In all overloaded runs the 12 quiet jobs stayed due through the eight-hour observation window. The busy backlog consumed every slot in that window. Later quiet jobs reached service during the drain after the jobs ahead of them. In the headroom control, every quiet job received service within three ticks of eligibility and both queues cleared before arrivals stopped. A hosted service objective requires representative arrivals and measured provider capacity.

The local claim p50 / p95 round trips were 41.97 / 247.97 ms for overloaded email in the relay run, 21.81 / 48.35 ms for overloaded relay scans, and 20.67 / 78.75 ms for overloaded sandbox scans. Test processes shared the Cloud CPU during measurement.

## Criteria for a fairness policy

- Preserve the eligibility rules for due time, recipient authority, notification preferences, document quarantine, and retries. Preserve chronological order within each workspace and the exact claim fence for settlement. Give system notifications with no workspace ID an explicit scheduling position. Keep the existing exact-job path for eligible fast mail.
- Use all claim slots when eligible work exists. One ready workspace can fill the batch. When workspaces compete, a scheduler can take one job from each before using remaining slots for another pass. Track a durable position by queue and channel so scheduling carries across cron ticks. With one scan slot and two continuously ready workspaces, the candidate rotates to the other workspace on the next tick. A per-batch reset to oldest-first would preserve the observed delay at batch size one.
- Advance a service position only when a claim succeeds. Use nonblocking claims and test concurrent dispatch, transactional rollback, lost attempts, and retry recovery before rollout. Measure the indexed lookup with more simultaneous workspaces and confirmed load, then compare quiet claim age, dominant throughput, claim latency, slot utilization, and duplicate settlement prevention.
- Choose the service objective against representative demand. One ready job per workspace per pass implies a longer pass as the number of ready workspaces grows, and more demand than available slots still grows the queue. If recovery work needs dedicated service, define its eligibility, capacity, and effect on ordinary work explicitly and benchmark both classes. Keep hosted cadence and provider limits separate from the database fairness decision.
