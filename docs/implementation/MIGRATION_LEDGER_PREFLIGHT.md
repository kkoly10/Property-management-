# Migration ledger preflight

Reconcile the migration ledger against the checkout and schema phase named in the release record. Begin with an empty alias list and leave retained-entry reviews unset. An agent or release reviewer can prepare the local files without a database connection to the target. The comparator reads JSON, checks SQL file hashes in the checkout, and prints its findings.

## Prepare the release phase

Specify the last expected expand version and last expected contract version. Each selects an inclusive prefix of its own migration directory. Use `null` when that phase expects zero migrations from a directory. The following example selects the expanded schema at `40eb760` before any contracts. Use the expected contract cutoff for the stage under review.

```json
{
  "phase": { "expandThrough": "20261204022000", "contractThrough": null },
  "aliases": []
}
```

Save the plan as `review-plan.json` and use PostgreSQL 17 to replay the selected files on a disposable cluster. Capture the comparison SQL from the same checkout.

```sh
node scripts/schema-inventory.mjs --at review-plan.json > expected-catalog.json
node scripts/reconcile-migration-ledger.mjs --sql > observe-migration-ledger.sql
```

An authorized reviewer runs the emitted read-only query in the nominated environment and saves its single JSON value as `observed.json`. One statement captures the ledger and catalog together. The ledger reports exact recorded versions, names, and hashes of stored statement arrays when available. The capture contains catalog metadata and fingerprints without statement bodies or tenant data. Preserve the environment and release identity alongside the capture. [Catalog inventory](./SCHEMA_INVENTORY_PREFLIGHT.md)

Strict release verification with `canonicalStatements` requires both catalog captures in version 2.
Archived version 1 captures remain comparable for the historical structural check. Capture both
catalogs again to review view definitions and function ownership for a strict release.

At `19027c9`, all 19 ledger tests passed, including a disposable PostgreSQL 17.12 capture on
251 expand migrations. The test paired a reviewed synthetic alias with its exact statements
digest, confirmed the result contained no statement body, and rejected a changed catalog.
The sealed test manifest has SHA-256
`b6d54341a1d5579aaee4db11e345f7c3b37729e5b0c57ba5dff8e4b14597598a`.

The current CLI regression verifies the same JSON result and nonzero drift exit
when the checkout is opened through a symlink. The catalog, ledger and runtime
heartbeat commands all passed this comparison. The earlier CLI could exit
successfully from a linked checkout before running the comparison.
[CLI regression](../../scripts/release-evidence-cli.test.mjs)

## December 14 hosted recheck

A single read-only PostgreSQL snapshot at 07:28 UTC matched the December 10
ledger and v2 catalog fingerprints exactly. It recorded 179 migration rows
and 438 scoped routines. The current statement counts showed 171 rows with a
nonblank statement, five null arrays and three empty arrays. The verified
previous bytes and current per-row counts reproduced the new aggregate digest.

Both hosted document buckets were private and matched the locally restored
280-migration candidate's size limits and MIME settings. The snapshot recorded
the owners, RLS flags and table grants for both managed Storage relations.
An independently reopened managed Cloud archive matched both hosted tuples
over a private PostgreSQL socket. The comparison seal is
`e18178f73a0fa89efe3bc2e0ddd741ba150bde804859a319701682d5236c22aa`.
The release review still needs to record the approved expectation. The comparison
against the deployed baseline phase still reports one missing canonical
identity and 53 unexpected identities, with zero approved aliases. The
unchanged catalog preserves the previous result of 15 routine body
differences after normalization.

The capture, exact query and comparator result have manifest SHA-256
`e2e1087edd9b1b1b162974fe4ff46fecc25659be52e36b63b749093ce2462660`.

A follow-up read returned only byte counts and digests for the 19 previously
unmatched retained statements and one representative of the shared digest.
Eleven retained hashes matched their exact Git source with one final LF
removed, including the recorded singleton array digest. Eight retained
sources still need original evidence. The common singleton used by 63 ledger
rows was 49 bytes. Its length differed from all 63 corresponding canonical
source files and their tested representations. The 11 exact matches support
review of the retained statements. Their canonical companions and release
decisions still need separate evidence.

