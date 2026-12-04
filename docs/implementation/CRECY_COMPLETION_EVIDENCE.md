# Crecy completion evidence

The Cloud branch tracks the December architecture plan. The review used `2255ceed`. The implementation checkpoints are `dbfc9ed`, `fbe36b6` and `9c5e3b8`.

## Defects and scope extensions

| Finding | Current evidence |
|---|---|
| D01, D11 | Historical receivables support authorized collection and correction after handback. A native finance race covers a conflicting late provider payment, preserved manual allocation and unapplied cash. |
| D02 | The existing tenancy and listing commands share occupied and future-availability checks. Fixture covers automatic pause after direct activation and nonoverlapping publication. |
| D03, D04 | Authorized scheduled release preserves signed artifacts and blocks obligations requiring financial review. The move-in record distinguishes planned, missed and actual physical handover from contractual start. |
| D05, D06 | Exact detail and scoped, paged registers report complete repairs and approval totals. Embedded fixtures include 150 open repairs and 105 pending approvals. |
| D07 | Scoped prospect pages, old-message paging and direct case detail links are implemented. Site and connected evidence are tracked under T16 and T30. |
| D08 | Professional listings use scoped property permissions, selected contact applications and the existing agreement and tenancy engine. Separate professional screening authority remains off. |
| D09, D15 | Cost posting, external payable settlement and owner statement evidence are tracked under T15 and T21. Management fee policy remains subject to approval. |
| D10 | Native signing covers two separately verified first-time co-lessees and owner takeover from a property staff preparer. Guarantors, delegated signing authority and signed changes remain open. |
| D12 | Work orders, relationship conversations and verified prospect cases support exact accountable follow-up and revoked-assignee fallback. |
| D13 | Terminal bank failure releases the reservation. Late success books unapplied cash when allocation conflicts. Live provider event semantics remain a sandbox gate. |
| D14 | The first autopay authorization and worker policy is proposed. Approved terms, consent and provider sandbox verification are required. |
| D16 | Expand and contract migration replay, grant checks, worker claim fencing and synthetic restore have local evidence. Hosted migration history and release approval remain gated. |

## Acceptance cases

