# Owner statement correction and remittance concurrency

This native PostgreSQL fixture covers T21 and T29. A finalized first version accrued $550 for an owner. An approved $320 vendor invoice lowered that owner's half-share statement to $390. The fixture raced finalization of the corrected statement against the recording of a synthetic $300 external payment against the first version. A separate PostgreSQL connection verified that the contender waited on the winning transaction in every case. [Fixture](../../scripts/validate-owner-statement-settlement-race-postgres.mjs) · [Shared book write boundary](../../supabase/migrations/20261204021920_preserve_existing_owner_remittance_settlement.sql#L47)

| Commit order and isolation | Result | Payable after both requests |
| --- | --- | ---: |
| Correction first, `READ COMMITTED` | The remittance was denied with `OWNER_STATEMENT_VERSION_SUPERSEDED`. No remittance receipt, journal, audit event, outbox event or idempotency record was created. | $390.00 |
| Remittance first, `READ COMMITTED` | The correction committed in the same statement series. The original v1 receipt and its journal remained intact, and exact replay returned the same receipt. | $90.00 |
| Correction first, stale `REPEATABLE READ` remittance | PostgreSQL returned `40001` with a concurrent-update error. The contender created no remittance records. | $390.00 |

All three cases preserved the original statement and accrual entries. The correction retained the authorized book, property and owner dimensions in its 2100 and 3905 entries. The successful remittance posted to 2100 and 1040 in the same scope. Each case retained exactly one correction journal and two statement versions. Every journal balanced. The suite recorded zero provider connections and payment attempts.

The fixture passed on PostgreSQL 17.12 using product revision `d8691facf9b6d964bc6f33d55c1d22adbc725026`, 212 expand and seven contract migrations, and ordered schema SHA-256 `443ba61c7df3cff57b7747273c333ae2e9f01907f8663a8f23a5afeef5264bcf`. It uses synthetic receipts in a disposable database listening on a private Unix socket.

## Staff authority during correction and settlement

Statement finalization and external owner remittance now share the existing staff write lock. Both commands check finance and owner management access before entering the lock and recheck both permissions once the lock is held. They confirm the requested property belongs to the workspace before acquiring the lock. The existing book writes, roles, and receipt rules still apply. [Staff authority migration](../../supabase/migrations/20261204022520_guard_owner_accounting_staff_authority.sql)

The fixture repeated both commit orders for each command with an accountant invited to the exact property. When the accounting command committed first, revocation waited and the original financial record remained. The former accountant lost access to exact replay. When revocation committed first, the waiting command returned its existing scope denial (`42501`). A stale `REPEATABLE READ` request failed with `40001`. The denied requests left the accounting records, journals, audit, and outbox unchanged. An authorized organization owner then completed and replayed the same accounting request.

PostgreSQL observed all six staff lock waits. Each case produced one authorized accounting journal, kept the original statement and accrual intact, and left zero unbalanced journals. The three original accounting races passed on the same schema. This run used PostgreSQL 17.12, 216 expand and seven contract migrations, and ordered schema SHA-256 `ed1492bc55e3b761b2f7922fa3d90389eafd3cae18d4a6038bfccb128b3f894a`.

All nine cases passed again against the combined 217 expand and seven contract migrations, ordered SHA-256 `b578856cbfb8d60b6d74599cac0f17483daee0764bfcacef8e7f8167744235c2`.

The exact `f41e3fa65118cafcc228cc1840b9e6917d0a5299` archive passed all nine cases on PostgreSQL
17.12 with 229 expand and seven contract migrations and ordered SHA-256
`a408a81b34e122eaa25fb157ba0c532074509d16cfdac2fa28f4632d372ddeb9`. PostgreSQL observed all nine lock
waits. The three accounting cases left $390, $90 and $390 respectively. The six staff revocation
cases preserved the expected receipts, statement versions and journals under both commit orders
and stale snapshots. No journal was unbalanced, and no provider connection or payment attempt was
created. The disposable cluster stopped after the fixture exited successfully.

Run with PostgreSQL 17 binaries on `PATH`, or set `CRECY_TEST_POSTGRES_BIN` to the binary directory.

```sh
node scripts/validate-owner-statement-settlement-race-postgres.mjs
```


The exact `46beadc` replay passed on PostgreSQL 17.12 with 235 expand and seven contract
migrations. PostgreSQL observed nine real lock waits across statement correction, remittance,
and scoped staff revocation. Stale and revoked operations preserved the originally approved
statements, remittance receipts, journal, audit and outbox. Every journal balanced.
[Native fixture](../../scripts/validate-owner-statement-settlement-race-postgres.mjs)
