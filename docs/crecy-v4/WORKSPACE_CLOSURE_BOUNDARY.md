# Workspace closure boundary

4 December 2026 · Public leasing admission prerequisite

`/settings/organization-closure` records an owner review and a readiness receipt. The public leasing fence preserves these actions and does not expose an organization-status transition. It adds one private admission lock row per workspace. Existing workspaces receive the row during migration and new workspaces receive it on creation.

## Admission and historical access

A new public listing, newly enabled discovery, or public link rotation of a published listing acquires the workspace admission row in shared mode for the rest of its transaction. Prospect inserts and first verification of inquiries, tours, and applications use the same lock. Setting a workspace to closing or closed synchronizes and exclusively locks this row within the organization status transaction. Later admission sees the fenced state or fails serialization if it used an older repeatable-read snapshot. Published listings disappear through the shared public search and detail predicate, including the original media endpoint's listing check. The work remains available to currently authorized operators, and pause, archival, withdrawal, and other historical actions outside admission retain their existing authority.

The admission row is independent of the parent organization's row lock. Combined import already locks the organization before an existing unit. Listing publication locks the unit before its own write. A direct shared parent-row check in a listing trigger would introduce the reverse lock order. The independent lock row keeps the new admission check from creating that dependency.

## Remaining closure prerequisites

| Surface | Current implementation and needed boundary |
|---|---|
| Core organization access | `private.enter_organization_context` checks live membership. It does not classify a request as historical read, new business, settlement, or privacy fulfillment. Keep its existing identity and read semantics. Give future mutators the lifecycle boundary appropriate to their effects. |
| Portfolio, leases and import | Combined import locks the organization before activation, but its commit starts tenancies and schedules based on current import and plan checks. Audit property/unit creation, import commit, signed agreement issue/filing and tenancy promotion before enabling a workspace-wide close. |
| Recurring charges | The worker looks at active schedules, tenancy, book and receivable. It needs a new-charge fence without permanently blocking the records required for money already in flight. |
| Payments and provider events | Posted receipts, append-only corrections, pending provider results, settlement, returns, refunds, and disputes may need to remain writable after intake stops. Categorize and verify the supported paths. |
| Existing work and delivery | Maintenance disposition, owner approvals, already-authorized notifications, active queues, document scan and retained access need distinct rules for closure and recovery. A prior worker claim can outlive the transaction that selected it. |
| Historical access and privacy | Portfolio export remains owner-scoped and checks MFA even on a closed workspace. Existing payment CSV applies a trial/active condition, despite the desired after-close access floor. Rights requests, legal holds, and exact file delivery need explicit preserved-authority checks. |
| Final close | Use owner and MFA, exact version and expected workspace, replay-safe receipt, and transactional blockers. Take locks in organization → admission order, then reread the definitive blockers before transition. Cross-domain lanes must share the boundary for new work before it can establish quiescence. Avoid changing domain rows while holding the admission lock. Distinguish recorded review, reversible intake stop, final close, and later retention/deletion. |

`node scripts/validate-workspace-closure-fence-postgres.mjs` uses the full migration manifest in a disposable PostgreSQL 17 cluster. It verifies status change versus admitted first request in both orders, stale repeatable-read denial, independence from the parent organization row lock, retained listing visibility for the operator, blocked public read and late verification, and permitted pause.