The singleton comparison and exact Git witnesses have manifest SHA-256
`f101d051346f0b113f087396540e2536fc5df579d1b0f1d7cbca24e16528dea8`.
An offline search compared all 321 reachable Git SQL blobs, including tested
line-ending and trailing-whitespace representations. None matched the eight
remaining hashes or the 49-byte shared statement. The search manifest is
`1a10a6bb5950914c9276433b009344c1d161d3a5d87a531c4dd6bbb7885f874e`.

## Review exceptions

Investigate unexpected historical entries with the release reviewer. Approval for a logical alias must cover the precise recorded row, the precise repository migration, and their equivalence at the staged catalog breakpoint. Record the approval and its evidence reference in the plan. The example hashes and identities below are synthetic.

```json
{
  "observed": {
    "version": "20000101000000",
    "name": "example_historical_name",
    "statementsSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  },
  "canonical": {
    "version": "20000102000000",
    "name": "example_repository_name",
    "sqlSha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  },
  "reviewEvidence": "reference to the signed-off staged review and artifacts"
}
```

Copy the recorded statement digest from the reviewed observation. A stored `null` needs explicit review of the available historical evidence. Hash the canonical SQL file as UTF-8 with LF line endings. Each alias maps one observed identity to one canonical migration in the selected phase. A same-name or close-timestamp entry still needs explicit review. Keep the existing ledger entries and file versions while discrepancies are being investigated. [Forward migration ordering](../../supabase/migrations-contract/README.md)

```sh
node scripts/reconcile-migration-ledger.mjs review-plan.json expected-catalog.json observed.json
```

| Exit | Result |
| --- | --- |
| `0` | Every expected migration has one exact identity or reviewed alias. The staged catalog and any requested statement or Storage settings checks pass. |
| `1` | The report identifies divergence, including an unknown or missing ledger row, duplicate coverage, changed historical statements, an unused approval, or differences in requested Storage settings and table access. |
| `2` | A file or approval is invalid, or the staged catalog fingerprint does not match the phase and checkout. |

The comparator trusts the operator-supplied review record and capture. Catalog equivalence covers the inventory's scoped definitions and grants. Historical data changes, complete execution order, and deployment or approval authenticity require separate evidence. A matching result supports review of the stage. Migration deployment, repair, contract timing, restore, and worker cutover use their own release procedures. [Restore rehearsal](./RESTORE_RUNBOOK.md) · [Worker cutover](./RUNTIME_WORKER_RECOVERY.md)

## Check private Storage bucket settings

Add a `storageBuckets` array to the review plan with one entry per private bucket established by the reviewed expand phase. Each entry carries `id`, `public: false`, `fileSizeLimit` in bytes, and the full `allowedMimeTypes` array. A phase that establishes neither bucket uses `[]`. Use the reviewed local replay or the defining migrations for the expected settings. The current byte limits are `26214400` for `private-documents` and `8388608` for `private-rental-evidence`. [Document bucket](../../supabase/migrations/20260720113426_phase_2_document_ingestion.sql) · [XLSX allowlist](../../supabase/migrations/20260729120000_phase_3_xlsx_source_documents.sql) · [Rental evidence bucket](../../supabase/migrations/20261123055139_rental_application_private_evidence.sql)

```sh
node scripts/reconcile-migration-ledger.mjs --sql-with-storage-buckets > observe-migration-ledger.sql
```

This read-only query captures the settings of the two named buckets alongside the ledger and v2 catalog in one snapshot. Run the usual comparison against that observation. `storageBuckets` reports missing captures, missing and unexpected buckets, and changed fields. Absent or null observed values and changed settings fail the comparison. MIME order is immaterial. The requested Storage check contributes to the CLI exit status and to `matchesStrictRelease` when statement review is enabled. `matchesStage` continues to describe ledger and catalog structure.

## Capture recorded statement counts

The optional counts query records `statementCount` and
`nonBlankStatementCount` for every ledger row in the same snapshot as its
digest and the v2 catalog. An SQL `NULL` array reports two null counts. An
empty array reports two zeros. Arrays containing null, empty or whitespace-only
elements have a nonblank count lower than their total. The query returns the
two counts and the existing aggregate digest for each row.

