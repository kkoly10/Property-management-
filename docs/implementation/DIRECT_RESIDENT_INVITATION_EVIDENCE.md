# First portal access after direct lease activation

## Spanish resident home on December 11, 2026

The exact `469a79ed24026b100fc47f4d5eec256e5051024f` build passed the connected
invitation case on the 262 expand migrations and seven staged contracts. The
invited resident accepted in Mexican Spanish and opened `/home?lang=es-MX`.
The home screen showed Spanish labels for the exact rental and retained the
recorded USD currency. From that screen the resident opened the document
register and downloaded the pinned lease PDF with the original SHA-256. An
unrelated account received 403 when accepting the invitation and 404 when
requesting the PDF.

PostgreSQL recorded one relationship activation audit and one outbox event.
The Spanish invitation job stayed queued and all five provider counters
stayed at zero. The disposable stack stopped. The evidence seal has SHA-256
`7fecee3d014204ce87414f1cf4283b765abb57aef8ccd88dbdcc83fd44d59cca`.
[Connected fixture](../../e2e-local/direct-resident-invitation.spec.ts)

## Initial connected qualification

On December 10, 2026, one connected Chromium test passed against application revision
`d8691facf9b6d964bc6f33d55c1d22adbc725026`, native PostgreSQL 17.12, and 212 expand
migrations plus seven contracts. The migration manifest SHA-256 was
`443ba61c7df3cff57b7747273c333ae2e9f01907f8663a8f23a5afeef5264bcf`.

- The professional owner chose a specific clean version of an externally signed fixture PDF
  and recorded the lease through the normal wizard. The exact household and tenancy existed
  with zero rental applications and no Auth account, invitation, or relationship for the renter.
- **Invite to portal** created one pending invitation for the exact resident person, one unconfirmed
  local Auth account, and one address-bound queued job. A separate authenticated account received
  `403` when it attempted to accept the invitation.
- The test rendered that private queue job with the production template and opened the
  generated link in a separate mobile browser. Local Auth verified the intended account.
  The relationship and document access became active after explicit acceptance. PostgreSQL
  recorded one activation audit event and one outbox event.
- The resident saw their home and downloaded the exact signed PDF with a matching SHA-256.
  The other account received `404` without a download redirect.

The fixture uses synthetic PDFs and a deterministic scan result for its exact file. The email
rendering receipt records the content hash and the queue identity. The job stayed queued and the
five provider counters and preexisting synthetic relay receipt matched before and after. The
standalone first-time signing flow remains a separate capability from this portal invitation.

For a repeat run on a disposable native Supabase stack, supply the local Auth and Storage keys,
`CRECY_E2E_SUPABASE_ORIGIN`, and `CRECY_DIRECT_RESIDENT_E2E_DB_URL`. Use a connected production
build with the stack's loopback API configuration. Run
`pnpm exec playwright test --config=playwright.direct-resident-invitation-local.config.ts`.
The default app origin is `http://127.0.0.1:3245`. Set `CRECY_DIRECT_RESIDENT_E2E_OUTPUT` to
retain the credential-free JSON readback in a private directory. [Browser test](../../e2e-local/direct-resident-invitation.spec.ts)
