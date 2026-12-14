# Native portfolio contention on the 208-migration checkpoint

PostgreSQL 17.12 replayed 208 expand and seven contract migrations from `2198a2b7455d0dfcf8aa2ed071475e98bda75b6b` with the measurement fixture below. The ordered migration SHA-256 was `631e5c404503a40735599179cea816510f681a640e5502e99538fe605a03c14a`. The runs used private disposable databases and ran sequentially on the same Cloud executor. [Native portfolio fixture](../../scripts/validate-professional-portfolio-postgres.mjs) · [Measurement fixture](../../scripts/measure-professional-portfolio-concurrency.mjs)

The 150-unit first cycle used the published Pro limit. The 500- and 1,000-unit fixtures temporarily increased the limit in their own databases. At both larger sizes an open transaction held the first due rent schedule. PostgreSQL reported the rent worker blocked while two staff sessions successfully read the exact authorized repair IDs and the statement draft for the requested book, owner, property and period. The second cycle posted 500 and 1,000 charges after release. All journals balanced and the top-level RPC plans wrote zero temporary blocks.

| Units | Read | p50 / p95 while rent was blocked | p50 / p95 after lock release |
|---:|---|---:|---:|
| 500 | Scoped repair page | 82.52 / 134.95 ms | 86.21 / 137.18 ms |
| 500 | Owner statement draft | 21.31 / 52.88 ms | 14.27 / 23.66 ms |
| 1,000 | Scoped repair page | 182.29 / 494.59 ms | 225.66 / 668.87 ms |
| 1,000 | Owner statement draft | 40.28 / 60.03 ms | 71.97 / 97.21 ms |

