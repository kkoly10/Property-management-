# Workspace closure boundary

4 December 2026 · Leasing, portfolio and financial prerequisites

`/settings/organization-closure` records an owner review, a readiness receipt and a reversible pause of tracked intake. The intake fences share one private admission lock row per workspace. Existing workspaces receive the row during migration and new workspaces receive it on creation.

## Admission and historical access

A new public listing, newly enabled discovery, or public link rotation of a published listing acquires the workspace admission row in shared mode for the rest of its transaction. Prospect inserts and first verification of inquiries, tours, and applications use the same lock. Setting a workspace to closing or closed synchronizes and exclusively locks this row within the organization status transaction. Later admission sees the fenced state or fails serialization if it used an older repeatable-read snapshot. Published listings disappear through the shared public search and detail predicate, including the original media endpoint's listing check. The work remains available to currently authorized operators, and pause, archival, withdrawal, and other historical actions outside admission retain their existing authority.

The admission row is independent of the parent organization's row lock. Listing publication locks the unit before its own write. The separate marker lets a write reach its closure decision without requiring another parent organization lock.

## Inventory, agreements and imports

Property, building and unit creation, inventory reactivation, new recorded leases and tenancies, and issuance of a signing envelope check the same admission marker. Existing agreement void and filing operations retain their established scope. Imported job creation and the start of a commit also acquire the marker. A denied commit leaves its validation and ready status available for review. Existing validation, completed receipt replay and historical reads keep their established authority.

The five import commit commands first lock their job, then the parent workspace with `FOR NO KEY UPDATE`, then the shared admission marker. The parent lock serializes imports and permits `KEY SHARE` for foreign-key checks by already admitted inventory writes. Unit creation takes the marker before its subscription lock, matching the inventory triggers. An assisted possession action requests the property units without waiting so it can yield to an ongoing tenancy or agreement write.

The unfinished-import count links an authorized owner to the import center. The owner can cancel an uncommitted ordinary import at AAL2 during normal operation or closure. The cancellation pins the job status, source IDs, mapping and validation revision, locks the same job row as commit, and records a receipt while retaining the source and review history. Once canceled, the job leaves the unfinished count. A staged import uses its assisted cancellation action. Recording a staged hold or approval advances the import job row so an older database snapshot cannot skip the staged review.

Starting a lease draft or application preparation, scheduling a signed renewal, and accepting or proposing new tour times also acquire the admission marker. Existing draft review and revision, application close, renewal cancel, tour cancel, and exact operation replay use their established permissions. A renewal denied at admission rolls back its proposed possession extension. The review counts scheduled renewals separately from current possession and continues to show earlier receipts at their original measurement coverage.

A new individual document signature request acquires the same marker. Ordinary delivery of existing evidence, prior signature requests, their receipts and exact retries retain their established authority.

## Recurring charges and payment history

The due-schedule selector excludes workspaces that stopped admitting work. `generate_recurring_charges` also checks the shared marker before each schedule update or journal write. A batch already selected before closure defers that workspace's schedules and can still post unrelated work. A wholly deferred batch leaves no posting receipt, so the same due periods can run if the workspace reopens that day. A batch that processed eligible schedules keeps its original replay result. The worker summary counts first-run closure deferrals.

Current finance staff with the selected workspace, exact property access and MFA can export the same bounded sanitized payment CSV during `closing` and `closed`. A suspended workspace still denies the download. The closure date does not filter receipts out of their original reporting period. This path reads existing records.

The promoted assisted cohort also acquires the workspace marker before the tenancy unit locks. Closing stops new promotion and recurring accrual. Settlement and append-only corrections have their own authority.

## Reversible intake pause

An unscoped workspace owner with MFA can pause tracked intake from the current reviewed closure case. The command takes the workspace row and the shared admission boundary in that order. Once admitted transactions finish, it rereads active and scheduled tenancies, scheduled renewals, active rent schedules and pending signing work. These items must clear before a pause. The owner also confirms review of external occupancy, rent and signing responsibilities. `READ COMMITTED` gives the command a fresh snapshot after the lock wait.

Pause stores the prior workspace status, changes the status to `closing`, and records an exact operation receipt in the audit trail and outbox. Existing published listings are hidden. The operator can still review retained records, export the portfolio and resolve existing obligations under their usual authority. A later owner action can resume intake from the exact pause version and restores the recorded `trial` or `active` status. Published listings can become visible again. Subscription and payment actions continue under their own rules. The original closure review remains available and can be canceled while intake stays paused. [Intake migration](../../supabase/migrations/20261204022100_record_workspace_intake_pause.sql)

