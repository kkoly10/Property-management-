# Backup & Restore Runbook (§7.2)

The restore drill is a hard pilot-admission gate: before the first real operator is admitted, the
restore procedure must have been exercised, the operational owner must know where this runbook is, and
the last successful restore date must be recorded (plan §7.5, Recovery / restore coupling).

## Hosted backup observation on September 4, 2026

| Fact | Value | Source |
| --- | --- | --- |
| Supabase org plan | **Free** | Management API `GET /v1/organizations` → `plan: null` |
| Automated daily backups | **none** | Free tier does not include them |
| Point-in-time recovery (PITR) | **disabled** | `GET /database/backups` → `pitr_enabled: false` |
| Backups on record | **0** | `backups_count: 0`, `latest: null` |

The September observation showed no hosted backups. Current backup availability and disaster-recovery capability must be verified before admitting pilot financial and resident records. The founder owns the billing and plan decision.

- **Minimum:** upgrade the `Property` project's org to **Supabase Pro**, which provides automated
  daily backups (7-day retention).
- **Recommended for financial data:** additionally enable **PITR** (point-in-time recovery) so an
  incident can be rewound to a moment, not just to the prior nightly backup.

Until then, §7.2 cannot pass and Gate 9 stays red on this criterion.

On December 10, Supabase’s read-only project and organization metadata reported that the Crecy
project was healthy and its organization remained on the Free plan. Supabase documents managed
daily backup access for Pro, Team and Enterprise. Current backup inventory, PITR configuration
and a representative hosted restore into an approved target still need direct evidence.
[Crecy project](https://supabase.com/dashboard/project/tbivpbbejttacfcqeqia) · [Supabase backup plans](https://supabase.com/docs/guides/platform/backups)

## Cloud 292-migration backup and independent restore on December 15, 2026

PostgreSQL 17.12 independently replayed `3a383cc` from clean and upgraded the
verified 291 backup. Both used 292 expand and seven contract migrations with
ordered SHA-256 `e26b86b461a831610ff261b6214646f62f662a66094b0d61920440dc1084ace8`.
The follow-up migration changed the previous list reader's body and added
a shared private reader and a filtered public endpoint. Existing ownership and
grants matched. An authorized all-open page returned the same records and
counts through both list endpoints after upgrade and after restore.

All 158 populated relation fingerprints, 30 linked record sets and three
balanced journals matched. The reopened Unix-only PostgreSQL instance
matched the upgraded catalog. All three detached files and both private
bucket settings matched. The stopped database archive and detached Storage
archive were copied to the Cloud workspace and verified again.

| Evidence | SHA-256 |
| --- | --- |
| Local restore evidence manifest | `f853fe8eea5e313fb2d726bf1984f54172155a522f1cf8666370962bffed5ddb` |
| Retained archive manifest | `562da18557913ef89b9e5461bcefdf22cc9b7caac40488a5645ad05e347a997f` |
| Stopped 292 database archive | `358ea962bb74a4c83b569828ded9b83eacb2fe0460eabf8d111f2d93301abc80` |
| Detached Storage archive | `3e52b259020e8f9a14564a71ef193f8a718c9ef7a2c31255b464b2b4ddd33cd4` |

## Cloud 291-migration backup and independent restore on December 15, 2026

PostgreSQL 17.12 independently replayed `5dd8c0a` from clean and upgraded a
verified copy of the populated 290 database. Both used 291 expand and seven
contract migrations with ordered SHA-256
`e16d65acf33d123cad1d31e042e5009e73cd0bc582487acc3e34482683395bb7`.
The upgrade added the pending-signature predicate, owner reader and partial
index, and updated the readiness body without changing prior routine grants.
All 158 populated fingerprints, 30 linked record sets and three balanced
journals matched. Restricted evidence still required MFA and the exact scope.
The original reviewed receipt and cross-workspace denial passed again.

A separate Unix-only PostgreSQL instance reopened the stopped backup. Its
catalog and grants matched the upgraded instance. All three detached objects
and both private bucket settings matched. The durable archive copies passed
their checksums. The disposable working instances stopped and were removed.

| Evidence | SHA-256 |
| --- | --- |
| Local restore evidence manifest | `d2140c053f83fe69e3222608463ce33b8426411a8dcc4f40b63947febe20a99a` |
| Retained archive manifest | `05d2f39760ee9c35b5d547152c96c12facb2202e864ab20f10c015dc15407bef` |
| Stopped 291 database archive | `8b70a92c250a497f39fc87b23c7abafa849cdd0808cdc5f1768a0f4598632726` |
| Detached Storage archive | `1c504698aa8694c4963d077a0e64de33963a0f46b83569b4be304145b9766dcb` |

## Cloud 290-migration backup and independent restore on December 15, 2026

PostgreSQL 17.12 upgraded the stopped, populated 289 backup to exact `ad0867e`
and separately replayed the clean schema. Both used 290 expand and seven
contract migrations with ordered SHA-256
`8e8995dd03645d57f71084da390c2d042904075c42d1736353532aedc5f638de`.
The additive migration changed only the professional activity reader's body.
Its identity, ownership, security mode and named grants matched the earlier
schema. The 158 populated fingerprints, 30 linked sets, three balanced
journals and scoped readbacks passed.

The upgraded database stopped before archiving and reopened in a second
Unix-only PostgreSQL instance. The upgraded and reopened catalog digests
matched. All three detached files and both private bucket settings matched.
Independent archive copies in the Cloud workspace passed their checksums.

| Evidence | SHA-256 |
| --- | --- |
| Local restore evidence manifest | `6ac0d03f0a491cd138498b7445e3a5e890481cb75bc864aa2578045f90c6516d` |
| Stopped 290 database archive | `b47c70e501a5e6ba2d0a25a1d62cf37a036b788573c0a3ecbec5dbfaf9d40b88` |
| Detached Storage archive | `902711c0100a582e4050d6bfff8df30d62cf7e8489d6279f707c36994ed84557` |

## Cloud 289-migration backup and independent restore on December 14, 2026

PostgreSQL 17.12 independently replayed `0e636a1` from clean and upgraded the
sealed populated 286 backup through the three reviewed migrations. The result
contains 289 expand and seven contract migrations. The ordered migration
SHA-256 is `3ce53231f9720e2c2bc32d438ff5f7fe6f077e8cc5d9a3284b744c737bd5fe0c`.
All 158 populated relation fingerprints, 30 linked record sets, prior
ownership evidence and three balanced journals matched. The drill verified
the authorized reads, cross-workspace denial and restricted-evidence MFA,
and recovered the original committed receipt.

An independent PostgreSQL cluster reopened the stopped backup on a private
Unix socket. It matched the populated catalog and named routine grants. All
three detached objects matched their original bytes and both private bucket
settings. The database and Storage archives were retained, copied to the
Cloud workspace and reverified. This drill used synthetic local data.

| Evidence | SHA-256 |
| --- | --- |
| Local restore evidence manifest | `79d040e18c30891937b1f5d023119c5f0f510569a612c46c7a8024c499377c68` |
| Stopped 289 database archive | `4c45e54477ca11c2e249677c225b362d970e5fc7e137c993420f550a5137c659` |
| Detached Storage archive | `f2042d7f8a7fb827d29e0c19470ec3c0cb383f7bb63032ce443fefe66a4407e6` |

## Cloud 286-migration backup and independent restore on December 14, 2026

PostgreSQL 17.12 applied the exact `eb09d26` migration to the sealed 285
backup. This produced 286 expand and seven contract migrations with ordered
SHA-256 `797738a4653c6b8e8c56b38337badcb9f468fa38a0ce4ba3adb85fe6debdd95c`.
The populated rehearsal preserved 158 table fingerprints and 704 existing
routines and their ownership and grants. The three additive scheduler routines
matched the intended roles. The legacy planner and a completed receipt
replayed with identical results.

The upgraded cluster stopped before archiving. A new PostgreSQL cluster
opened that archive over a private Unix socket. Its catalog and routine
authority matched the populated rehearsal. Authorized and denied reads, 30
linked record sets, three balanced journals, and all three object files across
two private Storage buckets matched. Both the database archive and the detached
Storage archive were retained. This drill used synthetic data. A representative
hosted recovery and its release authority remain open.

| Evidence | SHA-256 |
|---|---|
| Populated compatibility rehearsal | `4028d300e9f10e9156f2bd7ba1b14044fe8e1d288bf42cbd2b53e1c313403715` |
| Local restore evidence manifest | `a1877e4c57c897ecdef25ce254e0c8146da534582cc5e8437b9eec9e4187947d` |
| Stopped 286 database archive | `0e3b789b2c01e2b3415c587dc7e53d32829eab98129a916b56e61c1a7774b4d2` |
| Detached Storage archive | `4ba6cf35ac90f2e2f0a7b0787a9e3724c519115529172702e0b6366f0b7a5a05` |

## Cloud 285-migration backup and independent restore on December 14, 2026

PostgreSQL 17.12 used exact source `ae2930e` and ordered migration SHA-256
`49e92423203bd9908ac5db925dd69ed1ad320292f459c5e728483f8f77a69352`.
The populated upgrade reopened the verified 282 backup, applied three exact
forward migrations, and matched the clean catalog on 285 expand and seven
contract migrations. The upgraded database stopped before a new backup was
taken. An independent cluster reopened that backup and matched the catalog,
routine ownership and grants. The rehearsal repeated authorized and denied
reads, preserved 30 linked record sets and three balanced journals, and
matched all three separately restored Storage objects across two private
buckets. Both disposable clusters stopped and the backup archives were
retained.

| Evidence | SHA-256 |
|---|---|
| Local restore evidence manifest | `ec992fac57fb734c88d6f3cf7899c68b7ae0f61ac663b34f0b030427611c258f` |
| New stopped 285 database archive | `4029a6006343024853a9e27dd7aebbdcbba23e71cd802ef82e729dc4872d8c61` |
| Detached Storage archive | `78690b38e7d85f2087db0a0b391e5917961ebe5798b7928f36c1127f209319ef` |

The representative hosted restore, current hosted backup inventory and
hosted recovery authority remain separate gates.

## Cloud 254-migration upgrade and restore on December 11, 2026

PostgreSQL 17.12 replayed product revision `5f2c825` with 254 expand and seven
contract migrations. The ordered SHA-256 is
`62365ba92dba1cd476ae357ac7abb03cd098b141f8a2d18b9e15e8cce4cc4c8d`.
The populated drill upgraded the sealed 253-migration backup and restored the result.
The clean and restored v2 catalogs matched apart from the fixture marker. The catalog
changed the existing settlement workspace projection and added one authenticated
history reader and one partial index. All 659 prior function owners and grants, 30
selected record sets, balanced journals, both file checksums and both private bucket
settings matched. Local restore and verification took 1.100 seconds. The manifest
has SHA-256 `3c9c610be802a40970559300b65dc84a253b7c1631c4f638dd5af93ef97c0e16`.
Browser candidate `5fa4905` adds the private history route to mobile test discovery
with the same product code and migrations.
[Settlement resolution fixture](../../scripts/validate-settlement-resolution-history-postgres.mjs) · [Private bucket preflight](./MIGRATION_LEDGER_PREFLIGHT.md#check-private-storage-bucket-settings)

## Cloud 253-migration upgrade and restore on December 10, 2026

PostgreSQL 17.12 replayed product revision `1a8246c` with 253 expand and seven
contract migrations. The ordered SHA-256 is
`2b0cb86a6f1cadbba3dadbd1a9b13d72facf66927e99237a82a8ac4ccc3ebd8a`.
The populated rehearsal upgraded the sealed 251-migration backup and restored
the resulting database. The clean and restored v2 catalogs matched apart from
the fixture marker. Only the combined-import commit routine and the authorized
application agreement source reader changed definitions. All 659 function owners
and grants, 30 selected record sets, balanced journals, both file checksums and
both private bucket settings matched. Local restore and verification took
1.410 seconds. The manifest has SHA-256
`5381624786013d96d7c665b01e45ede5ac698f7e4834c50688e21639f2ead6b5`.
Connected candidate `b599857` adds only the browser regression for plan denial
and uses the same product code and migrations.
[Combined-import regression](../../scripts/validate-combined-import-entitlement-postgres.mjs) · [Application signing fixture](../../scripts/validate-first-time-agreement-signing.mjs) · [Private bucket preflight](./MIGRATION_LEDGER_PREFLIGHT.md#check-private-storage-bucket-settings)

## Cloud 251-migration upgrade and restore on December 10, 2026

PostgreSQL 17.12 replayed `19027c9` with 251 expand and seven contract migrations and ordered
SHA-256 `9ab2399d67d5904eb5db0ccabd47655cfb7df5af3ff65297af442554544984d0`. The populated
database upgraded from the sealed 250-migration backup. The clean and restored v2 catalogs
matched apart from the fixture marker. The new authenticated conversation notification reader
and its paging index were the only database changes. All 658 prior function owners and grants,
30 record sets, balanced journals and two file checksums matched. The private document and
rental evidence buckets retained their visibility, limits and MIME allowlists, including XLSX
in the document bucket. Restore and verification took 1.240 seconds. The manifest has SHA-256
`530b774e7ac32df3e6fd0dfface4754c9a8fb5073cf0f78f4b519e92a777c2d0`.
[Notification fixture](../../scripts/validate-conversation-notifications-postgres.mjs) · [Storage settings preflight](./MIGRATION_LEDGER_PREFLIGHT.md#check-private-storage-bucket-settings)

## Cloud 250-migration upgrade and restore on December 10, 2026

PostgreSQL 17.12 replayed `61ee017` with 250 expand and seven contract migrations and ordered
SHA-256 `43b2b061e5db3eb6679d77b639870b4a77182ba31c866b9ea9fe3202d8fe2455`. The populated
database upgraded from the sealed 247-migration backup. The clean and restored v2 catalogs
matched apart from the fixture marker. The existing owner statement reader gained version
links. Participant agreement pages and exact archive recovery added two authenticated-only
readers. All 656 prior function owners and grants, 30 record sets, balanced journals and both
Storage file checksums matched. Local restore and verification took 1.114 seconds. The manifest
has SHA-256 `0fa3495fbf4cf38d115e5de5a46d5dd8a32ca2dd41c2fa469527cbd4ddf1961e`.
[Participant history fixture](../../scripts/validate-participant-rental-agreement-page-postgres.mjs) · [Archive review fixture](../../scripts/validate-workspace-archive-review-postgres.mjs) · [Statement history fixture](../../scripts/validate-owner-portal-statement-history-postgres.mjs)

## Cloud 247-migration upgrade and restore on December 10, 2026

PostgreSQL 17.12 replayed `1f59e86` with 247 expand and seven contract migrations and ordered
SHA-256 `bf622ca10dfab58ed2addacfe1554d0a046309d26b1f49024dce0b6c0d072cd4`. The populated
upgrade started with the sealed physical backup from 245 migrations. The clean and restored
v2 catalogs matched apart from the fixture marker. The two existing document and receipt reader
definitions changed and the exact scan retry wrapper gained authenticated-only execution. All
655 existing function owners and grants, 30 record sets, balanced journals and both Storage
file checksums matched. The local restore and verification took 1.300 seconds. The manifest
has SHA-256 `ba8deef5b42322d50812ba43667b0954c74885ad9a2e37fc62d4fb6930c83009`.
[Scan recovery fixture](../../scripts/validate-worker-cutover-postgres.mjs) · [Receipt movement fixture](../../scripts/validate-payment-review-cash-postgres.mjs)

## Cloud 245-migration upgrade and restore on December 10, 2026

PostgreSQL 17.12 replayed `1fd7b0e` with 245 expand and seven contract migrations and ordered
SHA-256 `a6024646453f48d361878f1cccde8c85725f367e6af422223393bb191f834328`. The populated
upgrade started from the sealed physical backup at 242 migrations and applied three expansions.
The clean and restored v2 catalogs matched apart from the fixture marker. Handover and recipient
document history added three authenticated-only routines and one index. The operator payment
summary was the sole existing function definition change. All 652 previous function owners and
grants, 30 record sets, balanced journals and two object checksums matched. The local restore
and verification took 1.211 seconds. The evidence manifest has SHA-256
`28527a5ae66dd7093ebd2da2f8a57f982ed6a14fe599a2ddaf3c33cb66d1f04c`.
[Handover history](../../scripts/validate-tenancy-move-in.mjs) · [Recipient document history](../../scripts/validate-recipient-document-deliveries-postgres.mjs) · [Payment review](../../scripts/validate-payment-review-cash-postgres.mjs)

## Cloud 242-migration upgrade and restore on December 10, 2026

PostgreSQL 17.12 replayed `9f6e445` with 242 expand and seven contract migrations and ordered
SHA-256 `f0e3c1e02efeef295360797c293eff37a63b143a675a95151253c1da1f1fa081`. The populated replay
upgraded the sealed 240 database and recovered it from an offline archive. The clean and
restored v2 catalogs matched apart from the fixture marker. The resident detail reader gained
schedule and update fields. Owner distribution history added one authenticated reader and one
index. All 651 prior function owners and grants, 30 record sets, balanced journals and both
file checksums matched. The local restore and verification took 2.484 seconds. The evidence
manifest has SHA-256 `16dd1e4ee60c0ddf8d9b8c6e1765111619371b921273d1a570c5904fc4655e74`.
[Resident maintenance](./MAINTENANCE_WORK_ORDER_CONTINUITY.md) · [Owner distribution history](./OWNER_PORTAL_REMITTANCE_HISTORY.md)

## Cloud 240-migration upgrade and restore on December 10, 2026

PostgreSQL 17.12 replayed `dc70911` with 240 expand and seven contract migrations and ordered
SHA-256 `393cd406a1efe32c10beb22c90343f97944b72b1c5cdd5f0ea6339621833b4b5`. The populated replay
applied the resident maintenance migration to the sealed 239 database, then recovered it from
an offline archive. The clean and restored v2 catalogs matched apart from the fixture marker.
The two resident maintenance functions carried the intended projection change. All function
owners and permissions, 30 selected record sets and both separate file hashes matched. Local
restore and verification took 1.195 seconds. The Cloud evidence manifest has SHA-256
`066d9b207abbde023e47187041dfe425fcefdf0386bdc49751ef2c6afa9d85b8`.
[Resident maintenance replay](./MAINTENANCE_WORK_ORDER_CONTINUITY.md) · [Catalog verification](./SCHEMA_INVENTORY_PREFLIGHT.md)

## Cloud 239-migration upgrade and restore on December 10, 2026

PostgreSQL 17.12 replayed exact `6c9b572` with 239 expand and seven contract migrations and
ordered SHA-256 `c4dd6c8ef266937a697cac8fe0f7c5be960ac44500d4cbfe7dd3ac7741be2a57`.
The populated upgrade applied only `22800` and `22810` to the verified 237-migration backup.
The catalog added the authenticated resident receipt query and its partial index, and the
maintenance reader gained its property time zone. All 650 previously installed function
permissions matched, and all 651 matched between the clean and restored catalogs.

The 30 selected record sets, three balanced journals, exact payment scope and two separate
Storage file checksums survived. Local restore and verification took 1.645 seconds.
[Resident receipt fixture](../../scripts/validate-resident-payment-receipts-postgres.mjs) · [Work-order fixture](../../scripts/validate-work-order-recovery-postgres.mjs)

## Cloud 237-migration upgrade and restore on December 10, 2026

PostgreSQL 17.12 replayed the exact `f73879e` sources with 237 expand and seven contract
migrations and ordered SHA-256 `6e090ed838d28438002512a52680b2a2be74b303ed03349d349ed63bdeb721ab`.
The populated upgrade began with the verified 235-migration backup and applied only `22780`
and `22790`. Only the deposit and renewal reader definitions changed. All 650 normalized
function ACLs and owners matched. Both readers retained authenticated-only API execution.

The offline restored catalog matched the clean catalog after excluding the fixture identity
table. All 30 fixture row sets, three balanced journals, two file checksums, and the allowed
operator and denied outsider payment reads survived. Local restore through verification took
1.8 seconds. Hosted recovery still needs a representative exercise.
[Native deposit evidence](../../scripts/validate-deposit-deduction-evidence-postgres.mjs) · [Native renewal evidence](../../scripts/validate-effective-term-finance-postgres.mjs)

## Cloud 235-migration upgrade and restore on December 10, 2026

A clean PostgreSQL 17.12 replay at `d04a8fbc67975939cdd39d5b2c676278ba9f447e` applied 235 expand
and seven contract migrations. The ordered migration SHA-256 was
`63613553dc6cceaa6c1cbe8a04b94a2a3c59b2afdfe061b3adc245235f731742`. The populated replay
started from the sealed 232-migration cold archive and applied exactly `22750`, `22760` and
`22770` before taking and restoring another compressed archive.

The upgraded and restored catalogs matched the clean replay across all six reviewed sections
except the synthetic fixture identity table. Both workspace foreign keys validated. Readback
matched 30 selected row sets, including the tenancy, payment allocations and three balanced
journals. The exact allowed payment read and outsider denial survived restore. Both fixture
Storage files matched their recorded sizes and SHA-256 digests. Local restoration and verification
took 1,489 ms. Representative hosted recovery remains a separate drill.

The cold fixture covers the seeded tenancy, payments and evidence. Populated agreement envelopes,
application bindings, claims and remittances use dedicated domain fixtures.
[Agreement workspace upgrade](../../scripts/validate-rental-agreement-workspace-bindings.mjs) · [Fresh source and replay](../../scripts/validate-standalone-agreement-options-postgres.mjs) · [Remittance history](../../scripts/validate-operator-owner-remittance-history-postgres.mjs)

## Cloud populated upgrade and restore on December 10, 2026

The earlier disposable PostgreSQL 17.12 run used `962c712a92527ecd4de9e76f665be478142bcdc9` with 232 expand and seven contract migrations. The ordered migration SHA-256 was `a7941b13edc1c7fb7812a1eeb76e99ec71c0903f6224d23cf0d52596f9ff80b1`.

The fixture began before `20261122072808_enforce_staff_and_property_ownership_invariants.sql`. Authorized payment reads, outsider denial, tenancy, ownership, allocation data and three balanced journals survived upgrade and restore with zero fixture writes lost. Both separate synthetic Storage objects matched their recorded sizes and SHA-256 hashes. The runner detected same-size corruption and a missing object. Restoring from the compressed archive through verification took 1,158 ms in this isolated drill, from `17:16:47.604Z` to `17:16:48.762Z`. An independent verifier matched both archive checksums and sizes, the PostgreSQL system identity, the snapshot control-file hash and the separate Storage copies.

Earlier checkpoints including `f41e3fa`, `e8b97c0`, `f9006d0`, `39cca0c`, `c964038`, `2132e03`, `25a9e64`, `2cc5d6f`, `bf4917f`, `d8691fa`, `d166394`, `2198a2b`, `08d5270`, `5e237af`, `b88a84a`, `62a86da`, `018a03f`, `4aed410`, `70e3deb`, `f467bde`, `2ab0f81`, `1b3d174`, `7d62b9d`, `0796fa2`, `6e768ff`, `ccb2558` and `6aeceb8` also passed populated upgrade and local restore. The hosted backup and restore gate remains open. [Reproducible runner](../../scripts/validate-local-restore.mjs)

## The drill, to run once backups exist

Supabase restores are project-level, so restore into an **isolated environment**, never over
production:

1. **Source.** Confirm a backup exists: Management API `GET /v1/projects/{ref}/database/backups`, or
   Dashboard → Database → Backups. Note its timestamp.
2. **Isolated restore.** Create a Supabase **branch** (or a throwaway project) and restore the backup
   into it — never restore in place on the production project during a drill.
3. **Verify representative rows survived** (query the restored branch):
   - one `organizations` row and its `organization_subscriptions`;
   - one `properties` + `units`;
   - one `tenancies` (resident relationship);
   - one `journal_transactions` with balanced `journal_entries` (the ledger invariant);
   - one `payments` row and its allocation/metadata;
   - one `owner_entities` + `ownership_interests`;
   - one `documents` + `document_versions` (metadata; object bytes live in Storage, backed up
     separately — note Storage restore scope explicitly).
4. **Record** date, source backup timestamp, procedure, result, and any defect found — here and in the
   checkpoint's "last successful restore" line.

## Local synthetic rehearsal — 2026-11-22 UTC

The rehearsal replayed 89 expand migrations followed by 6 contract migrations from
`383794d19c93d04192747e0a92a5418a1b19a8e3` on PostgreSQL 17.12. The migration bundle SHA-256 was
`35ecc94bdef4cb56539ee35d09d9b8c2de4a7346ccbd9d93f740b41749423422`.

| Evidence | Observed result |
| --- | --- |
| Snapshot | `crecy-local-restore-nuHuep`, PostgreSQL system ID `7711017260642773284`, captured after a clean stop at 15:25:18.499Z. The source, snapshot, and restored `pg_control` SHA-256 matched before startup. |
| Execution | The source and successive restore servers bound to `127.0.0.1:55443` and used separate data directories. Source prechecks and restored database checks matched. Both servers stopped after use. |
| Recovered relationships | One organization with subscription, one property and unit, one tenancy and household member, one full owner interest, one payment and allocation with receipt metadata, and two documents linked to Storage object metadata. |
| Ledger | Three journals and six entries. The opening balance, rent charge, and manual payment each had equal debit and credit totals of 42,500, 185,000, and 85,000 minor units, respectively. |
| Auth boundary | Two synthetic `auth.users` identities restored. The administrator could read the scoped payment workspace, and the outsider received `ORGANIZATION_SCOPE_DENIED`. Payment row-level security remained enabled. |
| Storage | Two fixture files restored separately from the database and matched their recorded sizes and SHA-256 digests. A same-size byte change failed SHA-256 verification. An absent object failed the file read. |
| Timing and recovery | The run started at 15:25:11.528Z and ended at 15:25:23.549Z. Restoring from the existing snapshot through database and Storage verification took **2.545 seconds** from 15:25:20.864Z to 15:25:23.409Z. All committed fixture writes through the clean shutdown were recovered. |
| Correction | The first Windows attempt stalled while waiting for subprocess output after PostgreSQL had started. The runner now waits for the control process to exit with standard streams disconnected and bounds the database start and stop. |

| Separate Storage file | Bytes | SHA-256 |
| --- | ---: | --- |
| `payment_evidence.fixture` | 61 | `510f8734bf095a111ba5a21b540b004b8894b46d0a7276ef78493f67bd2fcb6e` |
| `signed_lease.fixture` | 57 | `23f3882c4dfedd0ff91c37090c852805f61b6a15d842504a366c2037694db659` |

Reproduce with Node.js 22 or later, PostgreSQL 17 binaries including `initdb` and `pg_ctl`, a tools
directory with the `pg` package, and a writable scratch parent. Run from a checkout with committed
migrations and a free loopback port 55443.

```text
node scripts/validate-local-restore.mjs <postgresql-bin> <pg-tools-directory> <scratch-parent>
```

The runner creates a unique scratch directory and records `result.json`, source and restore logs,
the stopped database snapshot, and the separate Storage copies. It uses the repository's synthetic
Auth and Storage tables. The hosted gate requires current backup evidence, a supervised restore into
an isolated Supabase target, and verification of hosted Auth, Storage, and recovery timing.

Pass `--upgrade` to seed the fixture before the November 22, 2026 ownership
and signing expansion. This mode verifies the tenancy, ownership, allocation, journals, authorization,
and object metadata against the records before the upgrade and after restoring the upgraded database.
Rehearse the hosted cutover separately with a reconciled migration history and a representative data volume.

On a machine with GNU tar, pass `--archive-postgres` to create a compressed backup and restore
PostgreSQL from that archive during the rehearsal. It can be combined with `--upgrade`.

```text
node scripts/validate-local-restore.mjs <postgresql-bin> <pg-tools-directory> <scratch-parent> --upgrade --archive-postgres
```

The runner compares the snapshot and recovered archives with their stopped database copies. It
records each archive's SHA-256, byte size and top-level member in `result.json`. After the database
and object checks succeed, it keeps the verified archives, logs and original separate Storage
copies and removes its two duplicate database directories. To recover an archive again, match
its SHA-256 to the report and extract it into an empty PostgreSQL data directory with GNU tar's
`--same-permissions --strip-components=1` options. Use isolated PostgreSQL 17 with its matching
fixture configuration, and restore the separate Storage copy before running readback.

On Linux or macOS, `pnpm run test:db:postgres:b4` runs the native rental application lifecycle and
contention tests after applying every expand and contract migration. PostgreSQL 17 tools can be on
`PATH` or selected with `CRECY_TEST_POSTGRES_BIN`. The tests create and remove disposable clusters
with private Unix sockets. Run `node scripts/validate-rental-application-postgres-schema.mjs` with
the same tools to check role grants and tenancy constraints after the full replay. Both full replay
commands record the PostgreSQL version and migration fingerprint.

## Incident rule (from §7.5, do not regress)

Crecy uses forward-only migrations. Do **not** reverse a production migration as a generic rollback.
For a schema/data incident choose deliberately among: pause the affected capability, forward-fix,
restore from a verified backup into an approved recovery path, or an application rollback only when it
is schema-compatible. A destructive down-migration must never be improvised during a pilot incident.
