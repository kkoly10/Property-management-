# Operator document register

The register pages the selected workspace's documents by creation time and document ID. It counts the full permitted collection and the clean, pending and rejected views inside the same database read. The listing uses the latest version of each in-scope document. Listing photos and records without versions are outside these counts. [Register migration](../../supabase/migrations/20261204022440_page_operator_document_register.sql)

The existing property or organization-wide document permission determines which rows the operator can see and which delivery actions are available. The register returns filenames, version IDs, scan status and other display fields. The download link pins that exact version and the existing private download route checks its current scan and access state. The exact record link looks up the document by ID. The upload receipt links back to the new record from any register page.

A cursor belongs to its current view and authorized workspace. If its source row is unavailable or moves out of that view, the register offers to restart at the first page. The page and totals reflect current records at the time each page is read. [Register page](../../src/app/app/documents/page.tsx) · [Private download route](../../src/app/api/v1/documents/[documentId]/download/route.ts)

PostgreSQL 17.12 verified 1,202 property-scoped records across 25 pages on the 210-expand, seven-contract schema. The fixture checked stable ties, full totals, exact older version 1,040, changed-status and foreign property cursors, a property-scoped read-only operator, and rejection of a resident without a staff membership. The projection carries no private Storage paths. [Native fixture](../../scripts/validate-operator-document-register-postgres.mjs)

Deploy the expand migration before serving the register page. The existing upload, scan, download, recipient and delivery commands continue to supply the underlying records and enforce their own authority. [Delivery history](./OPERATOR_DOCUMENT_DELIVERY_STATUS.md)
