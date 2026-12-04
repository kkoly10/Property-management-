# Unapplied rent cash contract

An authoritative Stripe success records the amount received on the operator’s connected account. When any originally selected allocation can no longer be made in full, the confirmation posts the full payment to unapplied resident cash. The receipt shows the original amount received and the current unapplied amount. The historical receipt document, provider event and original journal remain linked to that payment.

| Operation | Ledger and eligibility |
| --- | --- |
| Confirm charge | Debit provider clearing (`1030`). Credit resident receivable (`1100`) when every originally authorized allocation remains available. Otherwise credit unapplied resident cash (`2010`). Amount held by another live payment remains reserved. |
| Apply cash | Debit `2010` and credit `1100` for explicit minor-unit allocations to open rent charges in the payment’s original organization, tenancy, receivable account, book and currency. Locks protect both the unapplied balance and the selected charges. |
| Reverse an application | Credit `2010` and debit `1100`. Link the corrective journal to the original application and reverse its exact allocation rows. A changed application or written-off charge needs a separate correction to its current state. |
| Refund, return or dispute withdrawal | Debit the available `2010` balance first, then debit `1100` only for the allocations reversed. Credit the original provider clearing account for the total withdrawn. |
| Dispute recovery | Debit the original provider clearing account. Credit `1100` for allocations actually restored to available charges. Credit `2010` for the remainder. |

The operator calls `POST /api/v1/payments/{paymentId}/unapplied-cash`. The server binds the selected workspace and the payment ID. It accepts `apply` with exact charge IDs and minor units, or `reverse` with the original application journal ID. Both actions require current property `finance.manage`, an open book, expected payment version, reason and operation key. The operation returns a journal ID and updated balance. A retry with the same key and identical request returns the original receipt. Existing audit and outbox records carry the committed action.

Cash classification and allocation are ledger operations. Stripe payout reconciliation continues against provider clearing, independently of unapplied cash. Existing unresolved conflicts can be replayed from authoritative provider events when available. The finance queue exposes the exact payment while an unapplied balance remains. Closing a workspace requires resolving that balance. Provider sandbox and bank settlement certification are separate release gates.
