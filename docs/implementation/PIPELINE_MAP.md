# Pipeline map

Every path by which work happens in Crecy without a person clicking a button: what puts work on a
queue, what takes it off, and what a person ends up receiving. Built from the migrations, `vercel.json`
and `src/app/api/internal/**` on 2026-12-18. Rerun the recon commands at the end before trusting a row.

## 1. Scheduled jobs (`vercel.json`)

| Schedule (UTC) | Route | What it does |
|---|---|---|
| hourly `0 * * * *` | `/api/internal/cron/recurring-charges` | `list_due_*_charge_batches` → `generate_*_recurring_charges`. Posts a rent charge (1100 DR / 4000 CR) once the property-local due date has arrived. Emits `charge_schedule.*`, `charge.posted`. |
| every 10 min | `/api/internal/cron/notifications` | `queue_expired_rental_agreement_notifications`, `requeue_stalled_notification_jobs`, then claims **email** jobs only and POSTs each to the mail relay. `sms`, `whatsapp`, `push` jobs are never claimed. |
| every 10 min | `/api/internal/cron/document-scans` | Sends quarantined document versions to the ClamAV relay (`scan.crecyos.com`); results come back through `/api/internal/documents/scan/dispatch`. |
| daily 04:17 | `/api/internal/cron/operational-sweep` | `sweep_expired_operational_records` (upload grants, idempotency records, Resend event retention) and `sample_platform_billing_usage`. |

## 2. Inbound pipelines

| Route | Source | Effect |
|---|---|---|
| `/api/internal/providers/stripe/webhook` | Stripe Connect (rent) | Payment attempts, settlement, refunds, disputes, payouts → ledger + `payment.*`, `receipt.generated`, `settlement.*` |
| `/api/internal/providers/stripe-billing/webhook` | Stripe Billing (Crecy subscription) | `billing.subscriptionSynced` |
| `/api/internal/providers/resend/webhook` | Resend | Delivery receipts for sent mail |
| `/api/internal/auth/send-email` | Supabase auth hook | Magic link and sign-up mail |
| `/api/internal/notifications/relay`, `/dispatch` | internal | Mail relay and manual drain |
| `/api/internal/documents/scan/dispatch` | scan relay | Release or keep a document in quarantine |
| `/api/internal/charge-schedules/generate` | internal | Manual recurring-charge run |

## 3. The notification pipeline

```
command (security definer)
  ├─ audit.audit_events                         (always)
  ├─ private.outbox_events                      (always; 128 event types)
  │     └─ AFTER INSERT triggers                (the only consumers of the outbox)
  │           ├─ queue_rental_lifecycle_notifications   rental_tour / rental_application / rental_agreement
  │           └─ professional listing inbox trigger      rental_inquiry
  └─ private.notification_jobs                  (some commands insert directly)
        ├─ channel = email   → notifications cron → relay → Resend → resident/staff/owner inbox
        └─ channel = in_app  → read only by get_conversation_notification_page (messages)
```

* Nothing sets `outbox_events.processed_at`. The outbox is an event log; only the triggers above turn
  events into jobs. A `notification.requested` row in the outbox therefore **sends nothing**.
* Preferences suppress by category (`private.notification_template_category`): `payment%`/`receipt%` →
  payments, `maintenance%`/`work_order%` → maintenance, `conversation%`/`message%` → messages,
  `document%`/`statement%` → documents, `announcement%` → announcements. Any other code is access or
  security mail and cannot be silenced.
* A job whose template the worker cannot render (`renderNotification` returns null) fails.

## 4. What reaches a person today, by domain

✅ sends email · 🟡 in-app only · ❌ written to the outbox, nobody told · — log only, nobody needs telling