The `closed` transition, final archive and retention approval remain separate. Before exposing that transition, verify the remaining mutation perimeter and the requirements below.

## Unassigned maintenance requests

The open-maintenance count links the owner review to the maintenance queue. Staff with `maintenance.manage` for the exact property can close a new or triaged request without a work order after confirming that it was resolved outside Crecy, transferred, a duplicate, or withdrawn. The command binds the current request version and records the outcome, staff note, and one audit receipt. A concurrent work-order creation competes for the same request row. A request with work-order history uses the existing work-order disposition and settlement workflow.

The resident keeps access to the original report, evidence, and a closed status. The outcome and internal note stay on the operator surface. The command removes the closed request from the live blocker count. Existing review receipts keep their recorded counts. Resident safety and maintenance reporting and existing work-order resolution remain available during closing.

Routine assignment on a terminal request acquires the final-state admission marker under its existing request lock. It remains available during `closing`. During `closed` the exact detail view omits that assignment form, and the write is denied even from a previously opened tab. Existing report history, exact retries and authorized nonterminal work remain available. Native testing used a real handback before a synthetic final state and exercised both assignment-versus-close orders and an older snapshot. [Native final-state fixture](../../scripts/validate-closed-maintenance-assignment-postgres.mjs)

`node scripts/validate-unassigned-maintenance-closure-postgres.mjs` verifies the readiness change, exact replay, resident history and redaction, out-of-scope denials, both PostgreSQL lock orders with normal assignment, and repeatable-read protection against an earlier direct work-order insert. The fixture uses a disposable closing workspace.

The connected maintenance fixture requires a disposable loopback Supabase stack with TOTP and the full migration manifest. Build with the stack's local keys, set `CRECY_E2E_SUPABASE_ORIGIN` and `CRECY_MAINTENANCE_E2E_DB_URL`, then run `pnpm exec playwright test --config playwright.maintenance-closure-local.config.ts`. The test app listens on `127.0.0.1:3248`. [Browser fixture](../../e2e-local/maintenance-closure.spec.ts)

The connected test passed on application revision `f467bdefacafae1c1f57e7c58ae862b93558f5fc` with PostgreSQL 17.12, 193 expand and seven contract migrations, manifest SHA-256 `34455cc9e5b8e08cd311dfaaf8696933c081b495fdc435bf347b98d29f7c5126`. The resident submitted the original report in Living. The owner verified an authenticator and followed the readiness link to the exact request. Staff scoped to another property received a 404. On a 390 px viewport, the authorized operator confirmed closure and reloaded the durable outcome. The resident kept the report with status Closed in history and could not see the internal outcome or note. The live blocker fell from one to zero and the saved review still showed one. Database readback found one audit event, one outbox event, zero work orders and the original workspace status.

## Remaining closure prerequisites

| Surface | Current implementation and needed boundary |
|---|---|
| Core organization access | `private.enter_organization_context` checks live membership. It does not classify a request as historical read, new business, settlement, or privacy fulfillment. Keep its existing identity and read semantics. Give future mutators the lifecycle boundary appropriate to their effects. |
| Portfolio, leases and import | The marker covers core inventory, lease preparation, renewal scheduling, lease and agreement creation, import intake and commit, new tour times, and due tenancy promotion. Document upload and delivery still need classification by lifecycle obligation. |
| Recurring charges | Selection and posting use the admission marker. In-flight financial settlement retains its separate command authority and must be evaluated before a final close. |
| Payments and provider events | Posted receipts, append-only corrections, pending provider results, settlement, returns, refunds, and disputes may need to remain writable after intake stops. Categorize and verify the supported paths. |
| Existing work and delivery | Maintenance disposition, owner approvals, already-authorized notifications, active queues, document scan and retained access need distinct rules for closure and recovery. A prior worker claim can outlive the transaction that selected it. |
| Historical access and privacy | Portfolio export remains owner-scoped with MFA. The payment CSV preserves exact historical finance scope. Rights requests, legal holds, and exact file delivery need explicit preserved-authority checks. |
| Final close | Use owner and MFA, exact version and expected workspace, replay-safe receipt, and transactional blockers. Lock the organization `FOR NO KEY UPDATE` followed by exclusive admission and reread the definitive blockers. Cross-domain lanes must share the boundary for new work before it can establish quiescence. Avoid changing domain rows while holding exclusive admission. Distinguish recorded review, reversible intake stop, final close, and later retention/deletion. |

