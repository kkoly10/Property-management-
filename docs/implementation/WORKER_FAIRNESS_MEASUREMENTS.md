# Notification and document scan queue fairness

The ordinary email and document scan workers claim ready rows globally by `available_at` and `created_at`. PostgreSQL skips rows locked by another claimant. The current settlement commands fence results to the exact claim identifier. Rental fast mail uses a separate exact-job claim. The qualification replays the guarded batch and settlement commands with a busy workspace and a quiet workspace in the same disposable PostgreSQL database. [Email claim](../../supabase/migrations/20261204020110_name_verified_application_co_lessees.sql) · [Scan claim](../../supabase/migrations/20260828100000_phase_2_document_scan_lifecycle.sql) · [Settlement fencing](../../supabase/migrations/20261122144012_queue_attempt_and_runtime_health.sql)

## Reproduce the measurement

The harness reads the scheduled cadences and batch sizes from the repository. The default run models 48 ten-minute ticks after a backlog of 48 full busy batches. Each tick adds one busy job above batch capacity. The quiet workspace adds one due job every four ticks, starting at tick zero. After arrivals stop, the same worker continues until the last job settles. Synthetic enqueue timestamps place work in the order it would become eligible. Bulk seeding supplies ready queue rows and quarantined scan metadata. The actual database claims and fenced settlements run against those rows. [Qualification harness](../../scripts/validate-worker-fairness-postgres.mjs) · [Cadences](../../vercel.json) · [Batch sizes](../../src/lib/runtime/budget.ts)

```sh
node scripts/validate-worker-fairness-postgres.mjs
node scripts/validate-worker-fairness-postgres.mjs --scanner sandbox
node scripts/validate-worker-fairness-postgres.mjs --backlog-ticks 3 --busy-arrival-delta=-1
```

Set `CRECY_TEST_POSTGRES_BIN` to the PostgreSQL 17 binary directory when needed. The sandbox option uses the checked-in one-slot batch size. Scanner verdicts and mail receipts are synthetic in all runs. Claim round trips include starting `psql` and local contention. Modeled lag counts simulated cron intervals from eligibility to claim. The default workload uses one worker. The two-worker workload below measures overlapping claims. Provider times and settlement retries are outside these load measurements. [Separate claim and recovery proof](../../scripts/validate-worker-cutover-postgres.mjs)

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

## Local round-robin qualification

The candidate exposes separate notification and scan claim commands for the disposable database owner. The caller must use a PostgreSQL Unix socket, explicitly assume `service_role`, and enable the transaction-local test setting. The checked-in API and cron routes still call the existing FIFO commands. An API session through the gateway lacks the required database session identity even if it has the worker role. [Local candidate migration](../../supabase/migrations/20261204021750_add_local_workspace_fair_queue_claims.sql)

Each notification channel and the scan queue have separate claim histories. A lane serves workspaces with the oldest recorded turns first and uses chronological order within each workspace. Platform-wide notifications participate under one system position in their channel. A claim and its turn commit together. A single ready workspace can fill all slots. A one-slot scanner carries its last committed turn into the next invocation. [Local qualifier](../../scripts/validate-worker-fairness-postgres.mjs)

Notification claims use the existing exact-job guards for preference and recipient checks. Scan claims lock the exact quarantined version and check its workspace, storage bucket, object path, and checksum before claiming it. Fenced settlement and retry scheduling use the existing commands, and a retry rejoins the same lane when it becomes eligible.

Append-only turns avoid a shared workspace update lock during claiming. Overlapping workers can read the same last committed turn and claim different unlocked jobs from one workspace. Rotation applies across committed calls. Any wider activation needs a bounded retention and compaction decision for turn history, preserving the latest committed turn for each lane and workspace. It also needs a concurrent and higher-cardinality load check with queue age and throughput budgets. Current fixture coverage uses two workspaces and synthetic results.

```sh
node scripts/validate-worker-fairness-postgres.mjs --selection fair
node scripts/validate-worker-fairness-postgres.mjs --selection fair --scanner sandbox
```

In the same overloaded workload, the candidate kept every slot filled and all 12 quiet jobs in each queue reached service during the sustained phase. The remaining busy jobs settled in the drain.

| Queue and slot count | Busy / quiet claims in the 48 ticks | First quiet claim, FIFO → candidate | Quiet lag p95, FIFO → candidate |
|---|---:|---:|---:|
| Email, six slots | 276 / 12 | 490 → 0 min | 580 → 0 min |
| Relay scan, three slots | 132 / 12 | 490 → 0 min | 670 → 0 min |
| Sandbox scan, one slot | 36 / 12 | 500 → 10 min | 1,050 → 10 min |

A zero-minute result means service in the same modeled tick. The safety checks also exercise overlapping claims on different jobs in one workspace, rollback of a claim and its turn, stale settlement after a retry, channel isolation, system notifications, preserved FIFO callers, recipient guards, and rejection of a mismatched scan workspace. These checks use real worker commands with synthetic receipts and scan verdicts.