The controlled lock windows lasted at least 1,109 ms and 2,537 ms. Each percentile uses 12 server-side samples per phase. At that sample size, the nearest-rank p95 is the sample maximum. The fixture includes one open and one historical repair per unit. Browser and API timing, representative queue load, sustained throughput and provider costs require further qualification. [Earlier measurements](./CRECY_ARCHITECTURE_BUILDOUT.md#synthetic-portfolio-contention)

Each of the three first cycles matched nine independently calculated financial amounts in minor units. The synthetic resident receipt was 100,001, the provider fee 1,250, the payout 98,751, the vendor expense and statement expense 32,000 each, the owner remittance 40,000, the vendor payable zero and the operating clearing balance 26,751. Remaining owner payable was 2,928,465 at 150 units, 9,933,050 at 500 units and 19,948,100 at 1,000 units. Every case finalized five statements and recorded zero provider calls. [First-cycle accounting fixture](../../scripts/validate-professional-first-cycle-accounting.mjs)

With PostgreSQL 17 on `PATH`, run the commands below one at a time. `CRECY_TEST_POSTGRES_BIN` can specify the binary directory.

```sh
node scripts/validate-professional-portfolio-postgres.mjs
node scripts/validate-professional-portfolio-postgres.mjs --benchmark 500
node scripts/validate-professional-portfolio-postgres.mjs --benchmark 1000
```

## Current-migration check on December 11, 2026

PostgreSQL 17.12 repeated all three synthetic portfolio sizes with 253 expand and
seven contract migrations. Each case finalized five statements and matched its
opening balances and first-month rent. All journals balanced. The 500- and 1,000-unit
fixtures each completed a second rent cycle while preserving the exact scoped
maintenance page and owner statement draft. The controlled lock windows lasted
at least 1,098 ms and 1,789 ms. Both top-level RPC plans reported zero temporary writes.

| Units | Read | p50 / p95 while rent was blocked | p50 / p95 after lock release |
|---:|---|---:|---:|
| 500 | Scoped repair page | 71.01 / 228.85 ms | 70.07 / 93.11 ms |
| 500 | Owner statement draft | 12.09 / 20.70 ms | 14.60 / 22.94 ms |
| 1,000 | Scoped repair page | 134.48 / 237.72 ms | 142.82 / 271.49 ms |
| 1,000 | Owner statement draft | 42.63 / 66.16 ms | 40.94 / 79.46 ms |

Each percentile uses 12 server-side samples per phase on the shared Cloud host.
The published Pro limit remained in force for 150 units. The larger fixtures used
local overrides. API timing, provider costs and representative sustained throughput
still require measurement. The evidence manifest has SHA-256
`f1aa65479c7fda9ce2718c8cc57e34476991d02e50bec079f90f9b2f545c35df`.

## Competing-workspace fixture

Run `node scripts/validate-professional-portfolio-postgres.mjs --competing-workspaces`
with PostgreSQL 17 and a private temporary directory. The fixture replays the
current expand and contract migrations over a single disposable Unix-socket
cluster. A 150-unit Pro workspace and a separate 10-unit Pro workspace use
ordinary limits and have separate staff, books, schedules and repair histories.

The fixture holds a due schedule in the larger workspace and checks the actual
PostgreSQL blocking session. Before releasing it, the smaller workspace must
post its own second cycle, return its exact authorized repair page and statement
draft, and reject reciprocal cross-workspace reads. After release, the larger
workspace must post its own second cycle. Each workspace must have the expected
rent total and distinct scoped balanced journals, and provider counters must
remain zero. Timings describe this synthetic local contention window. Use the
separate capacity modes for 500 and 1,000 units.

The exact `dd2f1ab` run used 265 expand and seven contract migrations. The
10-unit workspace completed both scoped reads and booked ten distinct balanced
journals while the 150-unit workspace remained blocked. After release the larger
workspace booked 150 distinct balanced journals. The provider counters stayed
at zero, and both cross-workspace reads were denied. The native evidence seal
has SHA-256 `d8640751c6b8f313ecce9530eb9b64ba4824362c48199665b8aec3e170d8431d`.

## Current-migration check on December 13, 2026

Revision `dfa487d` repeated the 150-, 500-, and 1,000-unit fixtures on
PostgreSQL 17.12 with 268 expand and seven contract migrations. Each size
finalized five statements and kept its opening positions and rents balanced.
The 150-unit fixture used the published Pro limit. The larger fixtures used
disposable entitlement overrides. The 500- and 1,000-unit runs held the rent
worker for at least 866 ms and 1,730 ms respectively. Both completed every
second-cycle charge and retained the exact scoped repair page and statement
draft, with zero temporary writes at the top level of both RPC plans.

| Units | Read | p50 / p95 while rent was blocked | p50 / p95 after lock release |
|---:|---|---:|---:|
| 500 | Scoped repair page | 69.32 / 75.79 ms | 69.27 / 112.27 ms |
| 500 | Owner statement draft | 14.60 / 34.24 ms | 14.33 / 22.45 ms |
| 1,000 | Scoped repair page | 137.25 / 173.05 ms | 137.03 / 147.62 ms |
| 1,000 | Owner statement draft | 31.82 / 40.81 ms | 40.73 / 46.44 ms |

Each phase has 12 server-side samples. The separate competing-workspace run
posted ten balanced journals in the 10-unit workspace while the 150-unit
workspace remained blocked. Cross-workspace reads were denied in both directions. The
larger workspace posted 150 balanced second-cycle journals after release.
All five provider counters stayed at zero.

An independent replay sampled the proportional set size of the disposable
PostgreSQL postmaster and its server processes every 250 ms. The sampled
peaks were 51.7 MiB at 150 units, 64.9 MiB at 500 units, 73.4 MiB at 1,000
units, and 60.2 MiB in the competing-workspace run. These figures measure
PostgreSQL process memory on the shared Cloud executor. Hosted API latency,
sustained throughput, and provider costs still require representative runs.
The sealed evidence has SHA-256
`b6bdba02e7eff3d0900919fb6234aeb5827089bb5a7f5685f6c47d06e206cfce`.

## Authenticated application measurements on December 13, 2026

The connected benchmark at `c6027f5` reused the sealed 269 application build
and fresh disposable PostgreSQL 17.12 and Auth. Each size had its own synthetic
workspace and users. The property-scoped operator opened the exact 25 repair
rows in Chromium while a separate operator requested the exact owner statement
draft through HTTP. The browser waited for the repair register and its links.
The draft measurement included the response body. The scoped manager was
denied the draft, and every authorized response retained the expected property,
owner, accounting book, period, amounts and calculation hash.

| Units | Read | p50 / p95 while rent was blocked | p50 / p95 after lock release |
|---:|---|---:|---:|
| 150 | Repair register navigation | 457.28 / 601.57 ms | 310.77 / 384.99 ms |
| 150 | Owner draft HTTP | 86.10 / 204.50 ms | 74.30 / 125.20 ms |
| 500 | Repair register navigation | 417.16 / 562.00 ms | 462.13 / 501.46 ms |
| 500 | Owner draft HTTP | 65.80 / 191.70 ms | 73.90 / 104.10 ms |
| 1,000 | Repair register navigation | 628.64 / 811.74 ms | 518.15 / 966.74 ms |
| 1,000 | Owner draft HTTP | 108.60 / 497.10 ms | 748.30 / 1,293.40 ms |

Each phase contains eight paired samples, so the nearest-rank p95 is the
sample maximum. Draft response bodies were 865, 871 and 871 UTF-8 bytes.
The confirmed lock waits lasted at least 3,838, 3,831 and 5,466 ms. The
workers completed 285, 615 and 1,431 ms after release. After-release samples
could overlap resumed rent processing, including the higher draft timings
at 1,000 units. Each run posted exactly the expected second-cycle charges
and balanced journals. The disposable capacity override was restored after
each larger seed. All provider and payment-attempt counters stayed at zero.

The timings describe these synthetic requests on the shared Cloud executor.
Hosted throughput, ongoing worker lag and real provider costs still require
representative observations. The connected evidence seal has SHA-256
`88b7895a0a8efc3b1e3383546b3a20cb034155312aa402e2d4d05c20a120efe1`.
[Connected benchmark fixture](../../e2e-local/professional-portfolio-performance.spec.ts)

## PostgreSQL recheck on 275 migrations

The exact `664674e` source replayed 275 expand and seven contract migrations
on PostgreSQL 17.12 in four new disposable clusters. The 150-unit fixture
used its published Pro limit. The 500- and 1,000-unit fixtures restored their
temporary capacity overrides after seeding. Each run finalized five owner
statements, preserved the exact $320 external vendor expense and $400 owner
remittance, and left zero unbalanced journals and provider calls.

| Units | First portfolio repair page | Scoped repair p95 while rent was blocked | Exact owner draft p95 while rent was blocked |
|---:|---:|---:|---:|
| 150 | 39 ms | — | — |
| 500 | 69 ms | 121.02 ms | 23.24 ms |
| 1,000 | 120 ms | 192.50 ms | 57.57 ms |

The separate 150-versus-10 run posted the smaller workspace's 10 charges
and balanced journals while the larger workspace still waited for its rent
lock. It blocked cross-workspace repair and statement reads in both
directions. The larger workspace subsequently posted its 150 charges and
balanced journals. Both ran at their ordinary limit. The five provider
event and delivery counters stayed at zero.

These PostgreSQL wall-clock samples include client invocation. Each
blocked-phase p95 uses 12 samples. The first-page column is one sample per
portfolio. The evidence seal is
`2c6d22ab694a2f68b8d710adf537993d9bf6ce873a3808d466f5e394a6ddf680`.
[Native fixture](../../scripts/validate-professional-portfolio-postgres.mjs)

## PostgreSQL recheck on 282 migrations

Revision `62fbe32` replayed 282 expand and seven contract migrations in
disposable PostgreSQL 17.12. The 500- and 1,000-unit fixtures used local
entitlement overrides. Each finalized five owner statements, posted the
expected second-cycle charges and left zero unbalanced journals or provider
calls.

| Units | First portfolio repair page | Scoped repair p50 / p95 while rent was blocked | Exact owner draft p50 / p95 while rent was blocked |
|---:|---:|---:|---:|
| 500 | 68 ms | 82.97 / 113.85 ms | 20.66 / 31.82 ms |
| 1,000 | 116 ms | 145.56 / 288.26 ms | 42.13 / 57.92 ms |

In the separate 150-versus-10 run, the smaller workspace posted 10 balanced
charges while the larger workspace still waited for its rent lock. After
release, the larger workspace posted 150 balanced charges. Cross-workspace
repair and statement reads were denied in both directions. Both workspaces
used their ordinary limits and all five provider event and delivery counters
were zero.

Each blocked phase used 12 PostgreSQL wall-clock samples on the shared local
executor. Hosted performance budgets and provider costs remain release
decisions. The evidence seal is
`6d58d222aafb223045fd2691287535875dafe94e1748b87a3da6c5b1a40018b4`.

## Exact 285-migration portfolio and scheduling measurements

Four disposable PostgreSQL 17.12 runs at `ae2930e` used 285 expand and seven
contract migrations with ordered SHA-256
`49e92423203bd9908ac5db925dd69ed1ad320292f459c5e728483f8f77a69352`.
The 150-unit first cycle used the normal Pro limit. The 500- and 1,000-unit
cases used local entitlement overrides. Each finalized five statements,
reconciled the expected opening and first-cycle amounts, and recorded zero
unbalanced journals and zero provider calls. The larger workspaces kept
their exact scoped repair and statement reads available while PostgreSQL
waited on a held rent schedule.

| Units | First portfolio repair page | Scoped repair p50 / p95 while rent waited | Exact owner draft p50 / p95 while rent waited |
|---:|---:|---:|---:|
| 150 | 31 ms | First-cycle fixture | First-cycle fixture |
| 500 | 72 ms | 73.15 / 81.82 ms | 14.91 / 25.28 ms |
| 1,000 | 144 ms | 161.08 / 249.08 ms | 38.45 / 61.31 ms |

Each blocked phase used 12 samples. The nearest-rank p95 is the largest
observation at that sample size. In a separate-transaction 150-versus-10
case, the smaller workspace finished its 10 charges while the larger
transaction remained blocked. Both cross-workspace reads were denied. All
160 journals balanced after the larger workspace finished.

A second 150-versus-10 case used the actual due-schedule RPC and its
generation command. Both New York workspaces were selected in a single
160-schedule batch. During the controlled 12.25-second lock window, both
workspaces had zero visible new charges. The smaller workspace's charges
were visible within 176 ms after lock release. PostgreSQL recorded 150 and
10 exact balanced postings, safely replayed the original run and rejected
reuse with a different schedule set. This establishes the scope of the
285 shared batch under contention. Hosted throughput, costs and
performance budgets still need representative measurements.

| Evidence | Seal SHA-256 |
|---|---|
| Exact portfolio and independent workspace transactions | `840c5de3c6c1ad2acc69800a8edc47f3c7c74ff4340407fe8b3235edbf6096bb` |
| Actual mixed scheduler batch in disposable PostgreSQL | `3e1f484eef5ec85cded6463e0e672a53bc735233c1b409ba60f20efa061cb4e4` |

## Workspace-isolated scheduling on 286 migrations

At `eb09d26`, the hourly planner divided the same January 1 New York fixture
into two workspace batches of 150 and ten schedules. PostgreSQL observed the
larger batch waiting on the held transaction. The smaller workspace's ten
balanced postings were visible 71.79 ms after its dispatch and 688.13 ms before
the held row was released. The larger dispatch returned a lock deferral for
all 150 schedules after 782.22 ms. It had zero postings and no completed run
receipt at that point. After release its exact batch posted 150 balanced
charges. Both receipts replayed with the original charge IDs and both workspaces
kept their original rent totals. The fixture recorded zero provider activity.

The focused PostgreSQL fixture also verified that a competing legacy run could
advance one overdue period and a stale workspace snapshot would defer until a
fresh plan selected the next period. It observed concurrent same-key replay,
closure and resume, service-only grants and foreign-scope rejection. All journals
balanced and each original posting retained its audit and outbox event. The
71.79 ms observation comes from one synthetic run. Hosted throughput and timing
limits require representative measurements. [Native scheduler fixture](../../scripts/validate-workspace-recurring-charge-scheduler-postgres.mjs)

| Evidence | Seal SHA-256 |
|---|---|
| Same 150-plus-10 New York workload on the workspace planner | `bc438da99f9be196f27736639c6bf85b6db44c0574629e7eb1329d577df1a8b6` |
| Focused native scheduler and replay | `df7c27350e8a8c8831696c244620a977a7142c5a9f580d4b955b127851e4855a` |

## Workspace rent backlogs over simulated hourly runs

Two independent PostgreSQL 17.12 replays used the exact `eb09d26` scheduler
and the 286 expand and seven contract migration set. Each used the production
500-schedule cap for the New York zone and began with ten schedules in a
quieter workspace. During five simulated hourly runs, the larger workspace's
first schedule remained locked through the first two runs. The quieter
workspace posted all ten charges on the first run. Both larger backlogs then
drained after release, without duplicate periods or unbalanced journals.
The fixture replayed the original receipts and recorded zero provider calls
or worker errors. It also read maintenance history and owner statement drafts
through scoped staff roles during the lock and drain. Cross-workspace reads
were denied.

| Busy schedules | Warm planner p50 / p95 | Observed PostgreSQL peak PSS | Simulated time to post the busy schedules |
|---:|---:|---:|---:|
| 500 | 12.43 / 18.33 ms | 84.3 MiB | 120 minutes |
| 1,000 | 19.61 / 22.32 ms | 77.0 MiB | 120 to 180 minutes |

The planner measurement uses 14 samples per case. The hourly values follow
the simulated clock. PostgreSQL memory is the sampled proportional set size
of the isolated processes. The two window steps in the captured selector
estimated two rows or fewer for 510 and 1,010 actual rows. The captured
selector plans wrote zero temporary blocks. The sealed result contains the
nested plans, per-run request and response sizes, and scoped read timings.
Hosted consumption, throughput and timing limits still require representative
measurements. The combined seal is
`08eeaac8766247911640bec03202570606ef08c5479bcf2a6b92f8aa431ce7a9`.
