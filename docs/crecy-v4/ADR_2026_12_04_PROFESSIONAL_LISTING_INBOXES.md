# ADR 2026-12-04 — professional listing and prospect inboxes

## Decision for local product review

Professional workspaces use the existing listing engine for exact units already in their portfolio. The current verified organization owner with property authority manages drafts, publication, visibility and share links. Publication uses an unlisted share link first. Search visibility requires a separate explicit decision. Public detail, search, media and contact use the same listing date and workspace eligibility rules.

Professional listings receive verified questions and tour requests. Property-scoped staff handle those queues through their existing leasing or property permissions. A prospect notification prefers the listing creator if they remain eligible, then the earliest eligible owner for the same property. Claiming a queued professional prospect notification rechecks its addressed owner and exact case before releasing contact details to the mail worker.

The initial slice exposed questions and tours on professional listings. The contact application and lease conversion decisions below extend that scope.

The existing four operator/relationship surfaces and rentals host remain in use. Professional operators enter leasing from the exact unit in the property workspace. Homeowner quick-create and the self-managing application flow keep their existing entry points. This implementation adds no eligibility claim for a professional launch.

## Verification

The embedded fixture covers professional owner publication, named-property staff inbox access, professional application denial, verified inquiry and tour, recipient fallback and stale recipient suppression, clean-media projection and discovery opt-in. Connected browser, notification provider and production certification require separate evidence.

## Contact applications and lease conversion

Professional listings now accept verified contact applications through the shared listing and identity flow. Professional applications collect contact details and rental preferences. Staff with existing property or lease authority can review the exact unit's verified queue. Staff with both lease and document permissions can prepare its unsigned lease draft. A verified workspace owner explicitly takes over the exact draft, reviews its terms and uses their existing authority to issue the signing request and activate the tenancy. Takeover records a new draft revision and leaves the prior preparer outside the draft's edit scope.

Lease setup opens from the exact application, preserves the approved terms and PDF, and activates only after the executed agreement is filed. Each named co-lessee may use an existing verified account or verify their own address through a separate invitation. The issuing owner can recover each open invitation independently. Applicant document intake, screening and delegated execution authority require separate decisions.

Professional draft preparation, draft saves, owner takeover, and application
agreement issuance use the shared staff-authority write fence before acquiring
unit and setup locks. Each command rechecks the property scope after waiting.
An earlier authorized draft survives a later revocation and can be taken over
through the owner review. The native fixture covers both commit orders, a stale
repeatable-read snapshot, and rejection of a clean PDF from another workspace.
[Authority migration](../../supabase/migrations/20261204021940_serialize_professional_lease_authority.sql) [Native fixture](../../scripts/validate-professional-lease-authority-postgres.mjs)