The comparison used PostgreSQL 17.12 with 184 expand and seven contract migrations and ordered migration digest `bd8a6a7e8a84c92751fb4ff9e6a85ba9db280695a21efae74664b471a9eb0ce9`. In paired relay workload runs on the shared Cloud host, database claim latency p50 / p95 went from 79.56 / 181.78 ms to 97.97 / 207.95 ms for email and from 7.11 / 27.66 ms to 42.43 / 181.08 ms for scans. The one-slot scan candidate measured 15.74 / 39.52 ms in its own run. These timings use the database clock around the claim RPC and exclude settlement and subprocess startup. The candidate recomputes the available workspace heads between slots. Characterize that cost on representative queue sizes before expanding activation.

## Nine-workspace load on December 11, 2026

The 253-expand and seven-contract replay used PostgreSQL 17.12 and ordered digest
`2b0cb86a6f1cadbba3dadbd1a9b13d72facf66927e99237a82a8ac4ccc3ebd8a`.
Each run started with 12 busy batches of backlog and measured 24 sustained ticks.
Eight quieter workspaces each supplied one arrival every four ticks, with staggered
offsets. The harness checked the order-independent one-rotation bound, filled every
available claim slot and settled all jobs through the real command. Held-claim,
rollback and stale-settlement checks also passed. [Local qualifier](../../scripts/validate-worker-fairness-postgres.mjs)

| Queue and slots | Quiet claims during load, FIFO → candidate | Maximum quiet lag through drain, FIFO → candidate | Database claim p95, FIFO → candidate |
|---|---:|---:|---:|
| Email, six slots, relay run | 16 of 48 → 48 of 48 | 240 → 0 min | 25.56 → 66.60 ms |
| Relay scan, three slots | 12 of 48 → 48 of 48 | 360 → 0 min | 7.39 → 10.45 ms |
| Sandbox scan, one slot | 6 of 48 → 21 of 48 | 840 → 300 min | 5.35 → 7.84 ms |

In the one-slot candidate all eight quieter workspaces received service during load.
Two received no service during the equivalent FIFO observation. Both runs needed
84 drain ticks under the same offered load. The higher-cardinality result describes
the trade-off between claim cost and workspace wait under this workload. The
scheduled routes continue to use FIFO. Hosted activation requires representative
arrivals, provider timings, concurrency and approved turn-history retention.
The evidence manifest has SHA-256
`2cfd928d9f6108723b6bcbacb7c6cc3834c0cf298625b3409afb21ab8802b8be`.

```sh
node scripts/validate-worker-fairness-postgres.mjs --ticks 24 --backlog-ticks 12 --quiet-workspaces 8 --selection fifo
node scripts/validate-worker-fairness-postgres.mjs --ticks 24 --backlog-ticks 12 --quiet-workspaces 8 --selection fair
```

Repeat both with `--scanner sandbox` to use the one-slot scan profile.

## Two overlapping workers on the 274-migration schema

PostgreSQL 17.12 replayed 274 expand and seven contract migrations with ordered digest `cb5d04d8aff41aeb4c59e10d7dcc80dacdc876f73670e37fa6e7648c6d334467`. The workload used one busy workspace, eight quiet workspaces and 24 sustained ticks per queue. At each tick, one PostgreSQL session held its claimed rows in an open transaction while a second session acquired and committed a separate batch. The harness confirmed the different database session IDs, the held transaction, disjoint job IDs, exact scope and claim fences. All jobs settled once, both workers filled their available slots during sustained load and all scans applied their exact synthetic verdict. [Qualification harness](../../scripts/validate-worker-fairness-postgres.mjs)

| Queue and slots per worker | Quiet claims during load, FIFO → local rotation | Maximum quiet lag through drain, FIFO → local rotation | Database claim p95, FIFO → local rotation |
|---|---:|---:|---:|
| Email, six slots, relay run | 18 of 48 → 48 of 48 | 180 → 0 min | 33.09 → 105.20 ms |
| Relay scan, three slots | 16 of 48 → 48 of 48 | 240 → 0 min | 67.92 → 31.99 ms |
| Sandbox scan, one slot | 9 of 48 → 40 of 48 | 480 → 80 min | 16.33 → 19.98 ms |

Both one-slot runs drained in 48 ticks. Local rotation served all eight quieter workspaces during peak load, while sustained claims for the busiest workspace went from 39 to eight. The test establishes concurrent claim behavior with synthetic arrivals and finishes. Hosted runs still need real traffic and provider throughput data, a queue-age budget and a decision on turn-history retention. Scheduled handlers continue to use FIFO.

```sh
node scripts/validate-worker-fairness-postgres.mjs --ticks 24 --backlog-ticks 12 --quiet-workspaces 8 --workers 2 --selection fifo
node scripts/validate-worker-fairness-postgres.mjs --ticks 24 --backlog-ticks 12 --quiet-workspaces 8 --workers 2 --selection fair
```

Repeat both commands with `--scanner sandbox` for the one-slot comparison. The four paired workload runs and the single-worker safety check are recorded in a manifest with SHA-256 `15cea4793e11e45abc7feaf800c73970017a97fe33447fb437ea6ccb53285a87`.