| Case | Evidence and remaining gate |
|---|---|
| T01 | Connected first use started with a confirmed synthetic Auth actor. Separate 320px and 390px contexts resumed the workspace and rental drafts. The operator accepted current consent, recorded a private Canadian CAD basement, and reached its chosen first action. Database readback found one property and unit and zero listings, tenancies, charges and invitations. Real verification mail remains open. [Connected landlord journey](../../e2e-local/landlord-first-use.spec.ts) |
| T02 | Existing workspace selection and verified intent have local evidence. A saved organization or inventory draft belongs to the verified actor. Prove cross-device resume under connected Auth. |
| T03 | Canada annual Pro and Free intent remain separate from assigned trial entitlements. Live provider prices and paid conversion are a separate gate. |
| T04 | Organization, book, property and landlord drafts have local version and replay fixtures. A native two-session race confirms that a stale organization writer waits, loses and leaves the first revision intact. The strict connected suite verified organization, book and property draft save and reload. |
| T05 | Signup field errors, nonsecret field retention, and recovery have demo coverage. Actual mail delivery and all supported languages remain open. |
| T06 | The direct wizard submits the exact reviewed PDF version and selected workspace. Native tests exercised stale uploads in both lock orders, stale repeatable-read denial, exact replay and only the pinned version delivered to the verified resident. The current connected wizard passed with version-ID and document-ID fixture configurations. Both pinned the reviewed version in the lease, request receipt and audit record. Legacy versionless SQL receipts remain compatible. [Signed-version boundary](./EXISTING_LEASE_SIGNED_VERSION_BOUNDARY.md) |
| T07 | Native PostgreSQL exercised separately verified first-time co-lessee claims at two previously unseen addresses, exact slot recovery, wrong-person denial, every required signature, and exact signed PDF filing. Guarantor signing remains open. |
| T08 | Native PostgreSQL verified exact property staff preparation, denial of staff signing, explicit verified owner takeover, access loss for the former preparer and issuance by the owner. Authority to delegate the signature itself remains open. |
| T09 | Unit lock, no overlap, explicit future availability and exact listing pause are exercised locally. |
| T10 | Native PostgreSQL exercised exact owner and MFA release of a signed, unfunded no-show. It preserved signed evidence and stopped future generation. Receivables and both held and fully refunded deposits block release. A funded release still needs historical receipt authority and a comprehensive clearance contract. [Reservation release evidence](./RESERVATION_RELEASE_FINANCIAL_EVIDENCE.md) |
| T11 | Native PostgreSQL exercised property-local activation and opening dates, old-schedule catch-up and late ACH and external check against only the original term after renewal. A separately signed open-ended lease generated monthly charges. Changed rent, roommate liability and fixed-to-rolling renewals still need approved amendment terms. [Native fixture](../../scripts/validate-effective-term-finance-postgres.mjs) |
| T12 | Former resident collection has local coverage. Native PostgreSQL verifies $1,850 in late unapplied cash and a $50 partial refund. Embedded fixtures cover exact application/reversal, dispute recovery and mixed ACH return. Provider sandbox is open. |
| T13 | Embedded SQL exercises exact resident disagreement and revocation, repair creation, prior finalized report comparison, pinned evidence, and external deduction, refund and correction. Connected Auth verified inspection sharing, disagreement and comparison at `fbe36b6`. At `9c5e3b8`, the operator shared a $25 evidenced deduction and its correction with one verified resident. The co-resident could read their shared inspection and could not read those notices. Serialized resident views excluded internal references. [Connected verification report](./CONNECTED_E2E_VERIFICATION_REPORT.md) |
| T14 | Native PostgreSQL exercised three independently signed tenancies on one unit, three actual key handovers, two actual handbacks, and two same-day successor denials. Former residents retained their exact balances, receipts and signed evidence. Successors could not read them. [Native fixture](../../scripts/validate-tenancy-handback-postgres.mjs) |
| T15 | Native 150-unit Pro import covered five properties, three owners, $2,500.00 opening A/R, $150,113.25 generated rent, and five immutable statements. A synthetic provider receipt, matched payout, external vendor payment and external owner remittance reconciled within the book. Approved management fee remains open. |
| T16 | Exact scoped repairs, approvals and prospect paging pass local database tests, including 150 repairs and 105 owner approvals. Local 500/1,000 unit benchmarks use disposable capacity overrides. Hosted load remains open. |
| T17 | A full ordered migration replay exercised no-show, reschedule, waiting for parts, resumption, retained pending approvals and revoked staff denial. The connected estimate rejection and reapproval sequence remains open. |
| T18 | Native catalog checks, real Auth/RLS smoke tests and wrong-role database tests passed. The `fbe36b6` local TOTP run verified a start and end audit record for one scoped read-only support session. Hosted cutover and latest connected role proof remain open. |
| T19 | Terminal failure releases the correct reservation. Duplicate and late event handling have synthetic evidence. Provider sandbox remains necessary. |
| T20 | Native finance lock tests prove both manual/checkout orderings. Resident mandate activation and worker revocation races remain open. |
| T21 | Embedded and native fixtures cover check and bank-transfer settlement, exact payable discharge, reversal and replacement after an independently recorded owner remittance. The finalized expense and statement hash stayed unchanged. Management fees and owner net treatment need an approved journal contract. |
| T22 | Combined import exercises validation, replay, blocked source and commit. An owner-confirmed review pins the exact committed source and reconciled openings. Enforced staged activation and connected rollback remain open. |
| T23 | Native PostgreSQL exercised replacement staff acceptance, property assignment, prior staff revocation, exact reassignment and an original owner approval. Journals, decisions and the finalized owner statement stayed unchanged. Cross-workspace management transfer remains open. [Native fixture](../../scripts/validate-staff-handoff-postgres.mjs) |
| T24 | The confirmed assessment contact can bind one exact professional workspace at AAL2, with current validation and completed-import review receipts. Platform review sees milestone dates. Entitlements and staged activation remain open. |
| T25 | Native PostgreSQL exercised trial expiry, renewal failure grace, unpaid restriction, cancellation and paid recovery. Authorized historical balances, receipts, export and exact settlement stayed available. Staff and inventory creation respect the billing access floor. Capacity-checked trial-to-Free is supported. Paid downgrade policy, owner remittance continuity under lost entitlement and live billing approval remain open. [Native fixture](../../scripts/validate-billing-continuity-postgres.mjs) |
| T26 | Embedded replay and export route tests exercise a digested workspace ZIP, exact clean originals, owner/MFA, and permission and scan rechecks. Native tests prove a public listing and prospect admission fence. Full transactional closure remains open. [Closure boundary](../crecy-v4/WORKSPACE_CLOSURE_BOUNDARY.md) |
| T27 | Worker claims, recovery and health diagnostics are tested locally. Verify configured mail, scanner and payment event recovery against isolated systems. |
| T28 | Populated upgrade and synthetic DB plus object restore passed at `6d74d98` after 168 expand and seven contract migrations. Hosted history reconciliation, claim drain and representative restore remain separate. [Restore runbook and evidence](./RESTORE_RUNBOOK.md) |
| T29 | Native application lock races and two native checkout/manual payment orderings passed. Add tests for new transitions as they land. |
| T30 | All 25 connected browser cases passed against disposable native Supabase at `6d74d98` with 168 expand and seven contract migrations, including local TOTP and deposit notices. A separate connected test covered landlord first use across phone-sized sessions. The broad demo suite passed 341 cases, three focused mobile cases passed on the latest app build, and 964 unit tests passed. Hosted and provider cases remain open. [Connected verification report](./CONNECTED_E2E_VERIFICATION_REPORT.md) |

