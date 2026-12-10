# Owner portal statement history

Owners can open older finalized statements through **Statements** in the portal or **View statement history** on the overview. The list shows the property, owner, reporting period, finalization date, version, currency, and finalized net position. Each row links to the existing exact statement, which offers its original CSV.

The page uses the owner portal’s existing active owner relationship and plan entitlement. An ended property interest does not remove authorized snapshots from that owner’s history. An eligible restricted plan keeps the same access. An inaccessible cursor returns an unavailable page with a link back to the first page. Ordering uses period end, finalization timestamp, and exact snapshot ID. [History migration](../../supabase/migrations/20261204022720_page_owner_portal_statement_history.sql)

The native and connected fixtures generate 23 snapshots through the existing accounting commands. Two zero-value statements have the same period and finalization timestamp on either side of the page boundary. The fixtures cover the original and corrected versions, a former property interest, an unrelated co-owner, and identical ledger state before and after the reads. The connected fixture uses the original CSV route to verify the older snapshot hash. [Native fixture](../../scripts/validate-owner-portal-statement-history-postgres.mjs) · [Connected fixture](../../e2e-local/owner-portal-statement-history.spec.ts)

The PostgreSQL 17.12 replay passed against the 229-migration checkpoint plus this migration, with seven contract migrations and ordered SHA-256 `8914dc49f56d5be0b2ffc65c4d1b86cefda64993de0724aa0b0531c149d55ac8`. It recovered every snapshot in pages of 20 and three and kept both historical position values and hashes. Read checks also covered eligible restricted plans, canceled plans, and revoked owner relationships. The disposable replay used a private Unix socket with TCP disabled. TypeScript, scoped ESLint, and ten focused unit tests passed.

Chromium passed at `962c712` on the disposable 232-migration build. The owner opened the history
from the normal portal, reached the second page and downloaded the original CSV for the older
version. The unrelated co-owner was denied, and the financial readback stayed unchanged.
[Connected verification](./CONNECTED_E2E_VERIFICATION_REPORT.md)
