# Owner portal distribution history

Owners can open **Distributions** from the portal navigation or **Distribution history** from the overview. The history shows the paid date, amount, currency, property, public receipt reference, and any external reference for remittances recorded as paid outside Crecy. A linked statement opens the exact original snapshot and its existing CSV. An older receipt without a statement stays visible with its recorded details.

The read uses the existing active owner-entity relationship and historical `portal.owner.standard` entitlement, including for former property interests. Each page uses paid date, recording timestamp, and remittance ID in descending order, with twenty rows per page and an explicit reset for an inaccessible cursor. [Migration](../../supabase/migrations/20261210194038_page_owner_portal_remittance_history.sql)

The PostgreSQL 17.12 fixture posted 24 remittances with identical dates and timestamps and one earlier receipt without a statement on the 240-expand, seven-contract baseline. Applying the migration recovered all 25 in pages of 20 and five, and the original snapshot retained its SHA-256. The fixture checks the continuation index, restricted-plan continuity, canceled-plan and revoked-owner denial, and same-property co-owner isolation. Before and after readbacks match for remittances, statements, journals, entries, audit counts, and outbox counts. The replay used an isolated Unix socket and removed its database afterward. The resulting 241-expand, seven-contract migration digest was `d45d88462c422a0c70bb4b8d6cd189068f0f5acc025d3735b34c99bed41cc304`. [Native fixture](../../scripts/validate-owner-portal-remittance-history-postgres.mjs)

Eleven focused unit tests, TypeScript, scoped ESLint, and the migration checker passed.
Connected Chromium on `9f6e445` reopened the exact $125.25 remittance and the original
statement under restricted and recovered billing. The other owner on the property received
an empty history, with no access to the external reference. The billing transitions used
synthetic inbox entries on disposable PostgreSQL.
[Connected case](../../e2e-local/owner-settlement.spec.ts)

The standalone Chromium sweep covered the new page at 390px. The active Cloud preview returned
the owner history and offered a clear restart after an invalid cursor.
[Mobile browser case](../../e2e/mobile.spec.ts)

Exact integrated commit `9f6e445` reran the fixture. The 241-expansion baseline included resident
maintenance scheduling, and the owner history migration advanced the disposable database to 242
expansions and seven contracts. The 20-and-five readback, exact original statement, same-property
scope checks, historical access under restricted billing and matching ledger readbacks all passed.
[Native fixture](../../scripts/validate-owner-portal-remittance-history-postgres.mjs)
