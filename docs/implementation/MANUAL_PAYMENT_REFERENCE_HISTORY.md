# Manual payment reference history

The operator payment detail shows the prior and corrected external reference for a recorded metadata correction. The timeline uses the exact payment and its immutable correction audit event. An explicit removal appears as **Cleared**. A metadata correction with an unchanged reference or incomplete historical evidence keeps its existing summary.

The reference change requires current `finance.manage` for the payment’s actual property in the selected workspace. Read-only staff still see the existing correction summary. The resident receipt continues to show the payment’s current external reference, the exact original receipt ID and amount, and current allocations. The historical values are excluded from the receipt, payment register, and CSV export. [Scoped projection](../../supabase/migrations/20261204022710_project_manual_payment_reference_correction_history.sql)

The native fixture exercises the former tenancy’s recorded manual check, an exact correction replay, an intervening note-only correction, the reference removal, and an incomplete historical audit row. It checks property and workspace scope, read-only and resident projections, and exact equality of the retained journal, receipt and allocations. The connected repeat-tenancy fixture drives the normal correction form on the former household’s final check and opens the original receipt after the correction. [Native fixture](../../scripts/validate-manual-payment-reference-history-postgres.mjs) · [Connected fixture](../../e2e-local/repeat-tenancy.spec.ts)

PostgreSQL 17.12 replayed 229 expand and seven contract migrations under ordered digest `a408a81b34e122eaa25fb157ba0c532074509d16cfdac2fa28f4632d372ddeb9`. The synthetic $1,100 check retained its receipt, balance, allocations and journal. Two genuine reference changes appeared, three accepted corrections each emitted an event, and replay returned the committed correction. The scoped TypeScript check, ESLint, and 29 focused tests passed.

At `f41e3fa`, Chromium applied two corrections to the former household's check through the regular
operator form and recovered the original reference, the replacement, and the explicit clear. The
scoped read-only staff view omitted the values. The former resident could reopen the exact original
receipt, and the successor was denied. Readback matched the original receipt, amounts, allocations
and balanced payment journal. All provider counters stayed at zero.
[Connected verification](./CONNECTED_E2E_VERIFICATION_REPORT.md)