```sh
node scripts/reconcile-migration-ledger.mjs --sql-with-statement-counts > observe-migration-ledger.sql
node scripts/reconcile-migration-ledger.mjs --sql-with-storage-buckets-and-statement-counts > observe-migration-ledger.sql
```

Use the second command when the release needs Storage bucket settings and
statement counts from the same observation. The comparator requires both
counts for every row when the capture supplies counts. It rejects invalid
counts and any disagreement with the known SQL `NULL` or empty array. Strict
review treats a zero nonblank count as missing statement evidence. The two
existing capture commands and historical observations remain supported. Owner
review still binds the stored digest to independently verified applied SQL.

## Check managed Storage table access

Use the following read-only command to capture the owner, RLS enable and force
flags, and table privileges of `storage.buckets` and `storage.objects`. It
captures these facts in the snapshot with the ledger, statement counts, v2
catalog and private bucket settings.

```sh
node scripts/reconcile-migration-ledger.mjs --sql-with-storage-access > observe-migration-ledger.sql
```

Add `storageRelations` to the review plan with a separately reviewed row for
each table. Each row carries `identity`, `owner`, `rowLevelSecurity`,
`forceRowLevelSecurity` and `grants`. The grants object contains unique table
privilege names for `anon`, `authenticated`, `service_role` and `PUBLIC`.
The three API-role arrays report effective grants. The `PUBLIC` array reports
grants to PostgreSQL's implicit public role. Grant order is immaterial.

The sample review below uses synthetic values. Copy the expected owners,
flags and grants from the independently reviewed stage.

```json
{
  "storageRelations": [
    {
      "identity": "storage.buckets",
      "owner": "synthetic_storage_owner",
      "rowLevelSecurity": true,
      "forceRowLevelSecurity": false,
      "grants": { "anon": [], "authenticated": ["SELECT"], "service_role": ["SELECT"], "PUBLIC": [] }
    },
    {
      "identity": "storage.objects",
      "owner": "synthetic_storage_owner",
      "rowLevelSecurity": true,
      "forceRowLevelSecurity": false,
      "grants": { "anon": [], "authenticated": ["SELECT", "INSERT"], "service_role": ["SELECT"], "PUBLIC": [] }
    }
  ]
}
```

A requested missing or mismatched tuple fails the CLI comparison and strict
release review. The report identifies the changed flag, owner or role.
Existing observations remain compatible with review plans that omit this
check. The v2 policy predicates and private bucket settings have their own checks.

## Check reviewed statement integrity

Add `canonicalStatements` to the review plan to require an independently reviewed statement digest for every migration that matches by exact identity. Use the same command. This example adds one reviewed migration with synthetic values.

```json
{
  "canonicalStatements": [
    {
      "version": "20000102000000",
      "name": "example_repository_name",
      "sqlSha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "statementsSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "reviewEvidence": "reference to the independently reviewed statement evidence"
    }
  ]
}
```

`sqlSha256` binds the review to the current migration file with LF line endings. `statementsSha256` binds it to the reviewed PostgreSQL ledger statement array representation. Record both values and retain the evidence linking them. A known hash for another statement-array representation requires its own review.

`matchesStage` continues to report catalog and ledger structure. With `canonicalStatements` present, `matchesStrictRelease` also requires every canonical row to have its independently reviewed digest and every accepted alias to have a recorded statement array with entries. The report identifies missing, changed, unreviewed or unused canonical evidence and aliases without recorded statements. An empty `canonicalStatements` review list requests the same check. A SQL `NULL` or the exact digest of PostgreSQL's `[]` counts as missing statement evidence for strict verification. A strict discrepancy exits with status `1`. A malformed or conflicting evidence record exits with status `2`.

The strict result applies to migration statement integrity and the scoped catalog at the reviewed phase. The same-snapshot capture, trusted evidence and release approval remain required.

## Review retained historical entries

A ledger can contain a historical row alongside the exact canonical row for the same migration. After reviewing that historical row and its staged effects, add it to `retainedEntries` with separate evidence. Use the recorded name, either the bare canonical name or the exact canonical filename stem `<canonical-version>_<canonical-name>` without `.sql`. The historical version must be distinct and absent from the checkout, including pending migrations. One historical version can appear in only one alias or retained-entry review. The following values are synthetic.

