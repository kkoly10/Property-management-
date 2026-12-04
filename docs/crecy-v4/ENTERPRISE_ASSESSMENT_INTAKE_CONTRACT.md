# Enterprise assessment intake

4 December 2026 · Local Cloud implementation of the W7 assessment and review slice

The assessment is an acquisition record. It has no organization, membership, paid plan, capacity entitlement, worker activity, imported data, or tenant access. The public entry points are the 500+ offer on pricing and pilot and the direct `/enterprise` page. A company considering a smaller portfolio can also request review. Unit range is commercial context only.

## Commands and traceability

| Surface | Command and persistence | Authority and events |
|---|---|---|
| `/enterprise` and `POST /api/v1/enterprise-assessments` | `submit_enterprise_assessment` writes `private.enterprise_assessments` with a stable UUID receipt. Its operation key serializes identical retries. Changed payloads with the same key conflict. | Marketing-origin endpoint. Service-role RPC only. Checks for an active platform administrator to own the queue, then takes purpose-scoped contact and network rate budgets through the existing signup throttle. The keyed `enterprise-assessment:` namespace keeps those budgets separate from signup. The endpoint limits the actual JSON body stream to 4 KiB. One `enterprise_assessment.received` audit/outbox pair per accepted request. |
| `/platform/assessments` | `list_enterprise_assessments` pages open and historical cases separately by database timestamp and UUID. The list excludes contact names and email addresses. | Active platform actor and AAL2. Administrators see the queue. Support staff see cases assigned to their own active actor. |
| `/platform/assessments/[assessmentId]` | `get_enterprise_assessment` reads the exact case and current review fields. A separate event records the actor who viewed the details. | Same exact assignment or administrator scope and AAL2. The administrator can choose active platform reviewers. |
| Assessment review actions | `update_enterprise_assessment` records assignment, confirmed contact, acceptance for validation, recorded validation handoff, and closure. Acceptance and handoff dates remain on the case after closure. Expected revision and durable command receipt guard stale and duplicate submissions. | AAL2 and active platform actor on every write. Assignment and acceptance require platform administration. Acceptance requires recorded contact and an active assigned reviewer. The reviewer or platform administrator can record validation handoff after acceptance. Other actions require an accessible open case. Each change writes audit and outbox state with no submitted contact values. |

The database allows no direct client access to the intake table. The form collects one business contact, company, operating regions, portfolio range, type of current system and selected review topics. It does not collect renters' data, tax or bank details, or uploads. The receipt is an opaque correspondence reference with no public lookup or authorization capability.

An open request expires from active review after 90 days. Authorized staff can read expired and closed cases in History. The statutory or business retention and disposal policy still requires approval before rollout. The public form acknowledges persisted receipt only. Staff record when contact and the validation handoff actually happened. For accepted cases, the review page links to the regular import center under the current operator workspace context. The authorized operator uses the existing mapping and validation controls and leaves the job uncommitted until approved cutover. The link carries no case identifier or authorization and the review command does not create an import job.

## Release evidence

Use `validateEnterpriseAssessment` from `scripts/validate-enterprise-assessment.mjs` after applying the intake migration. It exercises receipt replay, changed-payload conflict, rate limits, anonymous and unrelated staff denial, AAL2, assignment, stale revisions, platform-only acceptance, handoff sequencing, close, reviewer suspension and expiry using a rollback-only fixture.

Before public operation, verify the marketing-origin route against an isolated hosted database, configure the existing strong public-inquiry rate secret and trustworthy forwarding headers, name a staffed implementation owner, and approve retention, follow-up and reporting procedures. Scoped contact review and validation handoff are the operator workflows in this slice. The handoff records that a reviewer gave instructions. It does not certify imported data or a commercial agreement. Commercial approval, workspace provisioning, staged imports, paid capacity, and activation signoff require their own commands and proof.

## Workspace validation receipt

