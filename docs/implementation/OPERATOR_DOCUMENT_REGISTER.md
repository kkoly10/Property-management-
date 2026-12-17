# Operator document register

The register pages the selected workspace's documents by creation time and document ID. It counts the full permitted collection and the clean, pending and rejected views inside the same database read. The listing uses the latest version of each in-scope document. Listing photos and records without versions are outside these counts. [Register migration](../../supabase/migrations/20261204022440_page_operator_document_register.sql)

The existing property or organization-wide document permission determines which rows the operator can see and which delivery actions are available. The register returns filenames, version IDs, scan status and other display fields. The download link pins that exact version and the existing private download route checks its current scan and access state. The exact record link looks up the document by ID. The upload receipt links back to the new record from any register page.

A cursor belongs to its current view and authorized workspace. If its source row is unavailable or moves out of that view, the register offers to restart at the first page. The page and totals reflect current records at the time each page is read. [Register page](../../src/app/app/documents/page.tsx) · [Private download route](../../src/app/api/v1/documents/[documentId]/download/route.ts)

PostgreSQL 17.12 verified 1,202 property-scoped records across 25 pages on the 210-expand, seven-contract schema. The fixture checked stable ties, full totals, exact older version 1,040, changed-status and foreign property cursors, a property-scoped read-only operator, and rejection of a resident without a staff membership. The projection carries no private Storage paths. [Native fixture](../../scripts/validate-operator-document-register-postgres.mjs)

Deploy the expand migration before serving the register page. The existing upload, scan, download, recipient and delivery commands continue to supply the underlying records and enforce their own authority. [Delivery history](./OPERATOR_DOCUMENT_DELIVERY_STATUS.md)

## Import source selection

The import start page has its own organization-wide source selector. It pages only documents with a clean tabular version the importer can read. The selector shows the latest version that meets those criteria. A pending, rejected or non-tabular revision can coexist with an older eligible spreadsheet. The exact source link identifies the document. The create command resolves the current eligible version when it starts the job and pins that version for validation, commit and download. [Source selector migration](../../supabase/migrations/20261204022460_page_operator_import_sources.sql) · [Import start page](../../src/app/app/imports/new/page.tsx)

The 211-expand native fixture replayed 1,200 documents with matching timestamps and 1,044 versions on the older source. It reached all 58 eligible records in three pages and opened exact clean version 1,041. The authenticated database role used existing document and version policies. A foreign document, wrong selected workspace, property-scoped user, resident and stale cursor were refused or excluded according to their scope. [Native source fixture](../../scripts/validate-operator-import-source-postgres.mjs)

Connected Chromium on `d8691fa` verified that the Spanish source selector cleared an unavailable link, reopened the selected source by exact document ID, and preserved the original CSV download after a later clean version. The validated batch committed one property and two units to the CAD book. [Connected professional import](../../e2e-local/professional-first-use.spec.ts)
