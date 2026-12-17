# PostgreSQL schema inventory preflight

The inventory runner uses disposable PostgreSQL 17 and the current ordered expand and contract
migrations. Set `CRECY_TEST_POSTGRES_BIN` if the PostgreSQL commands are outside `PATH`.

```bash
node scripts/schema-inventory.mjs > expected-catalog.json
node scripts/validate-schema-inventory-postgres.mjs
```

The version 2 manifest includes the ordered migration fingerprint, relation DML grants and RPC execution grants for the API roles,
function signatures, owners and definition hashes, view owners, definition hashes and options,
RLS settings, policy roles and predicate hashes, constraints, indexes, and triggers. The policy
inventory includes `storage.objects` and `storage.buckets`. The query hashes deparsed definitions
in PostgreSQL with a fixed search path. Owners use role names so the report can compare independent
databases. The output contains catalog identities, metadata, and fingerprints.
The deparsed SELECT and function definitions omit view options and object owners. View owner and
invoker settings determine which privileges are used for underlying relations. A security-definer
function runs with its owner's privileges. [PostgreSQL catalog inspectors](https://www.postgresql.org/docs/17/functions-info.html)
· [View authority](https://www.postgresql.org/docs/17/sql-createview.html)
· [Function authority](https://www.postgresql.org/docs/17/sql-createfunction.html)

`--sql` prints the read-only catalog query. An approved reviewer can run it in the nominated
environment and save the single JSON result as a sanitized manifest. The comparison consumes two
local files. It reports missing, unexpected, and changed catalog identities and exits with status
one when it finds drift.

```bash
node scripts/schema-inventory.mjs --sql > catalog-readonly.sql
node scripts/schema-inventory.mjs --compare expected-catalog.json observed-catalog.json
```

Compare manifests captured for the same migration phase. Review PostgreSQL and managed Storage
versions and use equivalent role bootstraps when interpreting definition and owner changes.
Two archived version 1 manifests still compare under their original field coverage. For a current
comparison, capture both catalogs in version 2. The tool rejects mixed-format inputs.
Generate a prefix inventory and reconcile recorded
migration identities with the [migration ledger preflight](./MIGRATION_LEDGER_PREFLIGHT.md).
Deployment alias and commit binding, worker drain, backup and restore provenance, and provider
evidence require separate records.

## Local evidence — December 4, 2026

The old in-memory replay failed at `btree_gist` on revision
`67181980fa41aa382dde41b4668eeac3e3d7ab2d`. The native replacement and synthetic regression passed
on that application and schema snapshot with the inventory changes. PostgreSQL 17.12 replayed 186
expand and seven contract files with ordered SHA-256
`bffea332d7e4cda9798c49b7885a44781596c921da47be2e507606eb6669e621`.

The inventory captured 599 function signatures and 75 policies, including three Storage policies.
Two independent native replays produced byte-identical manifests.
The regression confirmed the legacy settlement grant was retired and the fenced grant remained.
It detected an effective grant change, a function definition change, and a Storage policy predicate
change on disposable fixtures. The offline CLI comparison passed for equivalent manifests and
returned status one for a synthetic grant mismatch. The verification used local processes and files.

The `70e3deb` replay used PostgreSQL 17.12 with 195 expand and seven contract migrations. The
ordered migration SHA-256 was `be6d35fc53d3128ed32cd1cb9ffd032bb51a858801a9590742e743a5d802841b`.
The independent catalog SHA-256 was `9a3eb7169027b5ebaf3dd7784f3b8544f1bd1cc0ebe74c1a793f5c20d6ccf70f`.
The catalog captured 610 functions, 75 policies and 596 indexes. The privacy cancellation and
closure readiness RPCs kept their authenticated-only grants. The restricted evidence readiness
index was valid and the effective grant, function and Storage drift regression passed again.

The `4aed410` replay used 197 expand and seven contract migrations. The ordered migration SHA-256
was `982334afdf64196e68d16c08c9ae510b9fca917ede798ee0d734fb3287fa05f4`. The observed catalog SHA-256
was `fb985b473aa8b38e95db16936fbf2856e0773cf379f3146cdeeb0cec79187e97` with 611 functions, 75 policies
and 597 indexes. Compared with the 195-expand inventory, the replay found no missing catalog entries.
It verified the service-role-only archive receipt RPC, its valid unique index, and the separately
tracked final-closure admission marker.

The native local Supabase bootstrap at `4aed410` produced catalog SHA-256
`810474be7664220de111621b085ed5dcf28cdcc4c82d9910e01727ab2d112752`. Its comparison against the
193-expand native Supabase checkpoint found no removals and the expected closure, archive and
restricted-evidence changes. The clean PostgreSQL fixture and native Supabase install use different
managed-role defaults. Their table and function definitions, policy and constraint identities
matched, and their effective role grants differed. Capture and compare the expected and observed
catalogs with equivalent bootstraps and migration phases before interpreting grant drift.

The `018a03f` 198-expand inventory added professional inspection appointments and changed the
closure readiness projection. There were no catalog removals. PostgreSQL 17.12 observed 615
functions, 75 policies, and 602 indexes, with SHA-256
`96cfeaf5d33a2b68c94fe00090597ad43f2f31c42d0edcabbd758613c2315f9d`. The appointment table has RLS,
no API-role DML grants, authenticated-only command RPCs, and a valid unique index for one open
appointment per exact episode and purpose. Native local Supabase observed catalog SHA-256
`4eca6b23d5e0ec2a5b96e58a97959b84b41efde68da249bc13e0bdd7aeec5fa0` and the same structural change
from its own 197-expand checkpoint.

## Local evidence — December 10, 2026

The `62a86da` inventory ran 201 expand and seven contract migrations on PostgreSQL 17.12. Its
ordered migration SHA-256 was `08f9ea759e5e437c933c2f247851c2f095a6a1514ba006edad5bd1550ec5f1f8`.
The clean PostgreSQL catalog contained 622 functions, 75 policies and 609 indexes, with SHA-256
`a30138e3d6b8225fe7208173e16d1f8cee314bdb06ea2d23ea7fbee636bf50ae`. The comparison against 198
expand migrations found no removals. It confirmed RLS and zero API-role DML grants on archive review
records, with authenticated-only execution for the four new public archive and queue RPCs.

The `b88a84a` catalog ran 202 expand and seven contract migrations. Ordered SHA-256 was
`c938a97546e21d4357022a46284d37e8b6529a74a2b8db4f9645f1958182e625`, and the canonical inventory
SHA-256 was `3ceeae97d93d2f7be964c777a77de14daf0d89b59fe8015c7a541902c64267c9`. The 201-to-202
comparison retained all catalog identities. It added one private staff helper and changed the
six expected staff invitation and workspace projection definitions.

The `5e237af` catalog ran 203 expand and seven contract migrations. Ordered SHA-256 was
`c9116b4f5ca10f76c082f0c3b052103eda51a1dfe0dfcf0fdfcb38e23750ef33`. Clean PostgreSQL 17.12 observed
623 functions, 75 policies and 609 indexes, with inventory SHA-256
`614575ff9c2babcb43a752a2c20fd51d4ebfa5a7e82a5dd9efb042fa3507b4de`. The comparison against
201 expand migrations showed one private helper, seven expected definition changes and no removals.
The restricted evidence scan claim retained service-role-only execution. The disposable native
Supabase comparison showed the same structural delta, with managed catalog SHA-256
`96258c71bb86bb78bd2c1a6788a6043b13dafff5ac20d11f31909fadf999a0c9`.

The `08d5270` catalog ran 205 expand and seven contract migrations. Ordered SHA-256 was
`0576236f1de2b75ca57e856191aad29991c7c5fd74e6ea6bcdf97e54de99d798`. Clean PostgreSQL 17.12 observed
625 functions, 75 policies and 610 indexes, with inventory SHA-256
`ce49b9eaeb47028dec25ee93b7d12b37a08c0a5d9061c2d0f5ef1ccea5010b75`. The comparison against
203 expand migrations added the operator approval queue index and its two authenticated-only RPCs,
and changed the follow-up attention projection. All earlier catalog identities were present.
The native Supabase comparison showed the same structural delta, with managed catalog SHA-256
`0e62ecae539957ca38b96764fd6504ffad7375398d8fe24740c6abe4cd1c2865`.

The `2198a2b` catalog ran 208 expand and seven contract migrations. Ordered SHA-256 was
`631e5c404503a40735599179cea816510f681a640e5502e99538fe605a03c14a`. Clean PostgreSQL 17.12 observed
626 functions, 75 policies and 610 indexes, with inventory SHA-256
`55b4bc08362010e3bc73f274afda7c1d8b49e0ecda939e91a81061ef795d8c6e`. The comparison against 205
expand migrations found four expected projection changes and one new authenticated-only assisted
detail RPC. All earlier catalog identities and effective grants remained present.
Native Supabase observed the same structural delta, with managed catalog SHA-256
`1e778e084a04c17407cd5b8bb0ef6f18bf27c155c917099c4511df56433786aa`.

The `d166394` catalog ran 210 expand and seven contract migrations. Ordered SHA-256 was
`758f35d5cd85a9a8750ef7fc6f5a76c4007340082ec89e7646f7a4cfbc52aa49`. Clean PostgreSQL 17.12 observed
628 functions, 75 policies and 611 indexes, with inventory SHA-256
`a4434b7d5cb2a697e1c59a5d45fda64a84755be00753bed9d7fa2ed804f63e03`. The comparison against 208
expand found two authenticated-only scoped document RPCs and one valid register index. All prior
catalog identities were present.
Native Supabase observed the same structural delta, with managed catalog SHA-256
`39f2e17230f850746b4366d78f3f81fbf3039aef8f870cf043dd14a5745f7664`.

The `d8691fa` catalog ran 212 expand and seven contract migrations. Ordered SHA-256 was
`443ba61c7df3cff57b7747273c333ae2e9f01907f8663a8f23a5afeef5264bcf`. Clean PostgreSQL 17.12 observed
631 functions, 75 policies and 612 indexes, with inventory SHA-256
`c0c78ba9f9eb210b46366f2db9838d2473941e8659c79e1d8d2353a0eefdce60`. The comparison against 210
expand identified the import source page and its private context helper, the scoped document
recipient picker, and the import source page index. Existing catalog identities and definitions
matched. Execution of the new routines was limited to `authenticated`. Import source paging ran
with the caller's privileges under the existing document row policies. The disposable native
Supabase comparison observed the same structural delta, with managed catalog SHA-256
`99c7131d1f822926f1840203dc29877be3e05817ff0b9ab5e5aa47538077f6d2`.

The `bf4917f` catalog ran 214 expand and seven contract migrations. Ordered SHA-256 was
`456cf070ac044f51a250c1e533d750bf5ee4906be50b28518dc8638f120d064d`. Clean PostgreSQL 17.12 observed
633 functions, 75 policies and 614 indexes, with inventory SHA-256
`b7c4c6bf5f232e0158f20c9dbc4652ac093af81815540e17e5db6fa3b7b537c4`. The 212-to-214 comparison added
the authenticated import and property register routines and their paging indexes. Existing catalog
identities and definitions matched. Import paging uses the caller's row policies. Property paging
checks the operator's existing property permissions before calculating counts. The disposable native
Supabase catalog observed the same delta with SHA-256
`df83f849b894264ee5ad00ed91948e52a600c7892ac72ee43fdf250c5e2dc2df`.

The `2cc5d6f` catalog ran 215 expand and seven contract migrations. Ordered SHA-256 was
`44f8bf8ffba1a133b0032f4841ef93355d1bc4a34e3cc0b2db80c78f882178f3`. Clean PostgreSQL 17.12 observed
634 functions, 75 policies and 614 indexes, with inventory SHA-256
`813df284a008c11f3a9c2dcd78c8d4ff3b6e92ad9dce35becaa5a1714e23dc2a`. Both local catalogs added only
the authenticated property workspace reader. The disposable native Supabase catalog SHA-256 was
`5aa4332fc94a1965608f978e053c8d9cd5a997bf7e0a34acd677dbfc9354a7a0`.

The `25a9e64` catalog ran 217 expand and seven contract migrations. Ordered SHA-256 was
`b578856cbfb8d60b6d74599cac0f17483daee0764bfcacef8e7f8167744235c2`. Clean PostgreSQL 17.12 observed
634 functions, 75 policies and 614 indexes, with inventory SHA-256
`ac3b1fe5f8473e05aa69e4e633fe274f49cd1193bd3a63d7f702698222a29586`. The clean and disposable Supabase
catalogs reported exactly three definition changes, for the property workspace projection, owner
statement finalization and owner remittance. Signatures, grants and other inventory entries matched
the 215 checkpoint. The disposable Supabase catalog SHA-256 was
`8368c2583a4a04683e6d02af6909c9157168d4a6ef59abf6d205a183790f102f`.

The `2132e03` catalog ran 220 expand and seven contract migrations. Ordered SHA-256 was
`4db7a28140778b40d5c7b58fc6d4e3e4c2cbf68404f970b7cd83a3c9bfa2b85c`. Clean PostgreSQL 17.12 observed
637 functions, 75 policies and 615 indexes, with inventory SHA-256
`e12c55bcbf410ccb2b041f5f53dd73fdcafaf21f7248e8c846b37326280076e4`. Both catalog comparisons
reported the expected dashboard and closure-readiness definition changes, three new readers and
one owner statement series index. Existing signatures and grants matched the 217 checkpoint. The
disposable Supabase catalog SHA-256 was `29bd0df95425125d1b6088558e3b54f1e6dc0fc450f6a3ed7efc2a85173d9253`.

The `c964038` catalog ran 222 expand and seven contract migrations. Ordered SHA-256 was
`c47fb0d5f94c191beb8f284110eee3b6d82fbb356b084eb21470130c4f5279e7`. Clean PostgreSQL 17.12 observed
640 functions, 75 policies and 615 indexes, with inventory SHA-256
`ee55afd241a8ac514eb4729f4cf61448f8a0b50aa6f6dffd658879d229ef6bf0`. Both catalogs added the private
resident directory context helper and the authenticated resident directory and archive review history
readers. Every other inventory entry matched the corresponding 220 checkpoint. The disposable
Supabase catalog SHA-256 was `1b015df8d7e05a59f1348dcbe8fcddbcbebd6893c0b315e3cf1173a647d13ab6`.

The `39cca0c` catalog ran 223 expand and seven contract migrations. Ordered SHA-256 was
`071f1d3437d6fae158a520978ea4ded44fb5b33a811c1aa04f085750d03a6d71`. Clean PostgreSQL 17.12 observed
642 functions, 75 policies and 615 indexes, with inventory SHA-256
`4c920874dd15d48dc822abcf7ea69682cb2d98f440c8971354cf9072a9030a5c`. Both catalogs added the private
professional lease picker context function and its authenticated selector RPC. Every other inventory
entry matched the corresponding 222 checkpoint. The disposable Supabase inventory SHA-256 was
`4dc84120d45536d6ee8d49a348bb24132c7a7ea6389d4fbac4f4bc46797ce807`.

The `f9006d0` catalog ran 225 expand and seven contract migrations. Ordered SHA-256 was
`e0825881c51e4410343dcb50e25a9e5fd4a8414df3ae9babbc4f010b564bf903`. Clean PostgreSQL 17.12 observed
645 functions, 75 policies and 616 indexes, with inventory SHA-256
`08f3d4dbc9040e1a6d95f4e7e9fe8af2efdaa98d62d4e65009cc5762e2343a6b`. Both catalogs added the private
standalone signing context helper, its authenticated picker, the authenticated vendor history reader
and the private vendor settlement paging index. All existing catalog entries matched their 223
inventories. The disposable Supabase inventory SHA-256 was
`a366fb5ee53497badb33b77f91dc14daa1712fcef80f26c2583dc910df9bffc3`.

The `e8b97c0` catalog ran 227 expand and seven contract migrations. Ordered SHA-256 was
`a84086307d24b1be8bf88a59531d0f7e82e22f423bcdde272a11678d44376315`. Clean PostgreSQL 17.12 observed
647 functions, 75 policies and 616 indexes, with inventory SHA-256
`e3420f1a13e8ff4fea0ffd6fd5a37755c489bdcd93b6a082bf651725c8ec3856`. The disposable Supabase inventory SHA-256
was `b31161f7e0c86ab1607d835a6e4dcad90721ff77dca811bbffc765b7ffd2b562`. Both catalogs added only the
authenticated draft inspection evidence and finalized owner statement readers. Existing definitions,
grants and policies matched the corresponding 225-migration inventories.

The `f41e3fa` catalog ran 229 expand and seven contract migrations. Ordered SHA-256 was
`a408a81b34e122eaa25fb157ba0c532074509d16cfdac2fa28f4632d372ddeb9`. Clean PostgreSQL 17.12 observed
647 functions, 75 policies and 616 indexes, with inventory SHA-256
`d618b416f8a8f096ae9617884fad3ea392fee1b95cbdca892b18ade9951d6259`. The disposable Supabase inventory SHA-256
was `fb0a04c3d73a794ee32ca02a8d45e3529be9fdd8d10415c10e05c641b521ca07`. Both differed from their 227
inventories only in the two existing function definitions that read operational follow-ups and the
scoped operator payment detail. Their effective grants and security modes matched.

The `962c712` catalog ran 232 expand and seven contract migrations. Ordered SHA-256 was
`a7941b13edc1c7fb7812a1eeb76e99ec71c0903f6224d23cf0d52596f9ff80b1`. Clean PostgreSQL 17.12 observed
649 functions, 75 policies and 616 indexes, with inventory SHA-256
`3148474ee5143f0c04af91b696d1e2af6b6bd1e64cface2fe589fdc521f5d2be`. The disposable Supabase inventory
SHA-256 was `7f13f5e5deaae9460a71a2c603f7bdda818d1698cc0c95fe69cdf65cc171ab1e`. Both catalogs added the
two authenticated scoped readers for owner history and management PDFs, and changed the existing
application signing recovery projection. Its effective grants and security mode matched the
229 inventories. All other catalog entries matched.

At `2fb3c7f`, PostgreSQL 17.12 replayed 239 expand and seven contract files with ordered SHA-256
`c4dd6c8ef266937a697cac8fe0f7c5be960ac44500d4cbfe7dd3ac7741be2a57`. The v2 regression detected
four separate changes to the same test objects. These changed a view's query with the same columns,
its invoker option, its owner and a function owner. The existing grant, function definition and
Storage policy assertions also passed. Removing the test objects restored the original inventory.
The archived managed v1 catalog remained comparable under the updated CLI. All 11 ledger tests
passed, including the native combined capture. The Cloud evidence manifest has SHA-256
`579323a0f7add2ff04475c587daf444a30f91bb6d5ca641903f44de85f5604ce`.
[Native catalog regression](../../scripts/validate-schema-inventory-postgres.mjs) · [Ledger tests](../../scripts/reconcile-migration-ledger.test.mjs)