```json
{
  "retainedEntries": [
    {
      "observed": {
        "version": "20000101000000",
        "name": "example_repository_name",
        "statementsSha256": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
      },
      "canonical": {
        "version": "20000102000000",
        "name": "example_repository_name",
        "sqlSha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
      },
      "reviewEvidence": "reference to the signed-off review of the separate historical row"
    }
  ]
}
```

Include the canonical row's independently reviewed digest in `canonicalStatements` and capture both catalogs in version 2. Only the exact canonical row in the same observation can serve as the witness, and its recorded digest must match the review. Both the retained row and its canonical witness need recorded statement arrays with entries. The report counts retained rows separately. Equal statement hashes are allowed for separately reviewed identities. The report lists verified retained entries and flags altered or absent historical statements, unused reviews and missing or unverified canonical witnesses. The strict release result still requires an exact catalog match and complete canonical and alias evidence.

## Local regression

```sh
node --test scripts/reconcile-migration-ledger.test.mjs
CRECY_TEST_MIGRATION_LEDGER_NATIVE=1 node --test scripts/reconcile-migration-ledger.test.mjs
```

The native regression uses the disposable PostgreSQL helper. It stages the full expand prefix and captures synthetic ledger history with the exact catalog. It checks that a reviewed alias matches and a later catalog change causes divergence. Set `CRECY_TEST_POSTGRES_BIN` when the PostgreSQL 17 binaries are outside `PATH`.

On checkpoint `40eb760`, all seven tests passed using PostgreSQL 17.12. The 191-expand stage replayed with ordered SHA-256 `027d493ca8797e7aed8dcb2d826edbd9e7c3be909be0476ddc532c5d8228ad9c`. The `--at` CLI also replayed that expand prefix and the five contracts through `20261122144145`. The full catalog regression replayed 191 expand and seven contract files with the existing ordered fingerprint and detected grant, function and Storage policy drift. All observations came from disposable local databases.

All seven tests passed again at `4aed410` against the 197-expand phase. The native regression accepted an explicitly recorded synthetic alias at the expected catalog and detected a later catalog change. [Native regression](../../scripts/reconcile-migration-ledger.test.mjs)

Nine offline tests passed for the optional statement integrity check. They verify that an exact version and name with a changed or missing digest can match the catalog and ledger structure while failing strict release verification. They also cover unused reviews, missing alias statements and the CLI exit codes. The run used synthetic inputs and skipped native PostgreSQL. [Offline tests](../../scripts/reconcile-migration-ledger.test.mjs)

All 15 tests passed with PostgreSQL 17.12, including the existing native replay of 239 expand migrations and the synthetic retained-entry cases. The new cases cover missing reviews, repeated statement bytes at distinct identities, canonical and historical drift, duplicate rows, alias conflicts, version 1 rejection in strict mode and version 2 catalog drift. [Retained-entry tests](../../scripts/reconcile-migration-ledger.test.mjs)

## Hosted baseline observed on December 10, 2026

