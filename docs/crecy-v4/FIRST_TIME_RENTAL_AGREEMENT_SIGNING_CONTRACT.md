# First-time renter signing

The operator starts from the verified application’s prepared lease. The owner
approves the current draft revision and the matching current clean PDF. If the
application has a private evidence packet, sending requires the current manual
review receipt. The envelope identifies the verified applicant, exact PDF
version and hash, approved term digest, approved currency, and the financially
responsible renters named on the draft. Every renter uses a distinct verified
address. Crecy sends a separate invitation to the verified application address
and to each named co-lessee who needs first-time access. A co-lessee with a
verified account receives an account-scoped notice.

The invitation’s fragment carries a random credential. Opening the page does
not consume it, create an account, or dispatch a second email. An explicit
continue request can send a rate-limited sign-in email to the expected address.
Crecy can create an unconfirmed authentication account for a first-time renter.
The second email returns to the exact agreement on Crecy Living and works in
a different browser. Its ten-minute credential is in the fragment and binds
the Supabase single-use sign-in token to the current invitation and agreement.
Opening the link displays a **Continue to agreement** button. Only selecting it
redeems the sign-in token and claims the agreement. An already verified,
matching account can claim directly.
A different account cannot claim or discover the agreement. The resulting
authority is the named agreement signer. Tenancy and workspace relationships
have separate workflows.

The landlord and each renter sign the same PDF. Every named renter counts as a
required party before claiming the invitation. The existing explicit review,
electronic-signature consent, and intent controls remain required. An identical
signature retry returns the exact original signing receipt. The invitation
worker tracks delivery independently of signature state.

The issuing workspace owner can explicitly resend an open invitation while
that renter still needs to sign. The owner selects the individual invitation
and confirms delivery to its original address. An authorized MFA
session is required. Each new request preserves the approved terms, PDF,
existing signatures, and original deadline. The previous invitation and any
unredeemed sign-in link it produced become invalid. The same submitted
operation replays the original send receipt. New requests are at least five
minutes apart, with up to three resends per invitation.

An open or executed application-linked envelope freezes approved terms and
its PDF. Void or expiration permits revision and a new signing request.
Filing an executed agreement selects the pinned version on the linked lease
draft. Applying the lease uses the existing tenancy activation permissions and
application conversion transaction. The applicant can continue to see the
executed receipt through the verified signer account after application
conversion. The signed download contains the original PDF, signature evidence
JSON, and SHA-256 checksums. The application entry also identifies whether the
tenancy is pending setup, scheduled, recorded, or closed.

Execution waits for every named signer. The envelope expiry cannot
extend into the entered occupancy start. Provider delivery, physical handover,
and resident portal invitations remain independently recorded.

Apply `20261123055219_applicant_agreement_claim_and_binding.sql` after the
private evidence migration. The joint first-time signer expand migration
`20261204020130_claim_joint_first_time_agreement_signers.sql` retains existing
primary invitation tokens and recovery receipts when converting them to
individual slots. After the updated operator application serves
the new issue command, apply the contract migration
`20261123060522_retire_unapproved_application_agreement_issue.sql`.

## Local browser verification

Use a disposable native Supabase stack with both migration sets applied. Build
the app with `NEXT_PUBLIC_SITE_URL=http://localhost:3237` and the stack's public
configuration. Set `CRECY_E2E_SUPABASE_ORIGIN` to the matching loopback API,
`CRECY_JOINT_AGREEMENT_DB_URL` to the disposable database, and
`CRECY_JOINT_AGREEMENT_MAILBOX` to a file in a private scratch directory.
The fixture uses the local `SUPABASE_SECRET_KEY`.

Run `pnpm exec playwright test --config=playwright.joint-agreement-local.config.ts`.
The fixture records the landlord signature and supplies the queued invitations.
Each renter then uses a separate browser session, a distinct captured sign-in
email, and real local Auth verification. The app captures mail locally and blocks
non-loopback sockets. The browser verifies the two exact claims, rejects the
wrong-account link, records both renter signatures, and opens the executed PDF
and signature record. [Browser spec](../../e2e-local/joint-agreement.spec.ts)
