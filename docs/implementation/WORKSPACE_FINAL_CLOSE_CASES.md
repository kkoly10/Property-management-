# Workspace final close requirements

The Cloud build supports a reviewed, reversible intake pause. The final `closed` transition requires a separate decision tied to a specific archive receipt and an explicit retention policy. Keep original receipts for pause, review, settlement and export so the operator can trace what was accepted at each step. [Workspace closure boundary](../crecy-v4/WORKSPACE_CLOSURE_BOUNDARY.md)

The owner can now acknowledge an exact archive prepared during the current pause and closure review. The receipt binds the generation and preparation records, the manifest digest, the pause and case versions, and the owner. Both archive modes can be reviewed, with the selected original-file scope recorded for a later retention decision. A connected owner checked a downloaded archive, corrected an invalid checksum attempt, and resumed intake while retaining the archive review in history. Archive stewardship and transfer remain separate decisions. [Portfolio export contract](../crecy-v4/PORTFOLIO_EXPORT_CONTRACT.md)

## Transaction boundary

The final command should pin the selected workspace, current owner with AAL2, latest reviewed case, exact intake version, and reviewed archive. Use the existing staff-authority and closure-case locks, followed by the workspace `FOR NO KEY UPDATE` and the exclusive admission marker. Reread authoritative blockers after earlier admitted operations commit. The existing pause requires `READ COMMITTED` for that fresh read. The admission marker now stores final closure separately, so changing `closing` to `closed` advances its row version while both states deny ordinary intake. Routine work-order assignment on a terminal case is the first final-only rule to use this distinction. Native tests verified both lock orders and rejection from an older snapshot. [Native fixture](../../scripts/validate-closed-maintenance-assignment-postgres.mjs) · [PostgreSQL transaction isolation](https://www.postgresql.org/docs/17/transaction-iso.html) · [PostgreSQL row locks](https://www.postgresql.org/docs/17/explicit-locking.html)

Record the final decision, its evidence references, audit and outbox in the same transaction as the status change. Keep archival writes, file movement, provider calls and destructive deletion outside that transaction. A worker's previous claim or a written snapshot does not prove its external side effect finished.

## Command behavior by obligation

| Obligation | Required behavior |
| --- | --- |
| New business | Deny new inventory, leasing and signing, fresh financial obligations, routine fulfillment and ordinary new file work when the governing lifecycle closes that intake. Guard each creation at its authoritative command. A previously completed operation can still return its exact receipt under current scope. |
| Existing work | Preserve scoped review and resolution during `closing`. Exercise maintenance disposition, outstanding owner approval, immutable agreement and lease evidence, and any notification or scan with a live claim. Trace the rental application evidence worker separately from the generic scan queue. |
| Existing money | Finish or explicitly transfer known open balances, deposits, provider attempts, refunds, disputes, payable and reconciliation items before final closure. Preserve append-only settlement and authenticated provider facts against originating attempts after closure, including late returns. Scheduled and fresh authorizations obey their own admission rule. ACH can report failure after initiation, so a status at the close instant is insufficient to prove future financial silence. [Financial command audit](./WORKSPACE_FINANCIAL_CLOSURE_BOUNDARY.md) · [Stripe ACH timing and disputes](https://docs.stripe.com/payments/ach-direct-debit#disputes) |
| Archive and privacy | Preserve access for the exact authorized historical relationship and the defined archive steward. Native verification confirms that cancellation now retains held jobs and that former subjects keep access to their prior receipts. New requests from former subjects still need a designated controller. Require a separate authorization boundary before irreversible deletion and verify both hold-versus-delete orders. [Data access audit](./FINAL_WORKSPACE_CLOSURE_DATA_ACCESS_AUDIT.md) |

## Required proof

- Exercise both independent PostgreSQL transaction orders for each admitted writer that can create a blocker. Check an older `REPEATABLE READ` snapshot and a separate workspace progressing while one workspace waits.
- Prove same-key final replay and conflicting-key or stale-input denial against a disposable archive fixture. Verify the archive manifest and scope at readback, including exact former-resident artifacts, owner reporting and operator audit history.
- Exercise delayed provider completion and authenticated return after synthetic final close. Keep the originating receipt and journals, record the resulting scoped exception or correction, and compare balanced entries and replacement allocations.
- Exercise late privacy intake and independently held work. Verify the previous receipt still reads, sibling files and scopes stay private, and no closing action deletes a file under hold.
- Establish the nominated environment's worker claim drain, catalog and migration ledger, archive restore and provider evidence before relying on final close in that environment. [Migration ledger preflight](./MIGRATION_LEDGER_PREFLIGHT.md) · [Restore runbook](./RESTORE_RUNBOOK.md) · [Worker recovery](./RUNTIME_WORKER_RECOVERY.md)
