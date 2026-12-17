# Contract releases

`supabase/migrations/` holds the expand sequence. Before a hosted expansion, reconcile the exact
target ledger and catalog with the reviewed phase, then verify recovery and compatibility for the
approved migration list. The contract files in this directory are staged separately.
[Launch runbook](../../docs/implementation/LAUNCH_RUNBOOK.md) · [Migration ledger preflight](../../docs/implementation/MIGRATION_LEDGER_PREFLIGHT.md)

Each contract retires a previously supported surface or schema assumption. Keep these files
outside the expand path so the release can verify compatible callers before each retirement.

## The release procedure

Use the approved release record to select the precise expand prefix and pending contract files.
Verify the required prerequisites and target aliases for each ordered step.

1. **Expand.** Apply the approved expansion list and verify the exact stage.
2. **Deploy.** Ship the application build that uses the replacement surfaces.
3. **Verify.** Confirm the deployed callers use the replacement RPCs. Finish or recover old
   worker claims where the contract changes settlement.
4. **Contract.** Apply the approved file after its target checks pass.
5. **Verify again.** Compare the resulting catalog and repeat the affected scope and denial checks.

Keep the compatible build and a reviewed forward-recovery path available through contraction.

## Release sequence for `20260918130000_phase_8_retire_invitation_email_marks.sql`

This historical contract retires `mark_staff_invitation_email_sent` and
`mark_relationship_invitation_email_sent` from `service_role`. Earlier invitation routes depended
on both functions. Use the steps below only if the reviewed target still needs this contract,
and verify mail behavior with authorized test recipients.

1. **Verify the production migration ledger.** Confirm which migrations the target project has actually
   applied, and that `20260918120000_phase_8_invitation_email_delivery.sql` is not among them yet.
   Confirm you are pointed at the right project first — see the runbook's §1 note on the project ref.
2. **Apply the additive migration only:**
   `supabase/migrations/20260918120000_phase_8_invitation_email_delivery.sql`.
   It is additive — new overloads, a new `service_role`-only attach command, a new delivery-state
   helper, a widened scrub trigger. The running application is unaffected by all of it.
3. **Keep the old grants during expansion.** Establish the replacement workflow before retirement.
4. **Deploy the compatible application build** authorized in the release record.
5. **Verify the new architecture is actually in use**, not merely built: send one staff invitation and
   one relationship invitation against the target environment, and confirm the queued job carries
   `authTokenHash`, that the rendered link points at `/auth/confirm` on the recipient's own origin, and
   that no call to `mark_*_invitation_email_sent` remains in the deployed route code.
6. **Apply the contract migration:**
   `supabase/migrations-contract/20260918130000_phase_8_retire_invitation_email_marks.sql`.
7. **Verify again immediately.** Send one more invitation of each kind and confirm delivery state still
   advances to `sent` through `complete_notification_job`. This is the step most likely to surface a
   caller nobody knew about, and the window to notice is right after it runs.

Step 6 cannot be undone by re-running anything here; restoring the grants requires a new forward
migration. Steps 1–5 are all repeatable.

## Contract files and required evidence

| File | Removes | Verify first |
| --- | --- | --- |
| `20260828130000_phase_8_close_unscoped_operator_surfaces.sql` | Authenticated execution of unscoped collection RPCs and browser organization creation | Explicit workspace readers and server-bound creation |
| `20260918130000_phase_8_retire_invitation_email_marks.sql` | Two legacy mark-as-sent grants from `service_role` | Worker-based staff and relationship invitation settlement |
| `20261122072946_retire_unbound_signing_and_broad_download.sql` | Unreviewed signing, sibling or nonclean downloads and declines of signed deliveries | Exact reviewed signing, clean delivery reads and certificates |
| `20261122143918_retire_implicit_payment_export.sql` | Execution of the implicit payment export | Scoped export with workspace, property, book, date and MFA checks |
| `20261122144145_retire_unfenced_queue_settlement.sql` | Four legacy queue settlement grants from `service_role` | Fenced scheduled and manual workers and recovered old claims. [Worker recovery](../../docs/implementation/RUNTIME_WORKER_RECOVERY.md) |
| `20261122144712_enable_independent_tenancy_episodes.sql` | Two unit-only setup writers and superseded uniqueness rules | Exact setup IDs, compatible applicant handoff and episode restrictions |
| `20261123060522_retire_unapproved_application_agreement_issue.sql` | Authenticated execution of the legacy application agreement issue RPC | Compatible sender, exact historical executed agreements and independent signing |

## Tenancy episode release sequence

1. Confirm `btree_gist` is available and apply `20261122144708_tenancy_episodes_and_temporal_guards.sql`. Both old uniqueness rules still apply. The new date and physical-possession guards must exist before removing either.
2. Deploy and smoke-test the compatible app. Check existing episode read, resume, activation and applicant handoff with exact IDs. Retain the verified compatible build after contracting.
3. Apply `20261122144712_enable_independent_tenancy_episodes.sql`, then verify a distinct successor draft, nonoverlapping future reservation, overlap denial, delayed possession and old receipt access. Reinstating the old uniqueness rules is unsafe once separate drafts or reservations exist; repair forward.

## Signing release sequence

1. Apply the additive `20261122072817_signing_review_and_access.sql` migration. Existing delivery, acknowledgment, download, and signature paths still work with the previous application.
2. Deploy the compatible build and verify its server credential calls the guarded write. Verify an ordinary delivery, an explicit signature request, review of the exact delivered version, a completed signature and replay, and a preexisting certificate.
3. Apply `20261122072946_retire_unbound_signing_and_broad_download.sql`. This step is required before treating the legacy signing and broad Storage paths as closed. Keep the compatible build deployed after contracting. Restoring a legacy grant or policy would require a separately reviewed forward migration.
4. Repeat the smoke checks with a recipient who holds only a delivery grant, and verify sibling and quarantined objects are inaccessible at the Storage boundary. Confirm the upload grant still permits upload verification before finalization.

Existing completed signatures and their certificates remain intact. Existing unsigned deliveries can still be acknowledged or downloaded when delivered. An operator who needs a signature on a previously delivered document can send a new delivery with the signature option selected.

## How this is verified

`npm run check` includes the migration guard. Use the exact native clean replay and populated
upgrade to verify the ordered expand and contract catalog before a release, alongside the
connected caller and scope tests. [Restore evidence](../../docs/implementation/RESTORE_RUNBOOK.md) · [Connected verification](../../docs/implementation/CONNECTED_E2E_VERIFICATION_REPORT.md)
