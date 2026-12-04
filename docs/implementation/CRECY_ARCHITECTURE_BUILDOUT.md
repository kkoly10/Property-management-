# Crecy architecture buildout

This branch starts at `2255ceed20aac4144c3421201d1a846dc7266419` and implements the first dependency-safe slices from the December plan. It uses the existing organization-scoped Next.js application, PostgreSQL commands, double-entry ledger, and direct operator payment model.

| Area | Implemented locally | Remaining buildout or certification |
|---|---|---|
| W0 and W8 | Full migration manifest, disposable PostgreSQL 17 race qualification, catalog checks and populated upgrade and restore tooling. | Hosted upgrade/restore, runtime caller and claim-drain evidence, production cutover authority, complete connected role journeys and provider sandbox recovery. |
| W1 | Scoped totals, seek pages and exact records for maintenance and approvals, exact prospect case links, legacy link resolution and bounded conversation history. | Additional ancillary registers and representative multi-tenant load. |
| W2 | Exact historical balance and collection after handback, live reservation fencing, terminal bank failure releases, and audited payout and allocation conflict queues. | Unapplied cash posting and its allocation, refund and dispute lifecycle. Actual provider certification. |
| W3 | Verified pricing intent, separate signup recovery, expected workspace binding, canonical readiness, a saved professional book draft and durable replay receipt. | Saved unsubmitted inputs elsewhere, locale completion and actual mail verification. |
| W4 | Dated listing availability, distinct contract and handover presentation, and owner/MFA release of a never-started reservation without open financial obligations. Professional owners can publish listings and authorized property staff can handle verified questions and tours. | Professional application admission, named first-time signer expansion, delegated execution, amendment and renewal policy, and cancellation with financial obligations. |
| W5 | Work order, relationship and prospect follow-ups with ownership, date, reason and revocation fallback. Versioned condition drafts and immutable finalized checklists. | Signed or attached inspection evidence, resident acknowledgment and disagreement, deposit links, and wider vendor recovery and escalation. |
| W6 and W2b | Executable native PostgreSQL portfolio fixture and a decision contract for professional accounting and resident autopay. | Fee book and owner-statement treatment, vendor payable discharge, corrections after remittance, explicit mandate/dispatch, and provider certification. |
| W7 | Public assessment with durable receipt, bounded inputs, scoped assignment, administrator acceptance, and auditable validation handoff. Closure reviews now count open intake, imports, listings and prospect work. | Tenant-bound implementation case with staged activation, entitlement approval, live billing and governed export/closure. |

## Decision and release boundaries

The current owner statement subtracts property-dimension management fees from owner net. Separately paid fees need approved accounting treatment to avoid a second deduction. The accounting contract also describes the outstanding decisions for provider-confirmed unapplied payments and autopay revocation. [Professional accounting and autopay decisions](./PROFESSIONAL_ACCOUNTING_AND_AUTOPAY_DECISIONS.md)

Inspection records preserve operator observations. Disposition of deposits remains an explicit operator action under the existing authority. Enterprise handoff guides an authorized operator through import validation before a separate activation decision. The case grants no customer access.

Production contract retirement requires hosted schema verification, caller compatibility and job drain. A restore drill covers both database and Storage bytes. Product implementation, runtime operation, public launch surface, provider certification and launch certification remain separate evidence gates. [Restore runbook](./RESTORE_RUNBOOK.md)

## Run the qualification locally

- Use `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm test:db` for application and embedded SQL checks.
- Use `pnpm test:db:postgres:b4` for the application race scenarios against the entire migration manifest in disposable PostgreSQL 17. Set `CRECY_TEST_POSTGRES_BIN` for a non-PATH installation.
- Use `pnpm test:db:postgres:finance` to exercise both real lock orders between checkout reservation and manual settlement after handback.
- Use `pnpm test:db:postgres:portfolio` to validate and import 150 units on the approved Pro limit, verify role isolation, post recurring charges, and finalize five owner statements. The fixture seeds clean source metadata. It uses synthetic data and exercises no provider settlement. The optional `--benchmark 500|1000` modes override capacity inside the disposable database only and report scoped queue latency, without supporting a commercial capacity claim.
- Use `pnpm test:e2e` for the demo UI and the connected configuration with an isolated Auth, Storage and role fixture environment.
