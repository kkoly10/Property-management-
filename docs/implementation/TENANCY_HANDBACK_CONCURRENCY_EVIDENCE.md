# Native tenancy handback concurrency

The native fixture runs two overlapping owner handback commands against each of two synthetic signed tenancy episodes. A separate PostgreSQL connection confirms that the contender is waiting on the winner before releasing the transaction. [Fixture](../../scripts/validate-tenancy-handback-postgres.mjs)

| Contending commands | Verified result |
| --- | --- |
| Same episode, date, version, and operation ID | The retry waited and returned the identical committed receipt. |
| Same episode and version, different dates and operation IDs | The contender waited and received `CLOSEOUT_VERSION_CONFLICT` after the winning date committed. |

Each returned episode kept one completed handback receipt, one audit event and one outbox event. Neither handback created a journal transaction. The three-episode fixture preserved signed terms and outstanding receivables, stopped future rent generation for the returned episodes, and found zero overlapping possession ranges and zero unbalanced journals. Former residents could read their own receipts and signed artifacts.

Both isolated PostgreSQL 17.12 runs passed on December 10, 2026. Each replay used the exact checkout and the same added fixture assertions.

| Source | Expand and contract migrations | Ordered migration SHA-256 |
| --- | --- | --- |
| `2655ef7502479f62a3eebb1c3c79c6f06c1a935b` | 205 and 7 | `0576236f1de2b75ca57e856191aad29991c7c5fd74e6ea6bcdf97e54de99d798` |
| `1ff5a5684a2eebb81168c7c1f3c80906707997b6` | 207 and 7 | `c0099bb30c2972244fc683895ece8a57e9b0c34e9fcbbb06a4ac7652be51e7a1` |

Run the fixture with PostgreSQL 17 on `PATH`, or set `CRECY_TEST_POSTGRES_BIN` to its binary directory. It creates a disposable database on a private Unix socket. The fixture uses synthetic document metadata, identities, and accounting records. Hosted scheduler, object scans, and payment provider behavior require their own evidence. [Completion evidence](./CRECY_COMPLETION_EVIDENCE.md)

```sh
node scripts/validate-tenancy-handback-postgres.mjs
```
