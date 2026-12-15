# Vendor visit recovery and staff handoff

An operator's first connected no-show request failed because Next reconstructed the request URL with `localhost` while Chromium sent the loopback workspace's actual origin. The visit route now compares the browser origin with the recognized incoming request host. Cross-origin requests are rejected before loading workspace authority. [Visit endpoint](../../src/app/api/v1/work-orders/[workOrderId]/visits/route.ts) · [Origin regression tests](../../src/app/api/v1/work-orders/[workOrderId]/visits/route.test.ts)

## Connected local proof

The passing run used the `67181980fa41aa382dde41b4668eeac3e3d7ab2d` product snapshot with the visit origin fix. Its disposable PostgreSQL 17 and Supabase stack replayed 186 expand and seven contract migrations with ordered SHA-256 `bffea332d7e4cda9798c49b7885a44781596c921da47be2e507606eb6669e621`. The app used local Auth and PostgREST with confirmed synthetic identities. [Browser scenario](../../e2e-local/work-order-continuity.spec.ts)

- A property-scoped operator recorded a missed vendor visit, rescheduled it, marked work started, and recorded a parts delay. The recorded visit history retained the original and replacement windows. A resident saw the corresponding updates without staff reasons or vendor identity.
- The successor initially had scope for a different property. Their visit mutation was denied and the exact work order was absent from their queue. The fixture owner used the existing MFA-gated scope and revocation commands. The former operator's open browser session could no longer replay the previous visit update or read the work order.
- The successor found the exact overdue queue item after its former assignee lost access, retained its original due date, reassigned it, and recorded resumption. The resident saw the resumption at 390 px with no horizontal overflow. The two pending owner approval rows stayed intact, and the workflow created no ledger journal.

The scheduled appointment and staff authority changes are set up with existing authenticated RPCs. The browser exercises visit and follow-up operations, exact scope enforcement, and resident views. Staff administration screens, legal ownership changes, cross-workspace transfers, provider mail, and vendor-provider delivery are outside this run. The native work-order fixture covers competing estimate revisions. The native handoff fixture verifies a preserved journal and finalized owner statement. [Native work-order recovery](../../scripts/validate-work-order-recovery-postgres.mjs) · [Native staff handoff](../../scripts/validate-staff-handoff-postgres.mjs)

