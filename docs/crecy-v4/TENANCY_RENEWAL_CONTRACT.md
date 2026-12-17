# Same-tenancy fixed-term renewal

Use this flow for an operator-uploaded signed renewal that extends a finite lease
for the same household with the same rent, currency, and billing cadence. The
next term begins the day after the recorded lease end. The operator supplies the
new end date, confirms the first charge shown from the existing cadence, selects
the clean PDF version, and confirms the signed renewal reflects these terms.

The property-scoped read accepts `lease.read` or `lease.manage`. Scheduling and
transition require property-scoped `lease.manage`, `finance.manage`, and
`documents.manage`. The active workspace and exact tenancy are explicit.
The current lease, document, unit, accounting book and receivable account are
checked at scheduling and again when recording the effective term.

Scheduling reserves the contiguous range under the same unit lock and overlapping
possession constraint used for independent tenancies. It changes the tenancy's
operational reservation end. The existing signed lease, rent schedule, resident
access, and posted accounts continue as recorded. The pending PDF stays reserved
for this renewal. Canceling a pending renewal releases the extension and PDF.
Physical handback closes the tenancy and prevents applying a pending renewal.

On or after the property-local start, an authorized operator applies the
renewal while the same household is still active. For recurring rent, the first
charge date must still be current or future. The transition inserts a new lease
linked to the previous lease, adds its rent schedule on the existing receivable
account, and makes the exact signed PDF available through the existing tenancy
access. Both signed terms, earlier charge schedules, parties, and journals
remain in history. The recurring worker posts future charges through its usual
schedule. The renewal transition itself creates no charge, opening balance,
payment, journal, or provider action.

## Record an externally signed rent change

The verified workspace owner can record a different positive rent amount from
an externally executed fixed-term renewal. This path requires MFA and the same
lease, finance, and document management permissions. The owner reviews the
current clean renewal PDF and expressly confirms the entered amount and dates.
The prior signed lease must already have an exact clean PDF pin.

The new term must begin on the existing billing cadence’s next due date. Its
start must be in the future at scheduling, and the owner records the transition
on that date in the property's local time. The same household, responsible
parties, currency, and cadence carry forward. Approval records the exact prior
term and billing anchor, new amount and dates, and SHA-256 of the pinned renewal
PDF. Apply and cancel require that approval revision. Changed evidence, a
changed roster, or a conflicting future rent charge stops the transition.

Applying the approved change starts a new schedule at the signed amount.
Original due dates, charges, receivables, payment attempts, allocations, and
journals remain associated with their recorded terms. A missed effective date
requires a newly approved workflow. Changed cadence, currency, household or
liability, open-ended conversion, proration, retroactive charges, and legal
notices require separate approval. Native signing envelopes still use their
existing tenancy filing constraints.

Apply the forward-only migration before serving the updated renewal routes.
Each accepted transition emits an audit and outbox event. Existing same-rate
requests and receipts retain their established contract. [Rent-only migration](../../supabase/migrations/20261204020900_record_signed_rent_only_renewal.sql) [Native finance fixture](../../scripts/validate-effective-term-finance-postgres.mjs)

## Local browser qualification

On a disposable Supabase stack with TOTP enabled, apply the expand and contract
migrations, then build the connected application with `pnpm build`. Point
`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and
`SUPABASE_SECRET_KEY` at that stack. Set `CRECY_E2E_SUPABASE_ORIGIN` to the
loopback API origin and `CRECY_SIGNED_RENEWAL_E2E_DB_URL` to the loopback PostgreSQL
connection. Use `NEXT_PUBLIC_SITE_URL=http://localhost:3238` for the build and
run `pnpm exec playwright test --config=playwright.signed-rent-renewal-local.config.ts`.

The test signs a synthetic owner into a real local Auth session, enrolls an
authenticator, and verifies that the renewal opens after MFA. It uploads
fixture PDFs to local Storage and records a synthetic clean scan result before
the owner reviews the exact renewal version. Changing only the fixture property's
time zone advances its local calendar to the signed effective date. The test
verifies both transition receipts, an earlier charge and a catch-up charge at
$1,250 each, and the first $1,375 charge on the original receivable. It records a small JSON
result in the Playwright output directory. [Browser fixture](../../e2e-local/signed-rent-renewal.spec.ts)
