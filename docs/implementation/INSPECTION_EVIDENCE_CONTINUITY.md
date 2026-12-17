# Connected inspection evidence and repair

This local qualification drives one finalized move-out report through operator upload, two resident responses, a linked maintenance request, and a recipient-specific external deposit notice. It uses Chromium, Supabase Auth and private Storage, and PostgreSQL 17 on a disposable stack. The product snapshot was `40eb760dccb72e29bdb1a76893db47e8bdc26044` with all 191 expand and seven contract migrations. The ordered migration SHA-256 was `aad4395391706ff7192dbc5bc2f541bd0cf6543b797861e749d8f343021f3102`. [Browser scenario](../../e2e-local/inspection-continuity.spec.ts)

- The operator uploaded a real PNG through the deposit register. Quarantine blocked inspection attachment and download. A synthetic scanner result passed through the fenced worker commands, then the operator pinned the exact version to the report and downloaded bytes with the matching SHA-256. Both resident sessions were denied that private download.
- The operator shared the finalized report with two named residents. Each received their own delivery URL. One disagreed and the other acknowledged receipt. Their comments remained separate. A direct cross-recipient attempt to open the other delivery was denied.
- An operator created a maintenance request from the exact finalized finding. The linked case carried the unit and the supplied repair instructions. Its stored request contained no household attachment or resident comments.
- The operator entered a $25 synthetic external deduction against the same pinned image and shared its notice with the resident who disagreed. Only that resident saw the notice. The resident pages preserved their independent decisions and omitted private file, deposit-entry, and custody references. The workflow produced no new journal entries or accepted mail receipts. The deposit notice and the disagreement rendered at 390 px without horizontal overflow.

