# Financial readiness for workspace closure

The review of application revision `f467bdefacafae1c1f57e7c58ae862b93558f5fc` found a reversible
intake pause and a live readiness read. The pause checks occupancy, active rent schedules,
scheduled renewals and signing work. It is designed to proceed with existing financial obligations
still open. The owner can then work through those obligations. A separate final-close transition
would require a current review and transactionally stable blockers. [Intake pause command](../../supabase/migrations/20261204022100_record_workspace_intake_pause.sql#L65)

## Financial writers and lock order

| Lane | Current boundary and effect |
| --- | --- |
| New scheduled rent and imported opening positions | Recurring rent locks each due schedule, then takes the workspace admission row in shared mode before its journal or charge write. Import commit takes the job, organization in no-key-update mode, then shared admission before applying records. Both can create new balances and are fenced by pause. [Recurring rent](../../supabase/migrations/20261204021210_fence_recurring_rent_during_workspace_closure.sql#L171) · [Import and lease boundaries](../crecy-v4/WORKSPACE_CLOSURE_BOUNDARY.md#inventory-agreements-and-imports) |
| Resident Checkout initiation | The resident preparation command reads the exact tenant and requires a Trial or Active workspace. It then serializes the request key and locks the eligible charges in ID order. At the reviewed revision the workspace read holds no admission lock. An earlier status read can therefore admit a new payment and attempt after pause. The separate service completion locks the exact idempotency row, payment and attempt. It binds a provider session to a prior preparation and must keep its exact authority and replay behavior. [Preparation and completion](../../supabase/migrations/20261204010210_preserve_tenancy_receivables_and_reservations.sql#L454) · [Charge reservation](../../supabase/migrations/20261204021000_fence_and_share_charge_allocation_preflight.sql#L65) |
| Payment posting and correction | Manual settlement uses an open book and the ordered charge allocation lock. Write-off locks the selected charge rows in order. A reversal or allocation correction locks the existing payment before affected charge rows. Applying or reversing already confirmed unapplied cash takes the provider-payment advisory lock, then payment and ordered charges. They can change outstanding balances during closing while retaining exact scope, account dimensions and prior journals. [Resident finance commands](../../supabase/migrations/20261204010210_preserve_tenancy_receivables_and_reservations.sql#L863) · [Confirmed cash application](../../supabase/migrations/20261204020230_apply_and_reverse_unapplied_rent_cash.sql#L104) |
| Refund request and provider facts | The staff refund command reserves an exact payment and refund before the application attempts a provider request. Refund completion, signed confirmations, bank returns and disputes may arrive later. The rent handler locks its inbox row, provider-payment advisory, payment and attempt, then affected charges. Refund completion locks the refund-payment advisory, payment and refund, then charges. Payout processing takes its inbox and connection/settlement advisory and batch locks before locking matched payments. These facts can restore receivables, change held cash, or reopen reconciliation after a zero-count review. [Refund reservation and webhook](../../supabase/migrations/20260722154358_phase_5_provider_refunds.sql#L57) · [Rent confirmation](../../supabase/migrations/20261204020210_post_confirmed_provider_cash.sql#L128) · [Returns and disputes](../../supabase/migrations/20261204020220_correct_provider_cash_without_false_receivables.sql#L323) · [Payout reconciliation](../../supabase/migrations/20261204010230_record_late_stripe_payout_failures.sql#L80) |
| Owner closeout | Finalizing an eligible statement or its correction takes the request-key advisory lock, writes the book row, and locks the prior snapshot before publishing and accruing the payable. Recording an external remittance uses the same book write. Both retain precise owner, property, book and statement authority. An eligible final statement can create a payable during closing, and its settlement discharges it. [Statement finalization](../../supabase/migrations/20260724022357_phase_7_owner_statements.sql#L503) · [Shared accounting book boundary](../../supabase/migrations/20261204021920_preserve_existing_owner_remittance_settlement.sql#L30) |
| Vendor and deposit closeout | An approved maintenance cost locks the work order and can create a payable. External vendor settlement takes staff authority, then the work-order row, and can discharge or reopen the payable by reversing the original exact entry. The deposit command takes the tenancy in no-key-update mode and locks exact evidence for a deduction. It allows an obligation revision or recording a receipt, disposition or correction without the workspace marker. Existing resident safety, vendor fulfillment and deposit obligations still need resolution during closing. [Maintenance cost](../../supabase/migrations/20261122145120_enforce_maintenance_cost_approval.sql#L579) · [Vendor settlement](../../supabase/migrations/20261204020620_record_external_vendor_settlement.sql#L79) · [Deposit register](../../supabase/migrations/20261122152123_record_external_tenancy_deposits.sql#L163) |

## Blockers and finality

The owner read counts nonzero 1100 balances by book and receivable, nonzero owner positions by
book, property, owner and account, open charges, created or pending payments, unreconciled
confirmed provider payments, unapplied cash and unbooked allocation conflicts, unpaid registered
vendor costs, unresolved external deposits, requested or pending refunds, open disputes, unsettled
payout batches, open reconciliation exceptions and attributable unresolved provider inbox events.
These counts serve different purposes. For example, zero open charges leaves no evidence about a
provider payment still in flight, and a zero organizational total can offset different owners or
receivables. [Live readiness query](../../supabase/migrations/20261204021500_include_worker_obligations_in_closure_readiness.sql#L73)

A final transition needs a fresh snapshot after waiting for all admitted blocker-producing
transactions. Keep the staff authority and closure advisory order, then lock the workspace row
with `FOR NO KEY UPDATE` before the admission row exclusively. Read the domain blockers after the
wait without locking charges, tenancies, books, work orders or the provider inbox under that
exclusive lock. An existing writer may already hold one of those domain locks while waiting for
admission. A final-status fence also needs its own state or revision. At the reviewed revision the
trigger updated the shared admission row only when the workspace entered or left the set of closing
and closed statuses. A closing-to-closed transition at that revision would leave the row unchanged for older
transactions. Require a Read Committed transition and test physical revision checks for any
settlement writers allowed under older snapshots. The later terminal maintenance fence adds the
separate final-state marker and verifies both orders for that operation. Financial writers retain
their existing rules. [Final-state marker](../../supabase/migrations/20261204022270_fence_terminal_maintenance_assignment_after_workspace_closure.sql)

Provider drain and late-event custody need a separate decision before final close. The readiness
query observes known inbox rows with an assigned workspace. It cannot prove future Stripe delivery
has ended, a pending provider call had no effect, or an externally paid payout will never fail.
Choose who keeps authority to receive, reconcile and retain an exact late fact after close, and
how a reopened liability returns to authorized review. Preserve the original signed event, its
identities and its journals. Keep Connect rent and platform subscription termination separate.
The existing rights requests, legal holds and permission-scoped history also need to survive the
decision. An organization-wide zero clearing balance or an elapsed waiting period would introduce
accounting policy outside this implementation.

## Verification still due

The Checkout observation comes from reviewing the application and SQL. The focused fixture stopped
before its lock-order assertions because the fixture's handback date was outside the permitted
property-local range. Qualification for that case still needs both independent transaction orders,
with retained resident history, exact settlement and the original provider receipt covered.