Run `pnpm exec playwright test --config=playwright.work-order-continuity-local.config.ts` with a connected application build and the disposable loopback Supabase and PostgreSQL variables used for the estimate qualification. The continuity test uses port 3128 and creates its own synthetic actors. [Test configuration](../../playwright.work-order-continuity-local.config.ts) · [Local environment instructions](./MAINTENANCE_COST_APPROVAL.md#local-estimate-reapproval-proof)

At `6c9b572`, the connected reschedule submitted the exact UTC instant entered in a UTC browser.
The schedule and visit history displayed the equivalent time in the property's `America/New_York`
zone. The existing handoff, revocation and resident update assertions passed on the same build.
[Connected reschedule](../../e2e-local/work-order-continuity.spec.ts) · [Time zone regression](../../src/lib/operations/work-order-visits.test.ts)

At `dc70911`, resident request detail uses the same property time zone for the latest visit
update and each preferred window. The browser markup preserves the original timestamp on each
`time` element. PostgreSQL verified both saved windows, the allowed resident’s property zone,
and denied detail reads for an owner and a staff member lacking the resident relationship. The
legacy workspace and paged history kept the same sanitized detail after the request closed.
[Native visit and approval fixture](../../scripts/validate-work-order-recovery-postgres.mjs) · [Native closure fixture](../../scripts/validate-unassigned-maintenance-closure-postgres.mjs)

At `a810f68`, a 390px Chromium session in UTC reopened the two preferred windows and the
replacement visit in the property’s `America/New_York` zone. Both original preferred endpoints
remained on the rendered `time` elements. The resident view kept the existing redaction of vendor
identity and internal reasons after the staff handoff. The independent native queue walk exercised
the same visit transitions against the 150-repair backlog.
[Connected continuity](../../e2e-local/work-order-continuity.spec.ts) · [Operational queue fixture](../../scripts/validate-operational-queues.mjs)

At `7665b3d`, the exact resident maintenance reader returned the initial booked window before
the first visit update. The scheduled window and latest recorded update use one database
snapshot. PostgreSQL confirmed that the active window cleared after a no-show and after work
started. The most recent recorded update remained readable, and actors outside the resident
relationship received no window or update. Older detail shapes retain their existing exact
visit-update read during an upgrade.
[Native work-order recovery](../../scripts/validate-work-order-recovery-postgres.mjs) · [Read compatibility tests](../../src/lib/data/resident-maintenance-detail.test.ts)

On `9f6e445`, connected Chromium opened the original scheduled visit in the resident portal
and verified both times in the property's time zone. After the no-show the current window
cleared and the recorded update remained. The operator restored a current window by
rescheduling it. Starting work cleared the current window again and preserved the recorded
replacement and resident scope. The successor later resumed the repair after staff handoff.
[Connected continuity](../../e2e-local/work-order-continuity.spec.ts)

## Workspace follow-ups

The command center labels the number of dashboard alerts shown and links to workspace follow-ups. The follow-up queue identifies unassigned items and missing follow-up dates. Maintenance separately identifies open requests that need a target date. A verified tour awaiting scheduling appears in follow-ups as soon as the request is ready for operator attention. The tour keeps the exact link to its authorized rental inbox. Native PostgreSQL checked older requests, property scope, confirmed tours, messages, and cancellation. [Native tour fixture](../../scripts/validate-requested-tour-attention-postgres.mjs) · [Attention route tests](../../src/app/app/operator-attention.test.tsx)

The follow-up queue offers **All open**, **Overdue** and **Waiting**. The
database applies the operator's current workspace and case-specific property
scope before counting or paging. Overdue uses the property's local due date
or the inspection appointment's scheduled instant. Waiting uses the recorded
dependency. A case can appear in both views. Missing dates stay visible in
All open and also in Waiting when a dependency is recorded. A continuation
from another filter or an anchor that no longer qualifies leads back to the
first page of the selected view. Existing all-open links still work.
[Queue implementation](../../src/app/app/follow-ups/page.tsx) · [Scoped native fixture](../../scripts/validate-filtered-operational-attention-postgres.mjs) · [Connected verification](./CONNECTED_E2E_VERIFICATION_REPORT.md#local-browser-qualification-on-292-migrations)

## Canceled and replaced work orders

The maintenance request links to a read-only register of canceled and closed
work orders. A scoped operator can open the exact original order and review
its reason, recorded visits and approval evidence available to their role.
The list verifies each cursor inside the same workspace, property and request.

Connected Chromium on `2cde1d9` found 26 historical orders on pages of 25 and
one. The oldest order retained its reason, one recorded no-show and two
canceled approval records after a replacement was assigned. A second operator
in the same workspace could open neither the list nor the exact order from
outside the property scope. Native readback matched all observed records
before and after the reads.
[Connected history case](../../e2e-local/work-order-continuity.spec.ts) · [Sealed qualification](./CONNECTED_E2E_VERIFICATION_REPORT.md#professional-team-setup-maintenance-history-and-refund-recovery)

The exact `4222a1e` follow-on build `WQfXe9qrT0PDI_ZR84uzv` passed the same
connected history case on 282 expand and seven contract migrations. Search
and the earlier approval record both opened the original canceled order.
Searching the replacement opened its maintenance request. The exact role,
pagination and unchanged native-record assertions passed again. The stack
stopped with all five provider counters at zero. The evidence seal is
`7946d5db53f1e68b0ae7568e534ee8572d5ffee8d6974ea28a221c6554ebd53c`.
[Connected exact links](../../e2e-local/work-order-continuity.spec.ts)