| Domain (outbox `event_type`) | Today | Who should hear | Tier 1 fix |
|---|---|---|---|
| `rental_inquiry.*`, `rental_tour.*` | ✅ | renter, landlord | — |
| `rental_application.*` | ✅ | renter, landlord | — |
| `rental_agreement.signed / executed / declined / expired / void` | ✅ | signers, landlord | — |
| `rental_agreement.issued` for an application-linked lease | ✅ (`rental_agreement_signing_requested`, inserted by the issue command) | signers | — |
| `rental_agreement.issued` for a lease sent from **Lease signing** (no application) | ❌ | renter | email the renter |
| `relationship.invited`, `membership.invited` | ✅ (direct insert) | invitee | — |
| `message.sent` | 🟡 (`conversation_message_received`, in-app) | other party | (later: email digest) |
| `announcement.published` | 🟡 in-app job; residents read the announcement list | residents | — |
| `document.delivered` | ✅ email or secure link | recipient | — |
| `maintenance_request.submitted` | ✅ `maintenance_request_submitted_operator` (20261218090000) | the assignee chosen at intake | — |
| `maintenance_request.assigned` | ✅ `maintenance_request_assigned` (20261218090000) | the new assignee (not when you take it yourself) | — |
| `work_order.created / completed`, `maintenance_request.closed_without_work_order` | ✅ `maintenance_request_update` stage arranged / completed / closed (20261218090000; arranged carries the visit window when the order is created already booked, 20261218130000) | the resident who reported it | — |
| `work_order.status_changed` to `scheduled`, `work_order.visit_recorded` action `reschedule` | ✅ `maintenance_request_update` stage scheduled / rescheduled, with the window and the property's time zone; keyed by correlation id, so one email per change (20261218130000) | the resident who reported it | — |
| other `work_order.status_changed` (start, cancel, no-show…) | — | — | the portal shows them; no email |
| `work_order.resident_note_set` on a completed or closed order | ✅ `maintenance_request_update` stage `note` (20261218150000). A note saved before completion rides on the completion email instead; clearing a note sends nothing | the resident who reported it | — |
| `work_order.assigned` (vendor) | ❌ | vendor | later (vendor portal) |
| `owner_approval.requested` (revised estimate, cost review) | ✅ `owner_approval_requested` (20261218090000) | each owner the request is addressed to | — |
| `work_order.created` with owner approval required (first round: creation also writes `owner_approval.requested`, but without a `round`, so the 20261218090000 branch matched no approval and sent nothing) | ✅ `owner_approval_requested` (20261218130000). Approval mail is keyed `owner-approval:<approval>:<user>`, so the two paths can never both mail one request | each owner the request is addressed to | — |
| `owner_statement.finalized` | ✅ `owner_statement_ready` (20261218090000) | owner | — |
| `owner_remittance.recorded` | ✅ `owner_remittance_recorded` (20261218090000) | owner | — |
| `charge.posted` (rent due today) | ✅ `payment_due` (20261218090000) | residents | — |
| `charge.posted` (late fee, utility, damage… from `post_tenancy_charge`) | ✅ `payment_charge_added` (20261218100000) | residents | — |
| `charge.voided`, `tenancy.rent_changed` | audit + outbox only | — | no email by design: a void lowers what is owed, and a rent change is not legal notice (the operator serves that) |
| (no event) rent still unpaid after the due date | ✅ `payment_overdue` from the notifications cron, 3–10 days late (20261218090000) | residents | — |
| `receipt.generated` (manual and online payments) | ✅ `payment_receipt` (20261218090000) | residents of the paying tenancy | — |
| `payment.failed` (bank return / async failure) | ✅ `payment_failed` to the payer (20261218090000) | payer | staff: later |
| `payment.succeeded`, `payment.allocated`, `settlement.*`, `reconciliation*`, `payment_connection.*` | — | — | — |
| `tenancy.*`, `lease.*`, `unit.*`, `property.*`, `owner.*`, `vendor.*`, `import.*`, `organization*`, `billing.*`, `support.*`, `privacy_request.*`, `condition_inspection.*`, `operational_follow_up.*` | — (audit trail) | — | — |

## 5. Not a pipeline yet

* SMS, WhatsApp and push: the channel values exist; nothing sends them.
* Management fee: nothing posts account 4100.

## Recon commands

```bash
node -e "for(const c of require('./vercel.json').crons)console.log(c.schedule,c.path)"
find src/app/api/internal -name route.ts
grep -lE "after insert on private.outbox_events" supabase/migrations/*.sql
grep -ohE "insert into private.notification_jobs" supabase/migrations/*.sql | wc -l
grep -oE "^  [a-z_]+: \{" src/lib/notifications/templates.ts src/lib/notifications/rental-lifecycle-copy.ts
```

## Charges outside the rent schedule (20261218100000)

| Command | Journal | Guards |
|---|---|---|
| `post_tenancy_charge` | 1100 DR / 4000 CR (rent, e.g. prorated) or 4200 CR (other tenant income), dated today | finance.manage on the property; workspace open; receivable active; book open; due date within a year |
| `void_tenancy_charge` | exact reverse of the charge's own income leg, dated today, `reversal_of_transaction_id` set; optional smaller replacement charge in the same transaction | charge open, nothing allocated, no online payment in flight, not an opening balance |
| `change_tenancy_rent` | none: the current rent schedule ends the day before a future billing date and a new one starts on it; a second change replaces an unbilled planned one | month-to-month only (fixed-term rent changes at renewal); effective date must be an upcoming billing date |

Read model: `get_operator_tenancy_ledger` → `/app/tenancies/[tenancyId]` (linked from Resident balances).

## Payment rules per tenancy (20261218110000)

