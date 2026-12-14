# Crecy architecture buildout

This branch starts at `2255ceed20aac4144c3421201d1a846dc7266419` and implements the December plan using the existing organization-scoped Next.js application, PostgreSQL commands, double-entry ledger and direct operator payment model. [Acceptance evidence](./CRECY_COMPLETION_EVIDENCE.md)

| Area | Implemented locally | Remaining buildout or certification |
|---|---|---|
| W0 and W8 | Full migration manifest, native PostgreSQL races, catalog checks, claim-drain and grant-retirement rehearsal, populated upgrade and restore tooling, and strict connected evidence. | Hosted upgrade and restore, hosted caller and claim drain, production authority, and provider recovery. |
| W1 | Scoped totals, stable pages and exact records for maintenance, approvals, vendors, prospect cases, conversation history, verified tours, and operator open and historical rental agreements. | Additional ancillary registers and representative hosted load. |
| W2 | Post-handback collection, reservation release on terminal bank failure, and provider-confirmed unapplied cash. Explicit application, reversal, refund, dispute and return preserve the original journal and the resident's correct balance. | Stripe sandbox event delivery and settlement certification. |
| W3 | Verified pricing intent, separate signup recovery, selected workspace binding and durable drafts. Connected landlord and professional first use resume across browser contexts, with a private rental and first portfolio import respectively. Portfolio setup links to the public implementation assessment. The dashboard offers a retry for unavailable setup progress. English and Mexican Spanish cover signup, account recovery, initial workspace setup, the first professional entity and book, and the exact rental record. | Later inventory and rental setup screens, regional legal localization and actual verification mail. |
| W4 | Dated availability, physical handover, scoped scheduled release, professional application conversion, verified owner takeover, separate first-time co-lessee claims and invite recovery, and externally executed rent-only renewals. | Guarantors, authority to delegate signing, broader amendments and cancellation with financial obligations. |
| W5 | Exact case follow-up, vendor appointment recovery, estimate and actual-cost reapproval, immutable inspections, reusable property checklists, professional appointments in the property time zone, recipient-specific deposit notices, and linked repairs. | Wider responsibility handoffs and verified delivery. |
| W6 and W2b | Native and connected 150-unit accounting cycle, external vendor settlement and reversal, immutable owner statements and remittance, scoped reporting exports, and exact versioned management agreement evidence. Shared allocation preflight serializes online and manual collection. | Approved fee and disbursable cash policy, real bank reconciliation, mandate and dispatch, and provider certification. |
| W7 | Verified enterprise contact and exact import approval, staged property holds, checksummed export and owner archive review, reversible intake pause, scoped blocker queues, historical payment exports and billing recovery. | Broader enterprise commissioning, final transactional closure and retention, paid downgrade policy, and live billing approval. |

## Decision and release boundaries

The current owner statement subtracts property-dimension management fees from owner net. Separately paid fees need approved accounting treatment to avoid a second deduction. The accounting contract records the remaining fee and autopay decisions. [Professional accounting and autopay decisions](./PROFESSIONAL_ACCOUNTING_AND_AUTOPAY_DECISIONS.md)

Inspection records preserve operator observations. Disposition of deposits remains an explicit operator action under the existing authority. Enterprise handoff guides an authorized operator through import validation before a separate activation decision. The case grants no customer access.

The final close requirements cover the definitive lifecycle boundary, known settlement and late provider facts, and archive and privacy authority. [Workspace final close requirements](./WORKSPACE_FINAL_CLOSE_CASES.md)

Production contract retirement requires hosted schema verification, caller compatibility and job drain. A restore drill covers both database and Storage bytes. Product implementation, runtime operation, public launch surface, provider certification and launch certification remain separate evidence gates. [Restore runbook](./RESTORE_RUNBOOK.md)

## Run the qualification locally

- Use `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm test:db` for application and embedded SQL checks.
- Use `pnpm test:db:postgres:b4` for the application race scenarios against the entire migration manifest in disposable PostgreSQL 17. Set `CRECY_TEST_POSTGRES_BIN` for a non-PATH installation.
- Use `pnpm test:db:postgres:finance` to exercise both real lock orders between checkout reservation and manual settlement after handback, plus late unapplied cash and partial refund.
- Use `pnpm test:db:postgres:portfolio` to import 150 units on the Pro limit, verify role isolation, post recurring charges, reconcile a synthetic provider payment and payout, record external vendor and owner payments, and finalize five owner statements. The optional `--benchmark 500|1000` modes override capacity inside the disposable database and measure scoped repair and statement reads during a second rent cycle. Commercial capacity requires hosted evidence.
- Use `node scripts/validate-tenancy-handback-postgres.mjs`, `node scripts/validate-workspace-closure-fence-postgres.mjs` and `node scripts/validate-billing-continuity-postgres.mjs` for native lifecycle, closure admission races and platform billing continuity. These also use `CRECY_TEST_POSTGRES_BIN` when required.
- Use `node scripts/validate-reservation-financial-release-postgres.mjs` to verify no-show release, retained signed evidence and the financial-history gate.
- Use `node scripts/validate-effective-term-finance-postgres.mjs` and `node scripts/validate-staff-handoff-postgres.mjs` to verify effective-term settlement and same-workspace staff handoff with preserved approvals and accounting.
- Use `node scripts/validate-assisted-possession-postgres.mjs`, `node scripts/validate-workspace-financial-closure-postgres.mjs`, `node scripts/validate-work-order-recovery-postgres.mjs` and `node scripts/validate-worker-cutover-postgres.mjs` for scheduled tranche, finance closure, revised estimate, and worker retirement races.
- Use `pnpm test:e2e` for the demo UI and the connected configuration with an isolated Auth, Storage and role fixture environment.

## Synthetic portfolio contention

PostgreSQL 17.12 replayed 178 expand and seven contract migrations from `6736f8a` with the benchmark harness applied. The 150-unit first cycle passed at published Pro capacity. The 500- and 1,000-unit runs used a temporary entitlement override and had one open and one historical repair per imported unit. Each large run held the first due schedule in a separate transaction, confirmed the rent worker was waiting on that lock, and verified completed reads from two staff sessions while the worker waited. After release, the worker generated the full second cycle and all journals balanced.

| Units | Observed worker wait, lower bound | Scoped repair page p50 / p95 | Owner statement draft p50 / p95 |
|---:|---:|---:|---:|
| 500 | 1,652 ms | 92 / 198 ms | 25 / 60 ms |
| 1,000 | 1,980 ms | 169 / 239 ms | 59 / 96 ms |

Each percentile uses 24 PostgreSQL RPC samples for the named read, half during the controlled lock wait and half after release. `EXPLAIN (ANALYZE, BUFFERS)` recorded top-level function execution and buffer use for each read. Both runs observed zero temporary blocks written by those plans. API latency, process memory, representative workload limits and provider cost remain to be measured for hosted qualification. [Native portfolio fixture](../../scripts/validate-professional-portfolio-postgres.mjs)

The exact `4aed410` replay passed again on PostgreSQL 17.12 with 197 expand and seven contract migrations. Both large fixtures ran in parallel under shared Cloud load and used their own disposable entitlement override. Each completed a second rent cycle with zero unbalanced journals. Both RPC plans wrote zero temporary blocks.

| Units | Observed worker wait, lower bound | Scoped repair page p50 / p95 | Owner statement draft p50 / p95 |
|---:|---:|---:|---:|
| 500 | 2,775 ms | 215 / 315 ms | 50 / 129 ms |
| 1,000 | 4,760 ms | 283 / 606 ms | 95 / 209 ms |
