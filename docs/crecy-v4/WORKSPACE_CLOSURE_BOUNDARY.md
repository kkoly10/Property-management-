# Workspace closure boundary

4 December 2026 · Public leasing and financial prerequisites

`/settings/organization-closure` records an owner review and a readiness receipt. The public leasing fence preserves these actions and does not expose an organization-status transition. It adds one private admission lock row per workspace. Existing workspaces receive the row during migration and new workspaces receive it on creation.

## Admission and historical access

A new public listing, newly enabled discovery, or public link rotation of a published listing acquires the workspace admission row in shared mode for the rest of its transaction. Prospect inserts and first verification of inquiries, tours, and applications use the same lock. Setting a workspace to closing or closed synchronizes and exclusively locks this row within the organization status transaction. Later admission sees the fenced state or fails serialization if it used an older repeatable-read snapshot. Published listings disappear through the shared public search and detail predicate, including the original media endpoint's listing check. The work remains available to currently authorized operators, and pause, archival, withdrawal, and other historical actions outside admission retain their existing authority.

The admission row is independent of the parent organization's row lock. Combined import already locks the organization before an existing unit. Listing publication locks the unit before its own write. A direct shared parent-row check in a listing trigger would introduce the reverse lock order. The independent lock row keeps the new admission check from creating that dependency.

## Recurring charges and payment history

The due-schedule selector excludes workspaces that stopped admitting work. `generate_recurring_charges` also checks the shared marker before each schedule update or journal write. A batch already selected before closure defers that workspace's schedules and can still post unrelated work. A wholly deferred batch leaves no posting receipt, so the same due periods can run if the workspace reopens that day. A batch that processed eligible schedules keeps its original replay result. The worker summary counts first-run closure deferrals.

Current finance staff with the selected workspace, exact property access and MFA can export the same bounded sanitized payment CSV during `closing` and `closed`. A suspended workspace still denies the download. The closure date does not filter receipts out of their original reporting period. This path reads existing records.

The promoted assisted cohort also acquires the workspace marker before the tenancy unit locks. Closing stops new promotion and recurring accrual. Settlement and append-only corrections have their own authority. No closure command is exposed by these gates.

## Remaining closure prerequisites

| Surface | Current implementation and needed boundary |
|---|---|
| Core organization access | `private.enter_organization_context` checks live membership. It does not classify a request as historical read, new business, settlement, or privacy fulfillment. Keep its existing identity and read semantics. Give future mutators the lifecycle boundary appropriate to their effects. |
| Portfolio, leases and import | Combined import locks the organization before activation, but its commit starts tenancies and schedules based on current import and plan checks. Audit property/unit creation, import commit, signed agreement issue/filing and tenancy promotion before enabling a workspace-wide close. |
| Recurring charges | Selection and posting use the admission marker. In-flight financial settlement retains its separate command authority and must be evaluated before a final close. |
| Payments and provider events | Posted receipts, append-only corrections, pending provider results, settlement, returns, refunds, and disputes may need to remain writable after intake stops. Categorize and verify the supported paths. |
| Existing work and delivery | Maintenance disposition, owner approvals, already-authorized notifications, active queues, document scan and retained access need distinct rules for closure and recovery. A prior worker claim can outlive the transaction that selected it. |
| Historical access and privacy | Portfolio export remains owner-scoped with MFA. The payment CSV preserves exact historical finance scope. Rights requests, legal holds, and exact file delivery need explicit preserved-authority checks. |
| Final close | Use owner and MFA, exact version and expected workspace, replay-safe receipt, and transactional blockers. Take locks in organization → admission order, then reread the definitive blockers before transition. Cross-domain lanes must share the boundary for new work before it can establish quiescence. Avoid changing domain rows while holding the admission lock. Distinguish recorded review, reversible intake stop, final close, and later retention/deletion. |

`node scripts/validate-workspace-closure-fence-postgres.mjs` uses the full migration manifest in a disposable PostgreSQL 17 cluster. It verifies status change versus admitted first request in both orders, stale repeatable-read denial, independence from the parent organization row lock, retained listing visibility for the operator, blocked public read and late verification, and permitted pause.

`node scripts/validate-workspace-financial-closure-postgres.mjs` verifies both lock orders with independent PostgreSQL sessions, closure deferral, unrelated workspace posting, same-day resume, replay after closing, retained historical payment scope and MFA, and balanced journals. The test uses synthetic status updates because the workspace transition is still gated.