After the platform records handoff, the verified business contact can link the assessment to an existing selected professional workspace that they own. Entering the opaque case reference alone conveys no access. `claim_assisted_workspace` requires an active unscoped owner at AAL2 and matches the confirmed account email to the original intake contact. The claim binds one assessment to one organization. The workspace owner sees the case in `/settings/assisted-implementation`.

The import detail page links a workspace owner to review an exact ready job. `record_assisted_import_validation` locks the current case and claims row, verifies the selected workspace and ready job's exact validation hash, and appends a versioned receipt tied to the operation UUID. If the import is revalidated or its status changes, the previous receipt remains and its current marker changes. Workspace owners see the import ID and digest. Assigned implementation staff and platform administrators at AAL2 see only linked and validation milestones, without workspace identity, job identifiers or source data.

Claim and validation commands write audit and outbox records. They do not create workspaces, grant roles, commit imports or activate records. Operator instructions leave the import ready for authorized cutover. A separate guarded commit boundary is required before treating an assisted import as enforced validation-only or approving an automated activation.

The `validateAssistedImplementation` fixture exercises wrong contact, low MFA, workspace switch, replay, stale revisions and hashes, cross-workspace job denial, restricted reviewer projection, history after closure, and zero import commits.

## Completed import review

An owner at AAL2 can review a completed combined import in the same claimed workspace. `get_assisted_cutover_review` uses the latest recorded validation receipt and exact committed hash, original clean source version, commit audit and report, and the canonical tenancy already linked to each import row. The proof ties current unit, lease and possession records to the original combined import. It checks the original opening balance transactions for balanced postings and matches their receivable entries to the normalized source amounts. The summary shows scheduled tenancies, clean filed agreements and later opening balance reversals for the owner to review.

`record_assisted_cutover_review` requires explicit confirmation and rederives the proof before retaining the owner, reviewed hash, source references and counts in an append-only receipt. The same operation replays that receipt. The current marker changes when the linked tenancy, lease, source or opening evidence changes. Review staff see the recorded review date. Tenant identity, import data, and opening balances use the workspace's existing access rules. The combined import and scheduled possession hold are separate commands.

The `validateAssistedCutover` fixture uses the existing combined import commands to validate and commit two synthetic tenancies with one opening balance. It then verifies scope and MFA, the exact proof digest, confirmation, replay, current tenancy drift, and loss of the proof when the original source fails the clean-version check.

## Scheduled possession stages

The selected workspace's owner at AAL2 can hold the imported tenancies at one property from the exact reviewed combined import. All members of that property's import cohort must still be scheduled, and one stage covers at most 100 tenancies. The owner confirms the property and supplies the current review and stage revision. The command serializes with the worker and lease actions through unit locks, locks the exact tenancy and source records, then rechecks the proof. A property where a scheduled start already occurred is ineligible for enrollment. `get_assisted_possession_stages` reads the owner-scoped property counts, stage revision, and last action time.

Release requires the current reviewed proof and a clean, pinned signed PDF for every tenancy in the cohort. The ordinary worker evaluates property-local dates, handover, prior possession and agreement availability before starting each released tenancy. The owner can hold the same cohort again while every tenancy is still scheduled. The database rejects a physical-possession transition while held, and the worker takes the shared workspace admission lock before a unit. Each confirmed action writes one audit receipt, with exact operation replay. The validated batch stays linked while any scheduled tenancy in the current batch is held. If the assessment or workspace becomes unavailable, a held tenancy remains scheduled and the existing reservation-resolution workflow applies.

Combined import creates portfolio records, schedules, and any opening journals before this owner action. Opening balances and emitted import events are part of the committed import's history. Existing due or active imports use their ordinary operational paths. Pre-commit staging, portfolio-wide cutover, finance reversals and rollout approval are separate work. The native PostgreSQL fixture is `scripts/validate-assisted-possession-postgres.mjs`.
