# Crecy architecture buildout

This branch starts at `2255ceed20aac4144c3421201d1a846dc7266419` and implements the December plan using the existing organization-scoped Next.js application, PostgreSQL commands, double-entry ledger and direct operator payment model. [Acceptance evidence](./CRECY_COMPLETION_EVIDENCE.md)

| Area | Implemented locally | Remaining buildout or certification |
|---|---|---|
| W0 and W8 | Full migration manifest, native PostgreSQL races, catalog checks, populated upgrade and restore tooling, and a passing strict connected baseline. | Hosted upgrade and restore, caller and claim-drain evidence, production authority, connected acceptance on the latest migrations, and provider recovery. |
| W1 | Scoped totals, stable pages and exact records for maintenance, approvals, prospect cases, conversation history and signed agreement choices. | Additional ancillary registers and representative hosted load. |
| W2 | Post-handback collection, reservation release on terminal bank failure, and provider-confirmed unapplied cash. Explicit application, reversal, refund, dispute and return preserve the original journal and the resident's correct balance. | Stripe sandbox event delivery and settlement certification. |
| W3 | Verified pricing intent, separate signup recovery, selected workspace binding, saved organization, book, property and landlord drafts, and durable receipts. | Remaining locale work, actual mail verification and the connected draft journeys. |
| W4 | Dated availability, physical handover records, scoped scheduled release, and professional contact application conversion through the shared signing engine. Authorized staff can prepare the draft for verified owner takeover. Joint first-time co-lessees have separate verified claims and per-recipient invitation recovery. | Guarantors, authority to delegate signing, signed changes and renewed terms, cancellation with financial obligations, and journey verification. |
| W5 | Exact case follow-up, vendor appointment recovery, immutable finalized condition checklists, resident review, pinned evidence, prior comparison and repairs through the existing maintenance register. | Connected inspection and deposit journeys, wider responsibility handoffs and verified delivery. |
| W6 and W2b | Native 150-unit import and accounting cycle, including synthetic receipt and payout, external vendor payable settlement and reversal, immutable owner statement and external remittance. Accounting and mandate approvals are documented. | Approved fee and disbursable cash policy, real bank reconciliation, mandate and dispatch, and provider certification. |
| W7 | Public assessment, verified contact and owner-bound workspace claim, validation and completed-import review receipts, checksummed portfolio export, public intake closure fence and scoped billing recovery. Closure review counts outstanding operational and financial obligations. | Staged activation, full transactional closure, paid downgrade policy, and live billing approval. |

## Decision and release boundaries

The current owner statement subtracts property-dimension management fees from owner net. Separately paid fees need approved accounting treatment to avoid a second deduction. The accounting contract records the remaining fee and autopay decisions. [Professional accounting and autopay decisions](./PROFESSIONAL_ACCOUNTING_AND_AUTOPAY_DECISIONS.md)

Inspection records preserve operator observations. Disposition of deposits remains an explicit operator action under the existing authority. Enterprise handoff guides an authorized operator through import validation before a separate activation decision. The case grants no customer access.

Production contract retirement requires hosted schema verification, caller compatibility and job drain. A restore drill covers both database and Storage bytes. Product implementation, runtime operation, public launch surface, provider certification and launch certification remain separate evidence gates. [Restore runbook](./RESTORE_RUNBOOK.md)

## Run the qualification locally

- Use `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm test:db` for application and embedded SQL checks.
- Use `pnpm test:db:postgres:b4` for the application race scenarios against the entire migration manifest in disposable PostgreSQL 17. Set `CRECY_TEST_POSTGRES_BIN` for a non-PATH installation.
- Use `pnpm test:db:postgres:finance` to exercise both real lock orders between checkout reservation and manual settlement after handback, plus late unapplied cash and partial refund.
- Use `pnpm test:db:postgres:portfolio` to import 150 units on the Pro limit, verify role isolation, post recurring charges, reconcile a synthetic provider payment and payout, record external vendor and owner payments, and finalize five owner statements. The optional `--benchmark 500|1000` modes override capacity inside the disposable database and report scoped queue latency. Commercial capacity requires hosted evidence.
- Use `node scripts/validate-tenancy-handback-postgres.mjs`, `node scripts/validate-workspace-closure-fence-postgres.mjs` and `node scripts/validate-billing-continuity-postgres.mjs` for native lifecycle, closure admission races and platform billing continuity. These also use `CRECY_TEST_POSTGRES_BIN` when required.
- Use `node scripts/validate-reservation-financial-release-postgres.mjs` to verify no-show release, retained signed evidence and the financial-history gate.
- Use `node scripts/validate-effective-term-finance-postgres.mjs` and `node scripts/validate-staff-handoff-postgres.mjs` to verify effective-term settlement and same-workspace staff handoff with preserved approvals and accounting.
- Use `pnpm test:e2e` for the demo UI and the connected configuration with an isolated Auth, Storage and role fixture environment.