Use a disposable loopback Supabase stack with private Storage enabled and the same local database and API variables as the maintenance estimate qualification. Build the application with those variables, then run `pnpm exec playwright test --config=playwright.inspection-continuity-local.config.ts`. The app runs on port 3129. The scanner outcome and external deposit activity are synthetic, and the test uses no external transport. [Local configuration](../../playwright.inspection-continuity-local.config.ts) · [Shared environment instructions](./MAINTENANCE_COST_APPROVAL.md#local-estimate-reapproval-proof)

## Retrying an unavailable comparison

The selected finalized report and its linked evidence remain available if
the previous-report lookup fails or returns an invalid report. The retry
reopens the same inspection with a fresh GET under the current workspace and
property authority. A successful lookup with no earlier finalized report
keeps the comparison absent. Only finalized inspections request a previous
report.

On `bbab527`, the connected fixture at 390px temporarily removed only the
comparison routine's execute grant in the disposable database. The report
and pinned evidence stayed visible. After the original grant was restored,
a keyboard retry opened the same finalized report and recovered the exact
move-in notes and checklist. Both reports and the linked evidence record
matched the pre-read snapshot.
[Exact browser evidence](./CONNECTED_E2E_VERIFICATION_REPORT.md#inspection-comparison-recovery-on-292-migrations)

## Recovering an unconfirmed repair request

With the form open, the operator can retry the same finding, title and
instructions after an interrupted response. The action checks the original
operator and workspace and confirms that the authorized inspection list
links the returned maintenance request to the exact finding.

At `e621fa6`, Chromium dropped the reply after PostgreSQL committed the
repair. The exact retry returned the original request. The operator opened
its maintenance page from the inspection and saw the original instructions.
The linked finding left the new request choices. PostgreSQL retained one
repair, one audit and one outbox event, and the finalized report and both
resident responses matched the originals.
[Connected qualification](./CONNECTED_E2E_VERIFICATION_REPORT.md#integrated-local-qualification-on-e621fa6)

## Recovering an unconfirmed deposit correction notice

The operator can retry a deposit notice after its confirmation is interrupted.
The form retains the exact reviewed scope and explanation and shows success
only after the response matches that submission. The existing notice command
reuses the original receipt for the same inspection delivery, deposit entry
and explanation under current authority.

At `9e26425`, Chromium dropped the reply to a committed correction notice.
It retried the exact reviewed fields and displayed confirmation for the
original notice. PostgreSQL verified one notice, audit and outbox event and
unchanged deposit and journal rows. The addressed former resident read the
correction and the original notice. The other resident was denied the exact
correction delivery. [Exact connected qualification](./CONNECTED_E2E_VERIFICATION_REPORT.md#deposit-notice-and-manual-payment-recovery)

## Exact draft attachment options

The draft inspection picker pages scoped clean versions and searches their titles and filenames.
An exact eligible version can be restored independently of the current filter. Candidate rows
show version metadata. The existing attachment command validates the selection again and pins its
content hash, and the linked evidence section opens that exact version.
[Draft evidence migration](../../supabase/migrations/20261204022680_page_condition_inspection_evidence.sql)

The PostgreSQL 17.12 fixture reproduced the previous 30-row ceiling with 53 eligible versions whose
titles were identical. The new reader returned all 53 in three pages and recovered the exact
off-page version by filename. It checked current draft and tenancy scope, a cursor invalidated by
attachment, exact older clean revisions, and read-only access to the finalized links. The existing
command replayed the same attachment, refused a thirteenth file and retained all 12 pinned versions
on finalization. [Native fixture](../../scripts/validate-inspection-evidence-picker-postgres.mjs)

At `e8b97c0`, the 390px connected case browsed 34 tied choices in pages of 25 and nine, reopened an
exact off-page version on reload, and found it by mixed-case filename. Other-unit and other-tenancy
choices were excluded and refused by the attachment command. The normal draft action pinned the
same private PDF bytes before and after finalization. The original continuity case also passed
on this build. [Browser picker case](../../e2e-local/inspection-evidence-picker.spec.ts) · [Connected verification](./CONNECTED_E2E_VERIFICATION_REPORT.md)

## Professional inspection appointments

The tenancy inspection register supports one open appointment per purpose for the exact professional tenancy episode. The operator selects a property-local time and may name a staff member with current lease-management authority for the property. The command stores the local time, its time zone and the resolved instant, and refuses nonexistent and ambiguous wall times. The operator can reschedule, cancel, or link an exact finalized report of the same episode and purpose. Existing possession, observation, and payment commands retain their own rules.

The closure review counts open appointments. During `closing`, staff can resolve existing appointments. Final `closed` status retains historical reads and exact authorized replay. Native PostgreSQL verified daylight-saving gaps and repeated times, including a half-hour transition, revoked assignment, exact report linking, real handback, final-state denial and one sanitized outbox record per action. Earlier owner readiness receipts kept their original counts. [Native fixture](../../scripts/validate-inspection-appointments-postgres.mjs)

The `4aed410` product with the exact `c341f9b` appointment scope passed both Chromium inspection cases against 198 expand and seven contract migrations. The ordered migration SHA-256 was `cf04e99c6435fcaaaf65294c8863e3261c7622f92d9d85bf3f5c38e51bd68766`. A 390px browser set to Los Angeles saved a New York property time, then reloaded, rescheduled and canceled it. Other-property staff were denied. The three actions produced three sanitized outbox records and the mail-job count stayed unchanged. The existing inspection evidence and deduction case also passed. [Connected fixture](../../e2e-local/inspection-continuity.spec.ts)

At `f41e3fa`, the 390px browser also opened the exact scheduled appointment from Follow-ups. The
row showed the saved New York time and linked to the exact appointment card. Other-property staff
saw their normal queue without the appointment. Cancellation removed the row and the mail-job
count stayed unchanged. Native PostgreSQL reproduced the missing row, then paged 32 scheduled
appointments in 30 and two. It preserved the original work-order row, retained scheduled work
during closure, and rejected stale or out-of-scope appointment cursors.
[Connected fixture](../../e2e-local/inspection-continuity.spec.ts) · [Native fixture](../../scripts/validate-inspection-appointments-postgres.mjs)


On the exact `e0cc0ef` build with the checked-in `8f37511` fixture, the operator recorded actual
handback, then recorded a $75 external refund against the original receipt through the closeout
register. It showed zero still held. The designated former resident reopened the same finalized
report in the portal and saw both the prior $25 deduction and refund notices. The other resident
could still see their report and their own response. The other resident was denied the first
recipient’s link. The report retained its original evidence link, and row readback matched all
three prior deposit entries. Neither the refund nor the notice changed the journal.
[Former resident browser fixture](../../e2e-local/inspection-continuity.spec.ts)