## Onboarding UX

| Plan | Cloud evidence |
|---|---|
| UX-01–03 | Explicit pricing intent and durable consent context use signup, check-email and verified continuation. The intent follows original and replacement links and carries no workspace or entitlement authority. |
| UX-04–05 | The connected landlord flow resumed saved inputs across phone-sized browser contexts, created a private rental and opened the selected first action. Embedded fixtures cover stale writes and the durable creation receipt. |
| UX-06, UX-08 | Professional setup offers the existing import center and authoritative workspace progress. The full professional first-use path remains a connected qualification case. |
| UX-07 | The enterprise form creates a bounded assessment. A verified contact claims an exact workspace and the owner can review the exact committed import and opening balances. Staged activation remains open. |
| UX-09–12 | Organization and inventory setup use explicit draft saves, current legal consent and book-based defaults. Recovery keeps nonsecret email input, supports keyboard focus and passed a 320px browser check. Real mail and supported-language coverage remain open. |

Reports should distinguish implemented product behavior, runtime operations, public launch surfaces, provider certification, and launch certification. A baseline fixture or local benchmark records the scenarios it actually exercised. Only the corresponding verified layer can be closed.

## Readiness layers

| Layer | Evidence and open work |
|---|---|
| Product implementation | The Cloud branch has executable tests for the slices above. Effective-term changes, guarantor authority, autopay, approved fee posting, end-to-end maintenance/approval handoff and governed activation and closure remain open. |
| Runtime operation | Disposable PostgreSQL and native Supabase exercised local grants, worker fencing, database upgrade and independently restored Storage bytes. Hosted callers, worker drain, alerts and representative restore remain open. |
| Public launch surface | Local browser suites cover marketing, pricing, acquisition, residential and operator entry points. Supported locale coverage and real signup mail remain open. |
| Provider configuration and certification | Local synthetic Stripe events, mail work and scanner records cover domain and recovery rules. Actual approved Stripe, mail and scanner sandbox runs remain open. |
| Integrated launch certification | The strict Cloud browser and native role tests give local release evidence. The full acceptance suite, hosted migration reconciliation, production authority and rollout evidence remain open. |