| Rule | Where it is enforced | Who changes it |
|---|---|---|
| Online payments off | `enforce_tenancy_payment_rules` BEFORE INSERT on `public.payments`, for a provider payment in `created` (every resident checkout, retries included, inserts one). Stripe confirming money already moved updates an existing payment and is never refused. | `set_tenancy_payment_rules` (finance.manage, reason required, audit + `tenancy.payment_rules_changed` outbox, no email) |
| Partial payments off | Same trigger, for checkout and every manual payment: refused when the amount is below `tenancy_due_now_minor` (open charges due today or earlier in the property's time zone, net of allocations and in-flight checkout reservations). Nothing due now means any amount is accepted. | same |

Read model: `get_tenancy_payment_rules` (residents of the tenancy and its staff) feeds the resident checkout (paused notice, minimum amount) and the "Payment rules" panel on `/app/tenancies/[tenancyId]`. Refusals map to `ONLINE_PAYMENTS_DISABLED` / `PARTIAL_PAYMENT_NOT_ACCEPTED` (422) in the checkout and manual-payment routes.

## Move-out: deposit deadline, forwarding address, final statement (20261218120000)

| Step | Command / job | Email |
|---|---|---|
| Property rule: days (1–90) and clock start (`move_out` or later of move-out and forwarding address) | `set_property_deposit_rule` (property.manage or lease.manage) | — |
| Forwarding address, by the resident (portal `/home/move-out`) or staff (closeout page) | `set_tenancy_forwarding_address`; first time given is kept for the deadline clock | — |
| Deadline reminder, 7 days ahead and on the day (up to 3 days late) until a statement exists | `queue_deposit_deadline_reminders` from the notifications cron | ✅ `deposit_return_due` to whoever recorded the hand-back (none if they have left the workspace) |
| Itemized final statement: deposit received, each deduction, refunds, still held, account balance and unpaid charges | `issue_tenancy_final_statement` (finance.manage, after hand-back). Frozen snapshot, append-only; re-issuing makes a new version | ✅ `deposit_final_statement` to financially responsible residents at hand-back (cannot be muted) |

Reads: `get_tenancy_move_out` (closeout panel, `/app/tenancies/[id]/final-statement` print view with a preview before issue), `get_my_move_outs` (resident page).
The deposit register stays separate from the ledger: a deduction applied to unpaid rent still needs a payment or write-off in the ledger, and the statement shows both, so staff should check the preview before issuing.

## Resident repair photos (20261218140000)

Residents attach photos to a request (`private.maintenance_request_evidence`). One projection,
`private.maintenance_request_photo_files`, decides per photo: still the request's active maintenance photo
for that property, an image, and its **current** version scan-clean. Every list and release reads it.

| Who | List | Open one photo |
|---|---|---|
| Staff with `maintenance.read` or `.manage` on the property | `get_maintenance_request_photos` (metadata only; empty for anyone else) | `get_maintenance_request_photo_file` → `/api/v1/maintenance-requests/[id]/photos/[doc]` signs a 60-second inline link |
| An owner, only through an approval request addressed to them while they hold the property | `get_owner_approval_detail` evidence, `source: "resident"`, no title | `get_owner_approval_evidence_file` (existing owner route), file name `resident-photo-….jpg` |

Decision: owners see the resident's photos only when asked to pay for that repair, never the resident's
file name or upload title, and the resident is told at upload. The completion note stays staff-only: the
form calls it "Completion notes" and never says residents read it, and spec R-06 hides internal notes.

## Note for the resident (20261218150000)

`work_orders.resident_note`, written through `set_work_order_resident_note` (maintenance.manage on the
property), is what staff choose to tell the resident about finished work. The completion form saves it
just before completing; the "Note for the resident" panel edits it afterwards (and while an order waits
for owner approval). Residents read it through `get_resident_maintenance_detail.completionNote` only once
the order is completed or closed. Staff completion notes never reach the resident or their email.

## Owner approval limit (20261218170000)

`organizations.settings.work_order_owner_approval_threshold_minor` drives three existing rules (approval at
creation above the estimate, cost approval above the final cost, owner two-step verification at or above it).
Settings → Repair approvals reads it with `get_owner_approval_limit` (maintenance staff read-only) and admins
set it with `set_owner_approval_limit` (`organization.manage`, versioned, audited, outbox
`organization.owner_approval_limit_set`, no email). Per-property limits from the management agreement
(spec 02) are a later step.

## Rent roll and receivable aging (20261218180000)

Read-only `get_operator_rent_roll(org)` (finance.read or finance.manage, property-scoped through
`has_property_access`) feeds Money → Rent roll and its CSV (`/api/v1/rent-roll/export?view=rent-roll|aging`).
One row per unit (vacant included) plus closed tenancies that still owe or hold credit. Balance is the
tenancy's 1100 legs; aging buckets are open charges less live allocations by days past due in the property's
time zone; credit is the tenancy's 2010 unapplied cash; deposit held matches `get_tenancy_deposit`.
`test:db` asserts buckets sum to the ledger balance for every fixture tenancy. No events, no email.

## Management fees (20261218190000)

Owner statements always read 4100 as the management fee; now something posts it. Per property, a versioned
policy (`none` / `percent_of_income` 0.01–50% / `flat_per_period`) set with `set_management_fee_policy`.
`post_management_fee(org, property, start, end, expectedAmount)` posts **Dr 3905 / Cr 4100** with
`property_id` on both legs, effective on the period end; percent fees use the statement's own income figure
(revenue and contra-revenue legs except 4100). The caller must send the amount they were shown
(`MANAGEMENT_FEE_CHANGED` otherwise); overlapping active periods are refused under a per-property advisory
lock; only ended periods. `reverse_management_fee` posts the mirror on the same effective date. All three need
`finance.manage` and `owner.manage` on the property (accountant, admin, owner; not property_manager); the
read needs `finance.read`. Events `management_fee.policy_set|posted|reversed` go to audit and outbox; no email.
Finalizing the statement then accrues the smaller net into 2100 as before. UI: the Management fee card on
each owner statement page. `test:db` proves statements show the fee, the co-owners' net drops by exactly the
fee, and a reversal restores every amount.

## Rental agreement signing certificate and signer location (20261218200000)

The e-sign disclosure 1.0.0 promises signers a certificate "that records what you signed, when, and from where".
Executed rental agreements now have one at `/app/agreements/:id/certificate` (operator) and
`/documents/agreements/:id/certificate` (signers, en-US/es-MX), linked from the agreement page next to the
signed package. It is rendered only from the sealed signature record: `getAgreementCertificate` re-hashes the
record (as the download does), requires it to name this agreement and to match the pinned PDF's SHA-256, and
otherwise shows "could not be verified". Print / Save as PDF is the retention path; both app shells hide their
navigation when printing. `sign_rental_agreement` now takes `p_ip_address`/`p_user_agent` (defaults null, so
eight-argument callers keep working) from the signing server action (first `x-forwarded-for` entry, `user-agent`
capped at 1000), stores them per signature (not compared on replay), and the executed record (schemaVersion 2)
carries `ipAddress`/`userAgent` per signer. Older signatures show "Not recorded for this signature". The
agreement page's "Sign by" deadline is now shown in the viewer's own time zone (UTC on the first server render).

## Standalone agreement signing email (20261218210000)

`rental_agreement.issued` now has a reader: `private.queue_standalone_agreement_signing_requests` (trigger on
`private.outbox_events`) queues `rental_agreement_co_lessee_requested` to each lessee of an agreement with no
application link, keyed `rental-agreement-co-lessee:<agreement>:<user>` (the co-lessee path's key, so nobody is
emailed twice). Application-linked agreements keep their own claim-link invitation. The worker (every 10 minutes)
re-checks `private.rental_co_lessee_notice_allowed` at claim time, so a lease signed, voided or expired first
sends nothing. The landlord is never emailed on issue.

## Tenancy setup from the signed renters (20261218220000)

`public.get_rental_agreement_lessees(org, agreement)` returns each lessee's signed name and signing address
(signing order) once the agreement is executed, empty before. It goes through
`private.agreement_visible_to_actor`, so it needs documents.manage on the agreement's property; a renter is
refused by the workspace gate (ORGANIZATION_SCOPE_DENIED). The executed agreement's "Continue to tenancy
setup" link now carries `agreementId`; `/app/leases/record` prefills the household (signed name split at
the last space, every signer responsible for rent, the first as primary contact) only when the agreement's
property, unit and source version equal the page's. The binding trigger
(`private.link_filed_agreement_to_tenancy`) still enforces that responsible members equal the signers.
Self-managing workspaces are redirected to `/app/rentals/[unitId]/setup`, which has no standalone-agreement
entry yet.

