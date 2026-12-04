# Governed portfolio export

4 December 2026 · Interactive export for workspace owners

An organization owner with a verified authenticator can request a portfolio ZIP from closure settings before or after an organization has closed. The request confirms the selected organization. It does not change workspace status or begin retention, deletion, or a data transfer to a third party.

## Snapshot and delivery

| Step | Authority and persistence | Evidence |
|---|---|---|
| Prepare | `POST /api/v1/portfolio-export` checks the selected workspace and authenticated owner. `prepare_portfolio_export` independently requires unscoped owner authority and AAL2. It reads all allowlisted datasets in one SQL statement and records the scoped export ID, snapshot digest, and pinned original version IDs in `audit.audit_events`. | A prepared snapshot receipt records an attempt to make the records available. It does not assert delivery. A 15-second per-owner workspace budget bounds repeated requests. |
| Assemble | The request process obtains short-lived Storage reads for the exact clean document versions using the authenticated caller. It verifies byte counts and SHA-256 before including each original. Only the private document bucket is eligible. | ZIP contains the database's exact `records.json`, a file and dataset count manifest, and `SHA256SUMS.txt`. File entry paths use version UUIDs and sanitized names. Original filenames are recorded in the manifest. |
| Deliver | `authorize_portfolio_export_download` rechecks the same owner, AAL2, recent exact export receipt, and current eligibility of each pinned original immediately before the ZIP is streamed to the requester. | Private, no-store response. Internal signed URLs remain server-side. Failed authority, size, or original integrity checks return an error with no partial archive. No duplicate archive is persisted. |

The archive includes organized records for entities, books, properties, buildings, units, leases, tenancies, households and their business contacts, ownership interests, payment and allocation summaries, receivables, charges, external deposit entries, ledger accounts and postings, document inventory, and scoped audit identifiers. Money is serialized in minor units as decimal strings. Full audit payloads, user account records, integration credentials, provider event bodies, unrestricted journal metadata, and private prospect evidence are outside this dataset. Quarantined, scanning, rejected, or deleted versions are inventory entries with no downloaded bytes.

The interactive path caps structured output at 10,000 records and 5 MiB. An archive can include up to 96 clean originals totaling 32 MiB. Owners can request records without originals. Larger portfolios require a separately implemented bounded, authenticated export job. Receipt bookkeeping is retained in the existing audit log, and the final download check expires after two minutes.

## Checks

`validatePortfolioExport` exercises AAL2, unscoped owner and selected workspace, historical closed access, original pinning and exclusion, sanitized rows, replay throttling, digest verification, scan-state recheck, and owner revocation in an isolated database. The route tests verify the ZIP and per-file checksums, data-only output, workspace switching, cross-origin submission, document verification failures and final authority change. Hosted object delivery and larger-workload certification require separately configured isolated environments.