The five application hosts in the brief and the additional `www.crecyos.com` alias resolved to
READY deployment `dpl_92V2hLadcfoQsN9kMrmEf5Xz6Zvm` at `2255ceed20aac4144c3421201d1a846dc7266419`.
The deployment alias inventory included marketing `crecyos.com`, operator `app.crecyos.com`,
listings `rent.crecyos.com`, resident `crecyliving.com`, and owner `owner.crecyos.com`. The
active Supabase project recorded 179 ledger entries. The five contract versions cited in the
December brief remain absent from that ledger. Hosted authenticated journeys remain open.
[Vercel deployment](https://vercel.com/dashboard/deployments/dpl_92V2hLadcfoQsN9kMrmEf5Xz6Zvm) · [Supabase project](https://supabase.com/dashboard/project/tbivpbbejttacfcqeqia)

The ledger records `phase_6_vendor_management` at `20260918023819` with stored statement-array
SHA-256 `2de00c73be3d6c84c9b11fe7dd7fc8fd85e0b5a4968c4504889fe87b165b6ae7`. The repository records
`20260918090000` with SQL SHA-256 `e2f5d68eb32d271bbf17882dcd4cdad6b208c50eef7f6fe7340eda5782a85939`.
Disposable PostgreSQL 17.12 encoded the canonical SQL in a one-element statement array and
reproduced the recorded hosted digest. Decoding recovered the exact checked-in bytes, which match
at both `2255ceed` and `d0207a9`. Applying each representation to a copy of the same local
predecessor produced identical scoped catalogs at the 70th expand migration. The deployed source
contains 125 expand and seven contract files. Its hosted ledger has 179 entries, so phase
reconciliation needs the full ledger and catalog from the same snapshot and a reviewed alias
decision.
[Repository migration](../../supabase/migrations/20260918090000_phase_6_vendor_management.sql)

## Full hosted catalog and ledger capture — December 10, 2026

The read-only v2 capture observed PostgreSQL 17.6, 179 migration rows and 438 functions.
Every bounded response carried the full ledger and catalog fingerprints. Both matched across
the capture window, and the reassembled PostgreSQL JSON matched both hashes byte for byte.
The Cloud evidence manifest has SHA-256
`ff22619ad014ff68a689c7143b904073b5d80fd2e05f9442d247488321ba1127`.

The local replay used previously verified deployed source `2255ceed` through
`20261123130632`, with the two older contracts through `20260918130000`. The stage check
reported one missing canonical row and 53 unexpected recorded identities. The vendor difference
above accounts for the missing identity. Of the 53 unexpected rows, 34 recorded hashes match a
canonical SQL file encoded as one statement. Fifty-two unexpected identities share migration
names with exact canonical identities that are already present in the ledger. Their stored digests
differ from the corresponding exact entries. The remaining statement representations and all
historical identity decisions require review. The comparison used an empty approved alias list.

The only catalog differences were 226 function-definition hashes. The recorded owners,
API execution grants, security modes, view definitions, relation columns and grants, indexes, constraints, triggers
and Storage policies matched. Comparing additional body and attribute digests identified 211 bodies
that matched after line-ending and outer-whitespace normalization. Fifteen still differed after
normalization. Normalized comparison is a triage step. Review exact definitions and staged command
behavior before approving the phase or an alias.
[Catalog inventory](./SCHEMA_INVENTORY_PREFLIGHT.md) · [Supabase project](https://supabase.com/dashboard/project/tbivpbbejttacfcqeqia)

### Routine body differences requiring review

The 15 exact identities with body differences fall into three command groups. The table uses
the last checked-in definition in the deployed migration phase. Later migrations can replace
those definitions on the Cloud branch. The local fixtures anchor the scope and expected effects
to compare when the corresponding hosted definitions become available for review.

| Hosted review group | Exact routine names in the capture | Local source and behavior to compare |
|---|---|---|
| Imports | `public.validate_occupied_import`, `public.commit_occupied_import`, `public.validate_combined_import`, `public.commit_combined_import`, `public.validate_opening_balance_import`, `public.commit_opening_balance_import`, `public.validate_resident_import`, `public.commit_resident_import` | Verify the reviewed source, operation receipt, occupied units and opening journals stay bound to the exact workspace and import. [Occupied import](../../supabase/migrations/20260727120000_phase_3_occupied_lease_import.sql) · [Combined import](../../supabase/migrations/20260729100000_phase_3_combined_import.sql) · [Resident and balance imports](../../supabase/migrations/20260729110000_phase_3_resident_and_balance_imports.sql) · [Connected fixture](../../e2e-connected/combined-import.spec.ts) |
| Document delivery | `public.create_document_upload_grant`, `public.deliver_document`, `public.redeem_document_secure_link`, `private.sync_document_delivery_on_notification` | Verify the exact grants, recipient and clean version across upload, delivery and redemption, and preserve the delivery status update. [Upload grant](../../supabase/migrations/20260729120000_phase_3_xlsx_source_documents.sql) · [Delivery channels](../../supabase/migrations/20260728110000_phase_4_document_delivery_channels.sql) · [Secure link](../../supabase/migrations/20260729130000_phase_4_secure_link_raw_token.sql) · [Connected evidence](./DIRECT_RESIDENT_INVITATION_EVIDENCE.md) |
| Notification workers | `public.complete_notification_job`, `public.fail_notification_job`, `public.requeue_stalled_notification_jobs` | Compare in-flight claim ownership and old caller traffic before contract retirement. Verify one disposition per claim and preserve exact retry state. [Legacy worker](../../supabase/migrations/20260728100000_phase_4_notification_worker.sql) · [Worker cutover evidence](./RUNTIME_WORKER_RECOVERY.md) |

Comparing normalized body hashes against 19 checked-in historical definitions for these
identities found zero matches. The corresponding supplemental evidence manifest has SHA-256
`a4c3da45848c88212d998b19a7a8df9820075aed79b6b7eaf95d04fe39086296`. The strict comparator still
fails the observed hosted stage. Resolve the routine bodies and ledger identities through
reviewed evidence before any production migration.

### Historical branch comparison

The Cloud checkpoint contains identical checked-in bytes for the seven rental migrations
on `origin/feat/homeowner-rental-batch-a` at `fd89f60`. Connected first use and reservation
fixtures exercise the current application paths through those migrations. The October
worktree cited in the plan remains unavailable in Cloud.
[Landlord first use](../../e2e-local/landlord-first-use.spec.ts) · [Future reservation](../../e2e-local/future-listing-reservation.spec.ts)

The older export branch at `e8ad10c` produced payment CSVs. The active route uses the explicit
organization-scoped RPC, verifies the response scope and row count, and exercises the original
spreadsheet formula neutralization in the route test. The November contract retires the old
signature after caller and stage verification.
[Current route](../../src/app/api/v1/payments/export/route.ts) · [Export tests](../../src/app/api/v1/payments/export/route.test.ts) · [Scope migration](../../supabase/migrations/20261122143914_scope_payment_export_to_explicit_organization.sql)

The scanner branch at `6c2d2df` added a direct Cloudmersive adapter and documented the
need to cover the full product file-size limit. The current scanner retains the direct
adapter, the relay and Vercel Sandbox options, and bounded reads. A configured provider's
capacity for the 26,214,400-byte maximum belongs in the sandbox certification record.
[Scanner tests](../../src/lib/documents/scanner.test.ts) · [Upload limit](../../src/lib/validation/documents.ts) · [Provider configuration](../../.env.example)

## Unsigned review packet for the captured hosted phase

The local evidence packet under
`/workspace/scratch/crecy-w0-unsigned-review.4qOIOS/` groups the
179 captured rows without issuing a release plan. The exact vendor alias candidate
has a replayed SQL and catalog witness. The 33 retained source matches carry the
exact canonical companion row and both recorded digests. Nineteen historical
identities need an original statement representation or equivalent reviewed evidence,
and five canonical rows lack a stored statement digest. The packet identifies all
15 routine body digests that still differ after scoped normalization. Those
differences require the original reviewed definitions or an equivalent staged comparison.

The offline builder rechecked the original capture, supplemental catalog evidence
and vendor witness, then reproduced the same packet bytes. The packet manifest
has SHA-256 `50015ae00cb6929b30e7e3ec189bbc78b2c11ab949397bc4be36b5f2997dc654`. Alias and retained-entry acceptance,
the staged catalog comparison and approval remain open.

### Offline statement representation comparison

On December 11 the deployed Git files reproduced 31 more captured canonical
digests when the same SQL used CRLF line endings as a single stored statement.
Of 126 exact canonical rows, four matched the pinned bytes as one statement, 31
matched the CRLF representation, 86 non-null digests remain unmatched, and five
are missing. The Supabase CLI 3.6.0 tokenizer reproduced zero additional digests
under either line-ending convention. The reproducible comparison manifest has
SHA-256 `802db2911b526a0591964ee759c302e0229f8e0257310119332552aba686ee40`.
[Official migration parser](https://github.com/supabase/cli/blob/24b49f242c9fbf3a268f0b47cc15de8278f225b5/apps/cli/src/command-internal/migration-file.ts#L22-L39)

The 19 unmatched retained rows each had one same-name Git blob across 1,023
reachable local commits. The Git comparison reproduced all 33 known retained
matches and the vendor candidate match as controls. Its manifest has SHA-256
`dae31c23fb6682c64f21c45a3a167467ba060f2ccefb6a6778eccf24d55213cd`. These digest
matches support statement-source review. The remaining representations, 15
normalized routine differences, staged catalog comparison and approvals still
need their own evidence.

### Routine body search across reachable Git history

The offline search read 296 distinct migration and schema SQL blobs from 119
pinned Git roots. It matched the routine name, schema and argument signature,
then reproduced both the raw and edge-normalized local replay fingerprints for
all 15 control definitions. None of the 17 checked definitions for those exact
signatures reproduced the captured hosted body fingerprints. The evidence
manifest has SHA-256 `6770a88003b0434b9eb095c08a7f22145b85adf2ba2b985d14cdb5ae897c7d0d`.
Review requires the original applied routine definitions or an equivalent
comparison on the approved representative restore.

### Canonical companions still missing independent witnesses

On December 13 an offline cross-check joined the sealed statement comparison
with the unsigned review packet by exact canonical identity and verified each
companion's stored digest. None of the 35 reproduced canonical digests covers
one of the 52 distinct canonical companions needed for the historical rows.
All 33 retained-source matches still require independent companion evidence.
The 19 other retained rows require both their original statement representation
and their canonical companion witness.

The 86 unmatched non-null canonical digests therefore consist of 52 companions
and 34 other canonical rows. Five canonical rows have no stored digest in this
capture. Those five require an authorized later observation or evidence decision
before strict verification can succeed. The archived JSON also lacks private
Storage bucket settings for the optional same-snapshot comparison. The 15
routine differences still need the original applied definitions or an approved
representative restore comparison.

The vendor alias has a replayed statement and catalog witness for a phase-bound
reviewer decision. The packet still records zero approvals. The offline
cross-check evidence has SHA-256
`814e4789ae5602cef01fd1731b778194f4c45c3bb3f5cf1a20120c93906305ab`.
[Strict migration-ledger verifier](../../scripts/reconcile-migration-ledger.mjs)

### Empty statement arrays in the captured canonical ledger

The December 14 offline comparison identified the exact digest of the empty
array `[]` on `20260926031047_homeowner_rental_setup`,
`20260926035733_homeowner_existing_rental` and
`20260926045852_shared_rental_listings`. These three rows and the five SQL
`NULL` rows require independently reviewed migration provenance. None of the
eight is a required canonical companion for a retained entry.

All 52 required canonical companions share one unreproduced digest with 11
other canonical rows. Those 63 rows have 63 different pinned SQL-file
digests and still require separate provenance or a reviewed comparison on
the representative restore. The remaining 20 distinct unreproduced digests
had one local candidate file each across 151 pinned Git roots. An offline
comparison checked the local file bytes and line-ending and whitespace
variants, with zero additional matches. The evidence manifest has SHA-256
`e0b39d2190cde74ebca35d12d366c25f9d9fcdf975a3b2ec92d06e67b44c3fbe`.
Strict review rejects the empty array digest as statement evidence. The native
PostgreSQL 17.12 test observed both SQL `NULL` and an empty array through the
normal capture query. All 21 ledger tests passed. The native evidence manifest
has SHA-256 `ce2b812da0fb9501d866fd09522e23aa8fe930ad05a8de40688ad1d56a324e3d`.
Owner-reviewed baseline reconciliation and approval remain open.

At `f862596`, all 24 ledger tests passed on the 275-expand source. The
PostgreSQL 17.12 fixture captured a nonblank statement, SQL `NULL`, an empty
array, and an array containing only null and whitespace elements. Total and
nonblank counts came from the same read-only snapshot as each ledger digest.
The evidence manifest has SHA-256
`59673677903014c7b8ae53878658e3d3042def3f1eeb3f11ab4e374081b87184`.

### Owner review of the shared digest and routine bodies

The 15 exact routine identities in the archived observation match the local
routine attribute fingerprints. Their raw and edge-normalized body digests
differ. An offline check reproduced the 17 saved Git source candidates and
tested 306 whitespace representations. None reproduced either captured body
digest.

The December 14 hosted recheck already captured the ledger, catalog,
statement counts, private bucket settings and Storage table access in one
read-only snapshot. Use it to prepare the review, then repeat the comparison
in the authorized release environment. Review one stored array for the
shared digest there to identify its contents, and obtain independent
applied-source or restore evidence for each canonical companion. Obtain the
15 exact routine definitions on an approved representative restore and
compare the scoped behaviors listed above. Approval of historical entries
and the cutover remains with the authorized release owner.
[December 14 hosted recheck](#december-14-hosted-recheck)