## Tenancy back links

Move-in and Inspections "Back to tenancy" now open `/app/tenancies/[id]` (the tenancy overview), not Close
out; Close out and Renewal gained the same link; the overview header links Move-in and Inspections. The
move-in review links still open Close out sections.

## Announcements for people who join later (20261218230000)

`private.deliver_recent_announcements_to_new_recipient` (after insert or update of status on
`public.user_relationships`) adds `announcement_deliveries` rows ('delivered', dated now) for announcements
published in the last 90 days that `publish_announcement`'s audience rules would have reached the person with:
residents for organization_residents and their current tenancy's property_residents; owners for owners on a
property they currently hold. selected_tenancies is not backfilled (the selection is not stored). No
notification job is queued.

## Maintenance technicians (20261219010000)

A second maintenance role. `maintenance_coordinator` dispatches (maintenance.manage); `maintenance_technician`
(property-scoped, `maintenance.read` + the new `maintenance.work`) does the repair. A technician reads
maintenance at their properties and, on a request **assigned to them** (`private.can_work_maintenance_request`:
assignee membership is theirs and still carries maintenance.work at that property), may:
`create_and_assign_work_order` with no vendor, estimate, currency, owner-approval flag or priority;
`transition_work_order` `assign_in_house` / `schedule` / `start` / `complete` with no cost, on a work order with
no vendor; `set_work_order_resident_note`; and upload completion photos. Everything else answers
MAINTENANCE_ROLE_DENIED (their own job, wrong action) or PROPERTY_SCOPE_DENIED (not their job). Reassigning the
request ends the access at once. Technicians are offered in `list_maintenance_assignees` (ranked last) and never
chosen by `private.default_maintenance_assignee`. The assignment email is the existing
`maintenance_request_assigned`.

