# Crecy architecture handoff

Continue the December architecture buildout in `kkoly10/Property-management-`.
Use `integration/crecy-architecture` for the GitHub handoff. The Cloud source
branch is `codex/crecy-architecture-buildout`, based on `main` at
`2255ceed20aac4144c3421201d1a846dc7266419`. The last application
revision qualified in Cloud is `bbab5274db21b654a1c1b1338ab605d37c532f2c`.
Read the repository rules, authoritative specification and acceptance tracker
before extending the implementation. [Agent rules](../../AGENTS.md) ·
[Authoritative specification](../crecy-v4/00_READ_ME_FIRST.md) ·
[Acceptance tracker](./CRECY_COMPLETION_EVIDENCE.md)

## Evidence already available

Cloud receipts use their original revision IDs. The GitHub history uses the
account's no-reply address in place of its protected commit email, with
identical trees and preserved ancestry. The GitHub equivalent of the
qualified application is `27fa9f357ae30e57d55235e6c84273a23b56f542`.
[Cloud-to-GitHub revision map](./CRECY_BUILDOUT_COMMIT_MAP.tsv)

| Scope | Evidence |
|---|---|
| Application and connected browser | `bbab527` passed 2,641 unit tests in 355 files, TypeScript, scoped lint, migration and schedule checks, 25 required connected cases plus the focused inspection case, four PostgreSQL readbacks, and configured HTTPS at 390px and 1280px. [Connected report](./CONNECTED_E2E_VERIFICATION_REPORT.md#inspection-comparison-recovery-on-292-migrations) |
| Migration and recovery | PostgreSQL 17.12 independently reopened the populated backup after upgrading to 292 expand and seven contract migrations. The drill verified 158 populated relation fingerprints, 30 linked record sets, three balanced journals and three objects in two private buckets. The current application has the same migration plan and 480 identical native input entries. All ten native concurrency cases passed again on `bbab527`. [Restore evidence](./RESTORE_RUNBOOK.md#cloud-292-migration-backup-and-independent-restore-on-december-15-2026) · [Concurrency evidence](./CRECY_COMPLETION_EVIDENCE.md#latest-local-qualification) |
| Offline browser | `1b8203d` passed 388 cases and 41 route probes. The subsequent inspection retry runs in the signed-in, finalized-report path and has its own connected evidence. [Offline qualification](./CONNECTED_E2E_VERIFICATION_REPORT.md#local-browser-qualification-on-292-migrations) |

The tracker maps findings D01–D16, onboarding UX-01–UX-12 and acceptance cases
T01–T30. It reports product, runtime, public launch, provider and integrated
launch readiness separately. Evidence manifests are recorded with each run.
Use the checked-in fixtures to regenerate evidence if a new Cloud session starts
without the earlier scratch workspace. [Readiness layers](./CRECY_COMPLETION_EVIDENCE.md#readiness-layers) ·
[Local qualification commands](./CRECY_ARCHITECTURE_BUILDOUT.md#run-the-qualification-locally)

## Work to resume

1. **Local product gaps.** Compare the current tracker with W0–W8 before each
   change. The backlog includes remaining operational registers, later inventory
   and rental setup, and broader responsibility handoffs. Reuse the existing
   organization and property access rules, idempotent ledger commands, and
   direct connected-operator charges. [Buildout by workstream](./CRECY_ARCHITECTURE_BUILDOUT.md)
2. **Product and accounting decisions.** Record the approved first-time signing
   roster and authority, guarantor and delegated signer rules, funded no-show
   clearance and historical payer access, household changes and rolling renewals.
   Resolve the initial autopay jurisdiction, rail and mandate, management fees and
   corrections, assisted activation and workspace transfer, final archive custody
   and retention, paid downgrade policy, and localized commercial and legal copy.
   [Decision register and open gates](./CRECY_COMPLETION_EVIDENCE.md#decisions-and-external-evidence-still-required)
3. **Provider certification.** Obtain approval for the dedicated Stripe Connect
   test environment and first rail. Exercise real test Checkout, provider-generated
   webhooks and reconciliation with exact ledger readbacks. Verify the approved
   test mail and scan paths, and certify platform subscription billing separately.
   [Provider activation](./LAUNCH_RUNBOOK.md#4-provider-activation)
4. **Hosted migration and release.** Refresh the read-only ledger and catalog
   capture for the intended stage. The last recorded comparison found 179 hosted
   ledger rows, one missing canonical identity, 53 unexpected identities and 15
   routine body differences. Resolve their provenance, including the eight
   remaining retained statement sources and shared placeholder digest. Verify
   hosted backup and Storage recovery in an approved isolated target. Measure
   representative throughput, queue lag and provider costs and record approved
   budgets. Follow the approved expand, compatible application, worker drain,
   contract and rollout sequence in the runbook. [Hosted migration preflight](./MIGRATION_LEDGER_PREFLIGHT.md#december-14-hosted-recheck) ·
   [Release order](./LAUNCH_RUNBOOK.md#2-deploy-order)

Git pushes to `main` are connected to Vercel Production. The last observed
ready production revision was `2255ceed`. The two handoff branches disable
Vercel Git deployment in the repository configuration. Integrate with `main`
when the approved release stage can safely publish the compatible application.
[Release order](./LAUNCH_RUNBOOK.md#2-deploy-order) ·
[Vercel Git configuration](https://vercel.com/docs/project-configuration/git-configuration)
