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
| `maintenance_request.submitted` (+ `notification.requested maintenance_request_submitted_operator`) | ❌ | the person responsible for the property | email the assignee |
| (no event) request assignment | ❌ no assignee exists | assignee | add assignee + `maintenance_request.assigned` |
| `work_order.created / completed`, `maintenance_request.closed_without_work_order` | ❌ | the resident who reported it | email the resident |
| `work_order.assigned` (vendor) | ❌ | vendor | later (vendor portal) |
| `owner_approval.requested` | ❌ | owner | email the owner |
| `owner_statement.finalized` (+ `notification.requested owner_statement_finalized`) | ❌ | owner | email the owner |
| `owner_remittance.recorded` (+ `notification.requested owner_remittance_recorded`) | ❌ | owner | email the owner |
| `charge.posted` (rent due today) | ❌ | residents | email "rent due" |
| `charge.posted` (late fee, utility, damage… from `post_tenancy_charge`) | ✅ `payment_charge_added` (20261218100000) | residents | — |
| `charge.voided`, `tenancy.rent_changed` | audit + outbox only | — | no email by design: a void lowers what is owed, and a rent change is not legal notice (the operator serves that) |
| (no event) rent still unpaid after the due date | ❌ | residents | daily overdue reminder |
| `receipt.generated` | ❌ (receipt visible in app) | payer | email the receipt link |
| `payment.failed` (bank return / async failure) | ❌ | payer, staff | email the payer |
| `payment.succeeded`, `payment.allocated`, `settlement.*`, `reconciliation*`, `payment_connection.*` | — | — | — |
| `tenancy.*`, `lease.*`, `unit.*`, `property.*`, `owner.*`, `vendor.*`, `import.*`, `organization*`, `billing.*`, `support.*`, `privacy_request.*`, `condition_inspection.*`, `operational_follow_up.*` | — (audit trail) | — | — |

## 5. Not a pipeline yet

* SMS, WhatsApp and push: the channel values exist; nothing sends them.
* Overdue rent: nothing looks at unpaid charges after they post.
* Deposit return deadline: nothing counts down after move-out.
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
