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