`node scripts/validate-workspace-closure-fence-postgres.mjs` uses the full migration manifest in a disposable PostgreSQL 17 cluster. It verifies status change versus admitted first request in both orders, stale repeatable-read denial, independence from the parent organization row lock, retained listing visibility for the operator, blocked public read and late verification, and permitted pause.

The `f467bde` migration set passed the expanded pause-and-resume fixture on PostgreSQL 17.12 with 193 expand and seven contract migrations. A pending signature committed while the pause waited on admission. The pause reread that commitment and refused the change. After revocation, a confirmed owner pause hid the public listing and refused new signature admission, while ordinary document delivery and the retained operator listing still worked. The owner canceled the closure review separately and resumed the exact pause to the original `trial` status. Each command produced one audit event and one outbox record. Exact retries returned the corresponding saved receipt. [Native fixture](../../scripts/validate-workspace-closure-fence-postgres.mjs)

The exact `f467bde` connected browser used a disposable Auth session and local TOTP. The two intake commands refused the verified owner at AAL1. With MFA, the owner recorded readiness, confirmed pause, canceled the review independently, and confirmed resume. A separate anonymous browser saw the public listing go from HTTP 200 to 404 and back to 200. The exact original listing and photo checksum stayed unchanged. The two actions produced one audit and outbox record each. [Connected fixture](../../e2e-local/workspace-intake-pause.spec.ts)

`node scripts/validate-workspace-financial-closure-postgres.mjs` verifies both lock orders with independent PostgreSQL sessions, closure deferral, unrelated workspace posting, same-day resume, replay after closing, retained historical payment scope and MFA, and balanced journals. The test uses synthetic status updates because the workspace transition is still gated.

## Worker obligations in the owner review

The readiness query now counts queued or claimed notifications and document scans, notifications and scans requiring review, and unresolved payment-provider inbox events for the exact workspace. Sent or canceled notifications, completed scans, processed or ignored provider events, and provider events without an identified workspace do not affect these counts. Existing MFA and organization-management authority still apply. Older review receipts retain their original counts and can be refreshed explicitly.

Restricted rental application evidence has separate readiness counts. Quarantined and scanning files count while the packet remains editable. A current scanner lease also counts after packet closure until the lease expires. A rejected file counts while the applicant can replace or remove it. The projection contains totals for the selected workspace and no file metadata. The worker admission and retention rules stay separate. [Native restricted-scan fixture](../../scripts/validate-workspace-evidence-scan-readiness-postgres.mjs)

These point-in-time counts help direct a review. A final transition also needs admission and settlement locks, current blockers, and evidence of hosted worker drain. [Local worker retirement and recovery](../implementation/RUNTIME_WORKER_RECOVERY.md)

`node scripts/validate-workspace-intake-closure-postgres.mjs` exercises no-key workspace locking against admitted foreign-key checks, rejection after closure, the five import commands, agreement void, historical lease and import replay, and resumed import. It also exercises lease preparation, tour scheduling and renter reschedule rollback, scheduled renewal counts, renewal cancellation, and both import cancellation and commit orders. The fixture uses disposable PostgreSQL statuses. `node scripts/validate-assisted-import-stage-postgres.mjs` verifies that an old snapshot cannot commit or cancel after an assisted hold wins the job row.

The connected cancellation fixture requires a fresh loopback Supabase stack with native Auth TOTP enabled and all expand and contract migrations applied. Configure the production build with the local Supabase keys, `CRECY_E2E_SUPABASE_ORIGIN`, and `CRECY_IMPORT_CANCEL_E2E_DB_URL`, then run `pnpm exec playwright test --config playwright.workspace-import-cancel-local.config.ts`. The app listens on `127.0.0.1:3237`. The fixture uses private Storage and the real scan-worker commands with a deterministic verdict for synthetic CSV bytes. [Browser fixture](../../e2e-local/workspace-import-cancel.spec.ts)

The 390px browser passed on app revision `ccb2558d39dd28f20a2a157fe02e6fb39a17ebcf` against PostgreSQL 17.12 with 189 expand and seven contract migrations, manifest SHA-256 `84b5546d2459ec06cbfc4416be896c316a28a92525bf52f07a76cf1a161109ae`. Access from a second signed-in workspace was denied for the import and its exact source. The owner enrolled and verified a disposable Auth factor, saved a readiness review with one unfinished import, and followed the live blocker link to cancel it. The refreshed readiness count was zero and the saved review still showed one. Reload and native readback confirmed one owner cancellation receipt, one audit event, one outbox event, the exact source bytes and validation history, and zero business rows committed from the import. The browser journey took place in a trial workspace.
