# Professional accounting and autopay decisions

**Status** · Proposed for founder and accountant approval. The entries below are options to approve before adding commands. Rent uses the operator’s connected account. Owner remittances and vendor disbursements use external evidence.

## W6 management fees and vendor costs

| Option | Journal and dimensions | Owner effect and correction |
| --- | --- | --- |
| **A. Separately paid fixed fee, recommended first** | On verified receipt, debit the management company's operating cash or external receipt clearing and credit management fee income (`4100`) in the manager's book. Bind the organization, manager entity and book, currency, agreement version, property, payer and external receipt reference. | Show “fee paid separately” on the owner statement. The owner's amount due changes by zero. Reverse the exact entries for an external refund or an erroneous recording, with the booked reason and original transaction link. |
| **B. Fee withheld from an approved owner distribution** | In the owner's book, debit owner payable (`2100`) and credit the accountant-approved due-to-manager account. In a separate manager book, debit due from owner and credit `4100`. Bind the exact property, owner, books, statement series and contractual fee basis. Reconcile later external payment by debiting the owner's due-to-manager and crediting owner's cash. In the manager's book, debit cash and credit due from owner. | Either calculate gross owner payable and apply the withholding once, as in this example, or have the statement accrue the net amount and post a coordinated alternate journal. Choose one. A reversal after remittance may create owner receivable or require recovery and approval under the selected policy. |
| **C. Accrued fee payable separately** | When earned, debit fee receivable and credit `4100` in the manager's book. On verified receipt, debit manager cash or external receipt clearing and credit that same fee receivable. Add an owner-book expense/payable where the approved accounting model calls for both sides. | Report accrued, paid and outstanding separately. Agree on the period, basis and adjustment policy before recognition. When an owner already paid the fee, its payment cannot reduce the later owner distribution again. |

The current statement query subtracts property-book `4100` entries from net owner position. Option A needs explicit fee treatment and an informational projection authorized for the exact owner, property and accounting period. If separate books or that projection are unavailable, keep the fee in the external accounting system until approval. One $100 external fee paid on a $1,000 owner position must leave the owner position at $1,000. A withheld $100 fee must yield $900 once across the ledger, statement and remittance. Preserve statement snapshots and issue a new version for corrections. [Financial journal contracts](../crecy-v4/03_FINANCIAL_PAYMENT_API_EVENT_SECURITY_SPEC.md), [Owner calculation and snapshots](../../supabase/migrations/20260724022357_phase_7_owner_statements.sql)

An operator can record the reviewed evidence of an externally executed agreement for the named owner, property, book, and operating entity. Each revision pins the scoped clean PDF and digest. Recording, replacing or withdrawing that evidence preserves the owner calculation, statement hash and ledger. The commercial fee option remains a separate decision. [Management agreement evidence](./MANAGEMENT_AGREEMENT_EVIDENCE.md)

Reuse the approved work-order cost entry. It debits maintenance expense and credits accounts payable. Record a verified external vendor payment by debiting the original payable and crediting cash or clearing in the same book, carrying its exact vendor, invoice, property, approval and reference. Settlement leaves expense unchanged. Decide whether to support split invoices or partial settlement before adding either. [Work-order cost approval and posting](../../supabase/migrations/20261122145120_enforce_maintenance_cost_approval.sql)

## W2 payment exceptions and W2b autopay