Reads: `private.operator_maintenance_item` adds `canManage` and `canWork`; `get_operator_maintenance_page`
adds the `mine` view and `summary.mine` (open requests assigned to the caller). The job page hides dispatching
panels unless `canManage`; a technician gets the in-house form and the four steps only.

Completion photos: `private.user_can_manage_document_parent`'s work_order branch now checks the **named user**
(`private.user_has_property_permission`), not the session. `finalize_document` runs as service_role, where
`auth.uid()` is null, so the old check refused every role without documents.manage (a coordinator could not
attach photos in production; the harness hid it by leaving the previous user's claim set).
`get_uploaded_document_scan_states` lets an uploader poll their own files; `/api/v1/documents/scan-status`
falls back to it for ids RLS did not return.

Menu: `navigationFor(experience, roleCode)` filters items by `rolePermissions` (a copy of
`role_permissions` for the menu only); a technician gets one entry, "My work", and `/app` redirects them to
`/app/maintenance`, which opens on the `mine` view. Not built: a vendor login; technicians recording
visit changes (reschedule, parts delay) or costs.

## Vendor assignment email (20261219020000)

`private.queue_vendor_assignment_email` (after insert on `private.outbox_events`, `work_order.assigned`) queues
one `work_order_vendor_assigned` email to the vendor's address on file (`recipient_address`, no user), keyed
`work-order-vendor:<workOrderId>:<vendorId>`, in the organization's default locale. Payload: organization
name, reference, scope, property, unit, address, visit window, time zone. No link (a vendor has no account),
nothing about the resident, estimate or owner. No email on file, or an in-house work order: nothing is queued.

## Homeowner setup from a signed lease

`/app/leases/record` redirects a self-managing workspace to `/app/rentals/[unitId]/setup` and keeps
`agreementId`. The setup page reads `get_rental_agreement_lessees`; when the agreement is executed, for this
unit, and its source version is among the setup's unbound lease documents, a new setup starts from the
signers (signed name split at the last space, every signer financially responsible, the first as primary
contact) with `documentVersionId` = the signed PDF. A saved draft is offered a "Use the signed lease" button
instead of being overwritten; an activated setup redirects to `?new=1&agreementId=`. Activation is unchanged:
`activate_homeowner_lease_episode` → `activate_existing_lease` sets the document's tenancy, and
`private.link_filed_agreement_to_tenancy` still requires responsible members = signers' addresses.

## Portfolio menu for multi-rental landlords

`src/app/app/layout.tsx` counts a self-managing workspace's active, unarchived units
(`countActiveRentals`); above one, `navigationFor(..., { portfolio: true })` adds "Your portfolio": rent roll,
lease signing, vendors, announcements, filtered by role. Menu only; the pages were already permission-gated.

## Vendor directory for property-limited coordinators (20261219030000)

`private.has_property_permission_in_org(org, permission)` = workspace-wide permission, or `has_property_access`
on one of the caller's own scope rows. Anyone with maintenance.manage at any property now reads the
organization's vendors: `get_operator_vendor_directory` (the work-order picker), `get_operator_vendor_management_page`
(now also returns top-level `canManage`) and `get_operator_vendor_management_detail`. Their work-order counts
cover only the properties they can see (`private.operator_vendor_payload_for_reader`). `create_vendor` and
`update_vendor` still need workspace-wide maintenance.manage; the vendors page and the work-order form hide
"Add vendor" when `canManage` is false (`getVendorDirectoryAccess`). Technicians and read-only roles at a
property are unchanged. Test: `scripts/validate-scoped-vendor-directory.mjs`.

## Pages outside a role

`src/components/app/role-area-gate.tsx` wraps every `/app` page. A page the menu does not offer the role
(`roleOffers`), or anything but My work and search for a technician, shows "<Page> isn't part of your role"
with a link home instead of an empty list or a form that can only fail. UI only: the commands and reads
were already refused.

## Account switch on sign-in

`src/lib/organization/account-switch.ts`: the magic-link confirm route, the OAuth callback and password
sign-in read who was signed in before the new session, then delete `crecy_active_organization` unless it
is the same account. A different account no longer inherits the previous one's workspace choice and its
"access was revoked" notice. Same-account sign-ins keep the choice (file 27 §5.A3 still never auto-swaps).

## Invite renters before move-in (20261219040000)

`invite_relationship_user` (the base overload the token and email overloads call) accepted scheduled
tenancies but also required the household membership to have started, so every renter of a future lease
got PROPERTY_SCOPE_DENIED right after "Invite your renters". It now also accepts a member of a scheduled
tenancy whose membership begins by possession, the same people `get_resident_move_in_checklist` serves.
Property scope, email and replay rules are unchanged. Test: `scripts/validate-future-renter-invite.mjs`.

## Friction fixes from the customer walkthroughs (20261219050000)

- **Messaging before move-in, under the landlord's name.** `sync_relationship_conversation` and
  `validate_conversation_participant` accept a member of a scheduled tenancy whose membership begins by
  possession, so a renter who accepts before move-in gets the "Resident support" conversation at once. A
  backfill opens it for renters who accepted earlier. `get_conversation_workspace()`,
  `get_relationship_conversation_workspace()` and `get_conversation_detail(uuid)` label the team with
  `organizations.display_name` instead of "Property management".
- **Check and cash payments hold what is not applied as credit.** `record_manual_payment` takes 0–100
  allocations whose total may be below the amount (`ALLOCATION_TOTAL_EXCEEDS_PAYMENT` above it) and accepts
  scheduled tenancies. The remainder is credited to 2010 on the payment journal, which names the payment in
  `unapplied_payment_id` (journal and payment are written in one statement because each references the
  other). `transition_unapplied_rent_cash`, `get_payment_detail`, the payment summary and the register no
  longer limit credit to online payments. `reverse_or_correct_payment` reverses DR 1100 (what is applied) +
  DR 2010 (credit still held), checks they add up to the amount (`PAYMENT_CASH_STATE_INVALID`), and refuses
  an allocation swap on a payment that ever held credit (`UNAPPLIED_CASH_CORRECTION_NOT_SUPPORTED`). The
  receipt counts both legs of a reversal. The record form uploads the check or receipt inline
  (`payment_evidence`, property parent) through `src/lib/documents/upload-client.ts`.
- **Close with the actual cost.** `transition_work_order('close')` stores `p_actual_cost_minor` when none is
  recorded (`ACTUAL_COST_ALREADY_RECORDED` otherwise). A cost above the owner threshold, or on a job that
  needed approval, must be covered by the approved round (`ACTUAL_COST_NEEDS_APPROVAL`); closing never
  opens a round. Technicians still cannot enter a cost.
- **No stale approval email.** Trigger `owner_approval_decided_cancel_email` cancels queued or failed
  `owner_approval_requested` jobs (`last_error='APPROVAL_DECIDED'`) when the request leaves `pending`.

Tests: `scripts/validate-friction-fixes.mjs`, plus close-with-cost rules in
`scripts/validate-maintenance-technician.mjs` and the email cancel in
`scripts/validate-request-photos-and-visit-mail.mjs`.

Screen-only fixes in the same change: home labels drop the "Unit" prefix for named spaces and the repeat
when a whole home is named like its property (`src/lib/format/home-label.ts`); resident contact copy no
longer mentions a leasing office; the completion photo is marked required up front; "Prepare lease"
continues to e-signing; agreement pages link to a preset upload in Documents with a way back;
"Resume pending setup" shows only when there is one; listings start from the setup's utilities and parking
notes; rental accounts are named after their owner; a sign-in network timeout returns 503 instead of
"Sign in with the invited email address".

## Standalone leases to renters without an account (20261219060000)

A lease sent from Lease signing (not from an application) used to accept only renters who already had a
verified Crecy account (`AGREEMENT_SIGNERS_UNAVAILABLE` otherwise). Application leases already invited
first-time renters through claim slots; standalone leases now use the same slots.

- **Issue.** `issue_rental_agreement` keeps its signature and replay hash. Each address resolves to one of:
  a verified account → lessee signer, as before; no verified account and at most one unconfirmed sign-up →
  a non-primary slot in `private.rental_agreement_signer_claims` with a hashed token, plus a
  `rental_agreement_signing_requested` email (key `rental-agreement-standalone-invite:<slot>`); more than one
  account → `AGREEMENT_SIGNERS_UNAVAILABLE`. The landlord's own address → `INVALID_AGREEMENT_PARTIES`. The
  audit `requiredCount` counts invited renters, and the response returns `invitationJobIds`, which the
  action sends at once (`scheduleCriticalRentalMail("job", id)`) instead of waiting for the 10-minute queue.
- **Slots bind to the agreement.** `rental_agreement_signer_claims_workspace_fk` (to application links) is
  replaced by `rental_agreement_signer_claims_agreement_workspace_fk` → `rental_agreements(organization_id,id)`.
- **Open and claim.** `begin_rental_application_signer_access` falls back to a non-primary slot on an
  agreement with no application link; `claim_rental_application_agreement` hands those to
  `private.claim_standalone_agreement_slot` (unit → agreement → slot locks; exact verified address, active
  profile, one account at that address, not the issuer). The claim route and page are unchanged.
- **Unchanged rules that now cover these slots.** Execution waits for every unclaimed slot
  (`sign_rental_agreement`); the summary's `requiredCount` includes them; void, decline and expiry cancel
  unsent invitations and email the invited renter (`rental_agreement_renter_closed`).
- **Owner view and resend.** `get_rental_agreement_invitation_delivery` returns `additional` for a standalone
  agreement to its issuing owner only; `resend_rental_agreement_signer_invitation` resends one slot through
  `private.resend_standalone_signer_invitation` (MFA, 5-minute cooldown, 3 resends, old link retired).
  The agreement page shows "Renters invited by email" with status and resend.

Tests: `scripts/validate-standalone-first-time-renters.mjs`.

## Recurring charges, late fees and the move-in gap (20261219070000)

| Command | Journal | Guards |
|---|---|---|
| `add_recurring_tenancy_charge` | none at creation; the generator posts each month 1100 DR / 4200 CR, `tenant_charge`, "{description} due {date}" | finance.manage on the property; workspace open; tenancy scheduled or active; type parking, pet_fee, utility, cleaning or other; first due today to a year out (never back-dated); at most ten active per tenancy |
| `end_recurring_tenancy_charge` | none: status `ended`, next run cleared; billed charges stay | finance.manage; never a rent schedule (`RENT_SCHEDULE_NOT_ENDABLE`) |
| `set_tenancy_late_fee_rule` | none | finance.manage; flat $1–$1,000 or 0.01–20% of the late rent charge; 0–30 grace days; staff confirm lease and local law; a changed rule applies to rent due from today |
| `assess_due_late_fees` (service_role, hourly from `/api/internal/cron/recurring-charges`) | one `late_fee` charge per late rent charge via `post_tenant_charge` (audited as the system), 1100 DR / 4200 CR, due today | the day after due date + grace days in the property's time zone; rent due on or after the rule took effect; charge row locked before its balance is read; skipped while an online payment for it is in flight; unique index `charges_one_late_fee_per_charge` |

* `generate_recurring_charges` is unchanged for rent; other schedules book to 4200 with their own description and memo.
* `get_operator_receivables_summary`, `get_resident_balance_summary` and `get_operator_receivable_page` add up every schedule due on the earliest date for "next due", skipping a schedule already past its own end.
* `get_operator_tenancy_ledger` adds `recurringCharges`, `lateFee` and `moveInGap` (move-in to the day before the first scheduled rent, inside one month, within 180 days, nothing billed for it yet); the page bills the gap through `post_tenancy_charge` at the actual-days-in-month rate.
* Residents hear about each monthly charge and each late fee through the existing `payment_charge_added` email.

## Staff profile photos (20261219080000)

| Step | Command / read | Guards |
|---|---|---|
| Upload | `create_document_upload_grant` with parent `organization_membership` and type `staff_profile_photo` → signed upload → `finalize_document` → malware scan | only the staff member themself, while their membership is active (`user_can_manage_document_parent`); zod: PNG or JPEG, 2 MB; the browser re-draws the photo as a 512px square JPEG so camera metadata (location) never leaves the device |
| Set or remove | `set_staff_profile_photo` → `organization_memberships.profile_photo_document_id` | self only; a workspace manager (`organization.manage`) may only remove; the document must be a staff photo this person uploaded for this membership, PNG/JPEG, not rejected by the scan; audit + outbox `staff.profile_photo_changed` |
| Read | `get_staff_photos` (any active staff: own photo state, colleagues with a clean photo); `get_resident_maintenance_detail.assignedStaff` (first name + last initial, never an email address, role, hasPhoto) | the file is released only once its scan is clean |
| Serve | `GET /api/v1/staff/{membershipId}/photo` → `get_staff_photo_file` → 5-minute signed URL | a colleague in the same workspace, or a resident with a repair request assigned to that staff member; one `STAFF_PHOTO_NOT_FOUND` for every refusal |

Staff messages to residents stay signed with the company name; photos are not added to messaging.

### Your own name (20261219090000)

`PUT /api/v1/settings/display-name` → `set_my_display_name(name, key)` → `profiles.display_name`. Any signed-in person, for their own account only; spaces collapsed, 1–80 characters, never an email address, no control characters; user-scoped idempotency (`SetMyDisplayName`); audit + outbox `profile.display_name_changed` only when the name actually changes. Residents see it as first name + last initial (`staff_public_name`). Before this, a name could only come from the sign-up form, so invited staff were listed by email.

## Web Push notifications (20261219100000)

A person turns push on per device from the notification preferences page (resident `/more/preferences`, staff `/settings/notifications`, owner `/owner/preferences`). The switch is hidden when the deployment has no VAPID keys.

- **Register:** browser `PushManager.subscribe` (VAPID public key from `POST /api/v1/push-subscriptions/status`) → `POST /api/v1/push-subscriptions` → `register_push_subscription(endpoint, p256dh, auth, origin, label, key)` → `private.push_subscriptions`. The origin comes from the request host (`originForRequestHost`), never the body. Endpoints must be a browser push service (`private.is_push_service_endpoint`, mirrored by `isPushServiceEndpoint`): FCM, Mozilla, Apple, WNS. One endpoint, one owner (re-registering reassigns it); at most ten active devices per person. The response sets the httpOnly `crecy-push-device` cookie.
- **Turn off / sign out:** `DELETE /api/v1/push-subscriptions` or `signOutAction` → `remove_push_subscription(endpoint | id, 'removed' | 'signed_out')`, caller's own devices only.
- **Queue:** trigger `notification_jobs_queue_push` copies every queued categorized email job (non-null `notification_template_category`) for a person with an active device into a `push` job with the same idempotency key and no credential-shaped payload keys. Access and security mail is never pushed. The existing claim applies the person's per-category Push preference.
- **Send:** `/api/internal/cron/notifications` → `runPushDispatch` (20 jobs, 5 at a time, 5 s per request) → `claim_notification_jobs_v2('push')` → `list_push_targets` → `renderNotification` (title = subject, body = preview line, link = the email's button) → `sendPush` (RFC 8291 aes128gcm + RFC 8292 VAPID on node:crypto, tested byte for byte against RFC 8291 Appendix A) → `record_push_result` (404/410 retires the device; five failures in a row retire it) → `complete_notification_attempt('web_push', Location)` or `fail_notification_attempt`.
- **Device:** `public/push-sw.js` shows the notification and opens or focuses its link. No fetch handler, no caching. Served unredirected on every recognized host.
- **Config:** `CRECY_VAPID_PUBLIC_KEY`, `CRECY_VAPID_PRIVATE_KEY`, `CRECY_VAPID_SUBJECT` (an https URL or mailto). Local development uses the production pair because it shares the live database.
- **Platform limits:** iPhone and iPad receive push only in a Home Screen web app (iOS 16.4+); the switch tells a Safari-tab visitor to add the app first. A permission denied in the browser can only be undone in its settings.

## Text messages (20261219110000)

- **Number:** `/more/preferences` and `/settings/notifications` show a phone section only when `CRECY_SMS_RELAY_URL`/`_SECRET` are set. `POST /api/v1/settings/phone` (number + consent box) has the server mint a 6-digit code (`start_phone_verification`, service_role only, 5/user/hour and 10/number/day, 10-minute expiry, only a hash stored) and text it. `POST /api/v1/settings/phone/confirm` calls `confirm_phone_verification` (5 tries; a wrong code spends one and persists). Success stores the number, `phone_verified_at` and the consent version `sms-consent-2026-12-19` with an audit row.
- **Queueing:** the trigger that queues push beside each email job (`private.queue_push_for_email_job`) also queues an `sms` job when the person is textable (verified, consented, not opted out, US/CA/MX mobile) and has the SMS box checked for that category. Access and security mail never texts. Push now also needs an explicit checked Push box; registering the first device checks all five Push boxes if none was checked.
- **Sending:** the notifications cron runs push and texts side by side after email (`runSmsDispatch`, 10 jobs, 4 s each). A person who stopped being textable between queueing and sending fails `NO_SMS_CONSENT` without retry. The relay gets the job id as its idempotency key.
- **Replies:** the relay forwards inbound texts to `/api/internal/sms/inbound`; STOP words set `sms_opted_out_at` for every profile on that number and START clears it (`record_sms_keyword`). A database error answers 503 so the relay retries.
- **Remove:** `remove_my_phone` clears the number and consent and unchecks every SMS and WhatsApp box.
- **Provider:** none is chosen. Production stays off until a real relay is configured; locally `scripts/sms-relay-dev.mjs` records texts to a file.

## After-hours repairs and on-call (20261219120000)

- **Report:** residents may choose "Emergency: can’t wait until morning" (table check, `submit_maintenance_request` and the zod schema all accept `emergency`). An emergency starts at official priority `emergency`; the team can lower it. Fire, gas, CO and danger stay "call 911 first" on the form.
- **Schedule:** `/app/maintenance/on-call`; `schedule_on_call_shift` / `cancel_on_call_shift` (`private.maintenance_on_call_shifts`, up to 14 days, starts within 120 days). A shift for one property needs maintenance.manage there; an all-properties shift needs it org-wide. The shift is what defines after hours.
- **Page:** trigger `route_emergency_repair_page` on `maintenance_request.submitted` (fires after `queue_operational_notifications`). A property shift beats an all-properties shift; the person must still be able to take requests at that property. The first on-call person becomes responsible (system audit, reason `on_call`). Nobody on call: the responsible person is paged; nobody at all: the property’s coordinators, managers and admins at once. Template `urgent_repair_page` has no category, so preferences cannot silence it; push and text go only to people with a device or a confirmed, consented number. Three pages per resident per day at most. A paging error is recorded as `maintenance_page.failed` and never blocks the report. Staff on call who file the emergency themselves count as having answered.
- **Answer and escalate:** "I’m on it" (`acknowledge_maintenance_page`) on the request page. The notifications cron calls `escalate_maintenance_pages(20)`: unanswered pages on requests still `new` after 20 minutes page the property’s coordinators, managers and admins who were not already paged, once.