- **Allocation and payout.** A confirmed direct charge debits Stripe clearing (`1030` in the executable migrations). Credit the valid allocation to resident receivable (`1100`). When an original allocation conflicts, the supported flow credits unapplied resident cash (`2010`) and records the amount received without marking any charge paid. Authorized operators can allocate or reverse this cash. Refunds and returns consume unapplied cash before reversing applied amounts. A dispute win restores whatever can be applied to the original charges and credits the remainder to unapplied cash. A payout reconciles gross provider clearing, fees and net cash. A signed failure after `paid` opens an exception and preserves the original journal. Require connected-account transactions and bank evidence before an authorized correction. Gate remittance on verified available cash.
- **First autopay model.** Start with opt-in, fixed-amount US ACH in a dedicated sandbox, subject to approval. Bind the verified payer, exact tenancy and connected merchant, currency, approved payment method and mandate reference, amount and ceiling, date and timezone, effective window, and consent version. Provide the authorization copy and a way to revoke. If the available balance is below the authorized amount, skip the run for the first model. Define lead time and notice requirements before any variable amount or second rail.
- **Dispatch and recovery.** Reserve and commit a stable cycle operation key under the same charge locks as interactive collection. Recheck the current mandate, tenancy, consent and balance before dispatch. Revocation or departure wins before durable dispatch. If the debit crossed that boundary, keep the attempt fenced and reconcile provider state. A return reopens only the amount actually reversed and grants no authorization for a new debit. Approve retry limits and resident communication separately. [Crecy journal and payment contracts](../crecy-v4/03_FINANCIAL_PAYMENT_API_EVENT_SECURITY_SPEC.md), [Unapplied rent cash](../crecy-v4/UNAPPLIED_RENT_CASH_CONTRACT.md), [Stripe ACH](https://docs.stripe.com/payments/ach-direct-debit), [CFPB Regulation E](https://www.consumerfinance.gov/rules-policy/regulations/1005/10/)

The existing online and manual paths now share the exact allocation check inside their transaction. PostgreSQL races verify that one payer can reserve an eligible charge and that an older snapshot cannot post around that reservation. The preflight gives a future mandate worker a verified allocation boundary. [Allocation prerequisite](./AUTOPAY_ALLOCATION_PREREQUISITE.md)

## Existing owner payables after a plan change

The operator can review and export a finalized owner statement after the workspace loses owner-feature access. Recording a payment already completed outside Crecy requires current owner and finance permissions for that property, MFA, the current statement version, an external payment reference, and the usual scanned evidence and ownership checks. Statement finalization keeps its existing entitlement. Settlement uses the existing payable and clearing accounts and the same accounting book lock as statement finalization. [Settlement migration](../../supabase/migrations/20261204021920_preserve_existing_owner_remittance_settlement.sql)

The PostgreSQL fixture exercised trial expiry, trial-to-Free selection, unpaid restriction and subscription cancellation. It verified the statement hash, one balanced journal per receipt, exact replay, and rejection for missing evidence scope, MFA, reference or current statement context. The same fixture checks that paid recovery leaves prior resident attempts unchanged. [Native billing fixture](../../scripts/validate-billing-continuity-postgres.mjs)

The connected Chromium fixture used application revision `18212ec18867fad0c2501288cd7fd0b4c3e99f11` with 189 migrations and seven contract migrations on disposable PostgreSQL 17.12. After a synthetic paid cancellation, the operator used the regular statement register, exported version 1, completed local authenticator verification, and recorded and replayed a $125.25 external remittance. The $550.00 statement and its SHA-256 stayed unchanged, the owner payable became $424.75, and a balanced journal debited 2100 and credited 1040. The fixture proved scoped staff and unrelated owners could not settle or obtain unauthorized CSV content. Exact-checkpoint CSV denial returned a generic 502, and the fixture used existing property evidence created through the canonical private storage and scan commands. No transfer or notification delivery ran. [Connected scenario](../../e2e-local/owner-settlement.spec.ts)

The follow-up connected run rebuilt that revision with the two targeted product fixes. The Documents form accepted the existing owner remittance evidence type only with a selected property. The private upload produced its exact SHA-256, stayed outside the settlement picker during quarantine, and became selectable after the local scan completed. Staff scoped to a different property could not create an upload grant, and another owner received the same 404 as a missing statement. The same run rechecked MFA, exact replay, the balanced journal, and the unchanged finalized statement. [Connected scenario](../../e2e-local/owner-settlement.spec.ts)

## Scaled first-cycle qualification

The 150-unit connected scenario passed on application revision
`4aed410640254d2f463832ecdfff003b14b69e12` with PostgreSQL 17.12, 197 expand and seven contract
migrations, and ordered SHA-256 `982334afdf64196e68d16c08c9ae510b9fca917ede798ee0d734fb3287fa05f4`.
It reused the native Pro fixture, uploaded the synthetic CSV to private local Storage, and
imported five properties, 150 active tenancies, and $2,500.00 in opening receivables. The recurring
worker generated 150 charges. The five finalized owner statements totaled $150,113.25 in rent.
Readback returned one exact imported tenancy for the linked resident's balance and one, two and two
statements for the three scoped owners. [Native fixture](../../scripts/validate-professional-portfolio-postgres.mjs)
· [Connected scenario](../../e2e-local/professional-first-cycle.spec.ts)

The browser showed one matched synthetic payout, recorded an earlier external $320.00 vendor
payment, finalized the selected owner statement, and recorded and replayed an earlier external
$400.00 owner payment. The owner and operator downloaded identical statement CSVs. The other owner
received a 404 for that statement. The property-scoped staff CSV excluded a synthetic $20.00
receipt in the neighboring property and an explicit foreign filter returned 403. One owner
remittance remained, the vendor payable was zero, operating clearing was $267.51, and every
journal balanced.

The follow-up T21 run used the same pinned product build and local schema. It passed in
Chromium in 24.2 seconds. After recording the independent owner remittance, the operator used
the ordinary maintenance detail to correct the exact $320.00 external vendor receipt, see the
payable reopen, and record a replacement reference. A password-only session showed the MFA
link back to that work order. The assigned property manager could read the receipt, and the
correction command denied that role. PostgreSQL verified that the reversal swapped the original
entries in the same book, property and unit. The original accrual, settlement and owner
remittance journals and the exact owner receipt were preserved. The finalized CSV was identical
before correction, with the vendor payable reopened, and after replacement. The native fixture
confirmed exact correction replay and matched the previous report after excluding its generated
property ID and elapsed timings. [Connected scenario](../../e2e-local/professional-first-cycle.spec.ts)

The $1,000.01 rent receipt, $12.50 processing fee and $987.51 payout came from two synthetic
provider events passed directly to the local SQL commands. The connected process used only its
loopback services. No funds moved and no notification delivery ran. Live bank
evidence, disbursable cash policy, management fee treatment and hosted provider certification
remain separate approval and verification work.

## Vendor payment history after corrections

The maintenance detail links to the complete paged history for the posted vendor payable. Each
receipt retains its original paid date, method, external reference and any correction reason.
The existing finance permissions govern that history for the exact workspace, work order, book,
vendor and cost. The correction form continues to use the current active payment on the
maintenance detail. [History migration](../../supabase/migrations/20261204022670_page_vendor_settlement_history.sql)

The native fixture read 30 synthetic receipts over five pages, including five outside the earlier
25-record summary. It reopened an older corrected receipt by its exact ID and denied a different
property, work order, workspace, and foreign cursor. Correcting the active receipt preserved its
original place in the history. Exact replay kept the correction and a replacement became the
active payment. The original owner statement stayed intact, every journal balanced, and no
provider was contacted. PostgreSQL 17.12 used 225 expand and seven contract migrations with
ordered SHA-256 `e0825881c51e4410343dcb50e25a9e5fd4a8414df3ae9babbc4f010b564bf903`.
[Native fixture](../../scripts/validate-vendor-settlement-history-postgres.mjs)

## Finalized owner statement history

Operators can open the finalized history for the selected owner, property, and accounting book.
The history includes superseded and zero-payable snapshots, and each row links to its original
CSV. The reader uses existing owner and finance authority and the historical settlement entitlement
fallback. Statement finalization, correction, and remittance stay in their existing operator actions.
[History migration](../../supabase/migrations/20261204022690_page_operator_finalized_owner_statements.sql)

The 227-migration PostgreSQL fixture traversed all four snapshots across two bounded pages.
Exact detail returned the original digests of superseded and zero-payable snapshots. Other owner, property, book,
workspace, and cursor scopes were refused. The historical Free read remained available, and a
suspended Free workspace was refused. Reading the list created no receipt, journal, audit, or
outbox row. [Native fixture](../../scripts/validate-owner-remittance-series-postgres.mjs)

Chromium at `e8b97c0` used the regular statement workspace during a synthetic plan restriction.
The superseded and zero-payable CSVs carried their original integrity digests. The reader refused
the different property and cursor. The existing flow returned through MFA and recorded and replayed
one $1,100 external fixture remittance with balanced journal entries. The original snapshots
stayed intact. [Connected case](../../e2e-local/owner-remittance-series.spec.ts)

## Approval and acceptance

| Decision owner | Record this decision |
| --- | --- |
| Founder and accountant | Choose A, B or C for the first fee. Name the books, owner and manager dimensions, recognition date, fee basis, rounding, required evidence, approvals, and post-remittance correction policy. Confirm when approved vendor costs become payable. |
| Accountant and payments owner | Define disbursable cash, cutoff, bank matching and paid-to-failed corrections. Approve partial allocation, unapplied cash, refund and return handling, and provider-to-book reconciliation. |
| Founder and payments/legal owners | Choose the first consent jurisdiction, rail and connected-account policy, then approve the authorization, notice, stop, revoke and retry rules. Approve sandbox verification separately from activation. |

Run a first-month proof with 150 units, five properties and three owners. Reconcile imported opening balances without offsetting unrelated accounts. Exercise an ownership change, partial collection, held or failed payout, late return, and approved vendor cost settled externally. Post fees through the authorized command, duplicate each money-sensitive delivery, finalize each owner snapshot and record an external remittance. Verify that debits equal credits within each book, owner allocation conserves minor units, fees reduce available distribution only under the approved policy, and later corrections retain the original journals and statements. Check that cross-owner and cross-property actions are denied. Reconcile against synthetic bank and Connect evidence before operational use.
