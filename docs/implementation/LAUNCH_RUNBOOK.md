# Crecy launch runbook

Use the December architecture plan to prepare the release record and evaluate each gate. Record
the expected environment, application commit, schema phase, and evidence before any hosted change.
The plan leaves live changes subject to separate approval.

## 0. Deployment and evidence

| Layer | Evidence to use |
| --- | --- |
| Cloud implementation | The completion ledger records the exact current build and open acceptance cases. Connected browser, clean replay and restore evidence use disposable test data. [Completion ledger](./CRECY_COMPLETION_EVIDENCE.md) · [Connected evidence](./CONNECTED_E2E_VERIFICATION_REPORT.md) |
| Hosted baseline | The December 10 read-only capture recorded deployment `dpl_92V2hLadcfoQsN9kMrmEf5Xz6Zvm`, source `2255ceed` and 179 migration rows in `tbivpbbejttacfcqeqia`. Recheck the aliases, current callers and same-snapshot schema before planning a change. [Hosted capture and drift](./MIGRATION_LEDGER_PREFLIGHT.md) |
| Recovery | The restore runbook records local PostgreSQL and Storage recovery and the observed hosted backup capabilities. A representative approved hosted restore remains a gate. [Restore evidence](./RESTORE_RUNBOOK.md) |
| Pilot readiness | The launch-layer spec defines the independent product, runtime, public surface, provider and end-to-end gates. Record the authorized scope for each. [Launch requirements](../crecy-v4/27_LAUNCH_LAYER_AND_RUNTIME_READINESS_SPEC.md) |

## 1. Environment variables

Set these on the Vercel project before the first production deploy. `NEXT_PUBLIC_*` values are inlined
into the client bundle at **build** time, so a value added after a build does not take effect until the
next one.

The Supabase project is **`tbivpbbejttacfcqeqia`** ("Property-management"). Dashboard paths below are
relative to `supabase.com/dashboard/project/tbivpbbejttacfcqeqia`.

Before any hosted operation, verify that the observed application deployment, proposed release
and database all name the same approved environment. The December capture covered
`tbivpbbejttacfcqeqia`. [Hosted capture](./MIGRATION_LEDGER_PREFLIGHT.md)

### Required for the app to work at all

| Variable | Where to get it | If unset |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | `https://tbivpbbejttacfcqeqia.supabase.co` — Settings → API → Project URL | The whole app runs in demo/preview mode with hardcoded sample data |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Settings → API Keys → the `sb_publishable_…` key (not the legacy `anon` JWT, and never the secret key) | Same |
| `SUPABASE_SECRET_KEY` **or** `SUPABASE_SERVICE_ROLE_KEY` | Either works — the first *usable* one wins, and a `replace_me` placeholder counts as unset. `SUPABASE_SECRET_KEY` is Settings → API Keys → **Secret key** (`sb_secret_…`). `SUPABASE_SERVICE_ROLE_KEY` is the legacy JWT the Supabase↔Vercel integration provisions automatically, so a linked Vercel project already has it | Invitation delivery and every worker route fail |
| `NEXT_PUBLIC_SITE_URL` | The **operator application** origin — production `https://app.crecyos.com`, no trailing slash. Also add it to Supabase → Authentication → URL Configuration → Redirect URLs, or email confirmation links break. This is NOT the marketing origin | Auth callbacks, secure document links, transactional mail links and Stripe return URLs are built from `http://localhost:3000` |
| `NEXT_PUBLIC_LIVING_ROOT_DOMAIN` | Resident root and community hostname classification | The host classifier defaults to `crecyliving.com` |
| `NEXT_PUBLIC_RENTALS_ORIGIN` | Public listing origin | The host classifier defaults to the rentals subdomain |
| `NEXT_PUBLIC_OWNER_ORIGIN` | Owner portal origin | The host classifier defaults to the owner subdomain |
| `NEXT_PUBLIC_MARKETING_ORIGIN` | The **marketing** origin — production `https://crecyos.com` | **Defaults to `https://crecyos.com`.** A build served from a `*.vercel.app` domain advertises canonicals for a domain that does not serve it. A malformed value now throws at module load rather than failing quietly |

`getPublicSupabaseConfig()` treats a value containing `your-project` or `replace_me` as absent, so a
half-filled variable degrades to demo mode rather than failing loudly. If the deployed app shows sample
data, that is the first thing to check.

### Required for scheduled work to run

| Variable | Where to get it | If unset |
| --- | --- | --- |
| `CRON_SECRET` | Generate it: `openssl rand -hex 32`. Vercel sends it to cron routes automatically as `Authorization: Bearer $CRON_SECRET` — you never call them yourself | **Every `/api/internal/cron/*` route stays closed.** Rent is never generated, no mail is drained, no document is ever scanned. The routes do not degrade to open — an unset or `replace_`-prefixed secret authenticates nothing |
| `CRECY_INTERNAL_WORKER_SECRET` | Generate it: `openssl rand -hex 32`. Deliberately separate from `CRON_SECRET` so a leaked scheduler credential does not also open the manual surface | Manual worker invocation is closed |

### Required for each provider

| Variable | Where to get it | If unset |
| --- | --- | --- |
| `CRECY_DOCUMENT_SCAN_RELAY_URL` + `_SECRET` | Your scanning service's endpoint; the secret is yours to generate and share with it | The scan route reports **503** and every uploaded document stays `quarantined` — unusable, which is the safe direction |
| `CRECY_NOTIFICATION_RELAY_URL` + `_SECRET` | Your mail relay's endpoint; the secret is yours to generate and share with it | The notification route reports **503**; jobs queue and are never sent |
| `RESEND_API_KEY` | Resend → API Keys. Also verify both sending domains — see *Transactional email* below | The bundled relay reports **503**; no invitation or notification is delivered |
| `SUPABASE_AUTH_HOOK_SECRET` | **Copy it from Supabase → Authentication → Hooks**, which generates it. Do NOT invent one — see *Transactional email* below for the format, which is not a plain random string | The Send Email Auth Hook answers **500**. Harmless while the hook is disabled; stops all authentication mail once it is enabled |
| `STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET` | Stripe dashboard → API keys (`sk_test_…`), and Developers → Webhooks → your endpoint → signing secret (`whsec_…`) | Payment routes report 503; manual payment recording still works |

### Stripe webhook endpoint

Create one endpoint per Stripe environment (sandbox, then live) at
`https://app.crecyos.com/api/internal/providers/stripe/webhook`, listening to **events on Connected
accounts** (rent is charged on each landlord's own Stripe account, so platform-account events never
carry a resident payment). Subscribe to all of these:

- `payment_intent.processing`, `payment_intent.succeeded`, `payment_intent.payment_failed`, `payment_intent.canceled`
- `checkout.session.completed`, `checkout.session.async_payment_failed`, `checkout.session.expired`
- `refund.created`, `refund.updated`, `refund.failed`
- `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`
- `payout.created`, `payout.updated`, `payout.paid`, `payout.failed`

The `payment_intent.*` events are the ones that post cash. Crecy deliberately ignores
`checkout.session.completed` for card payments and records the money only on
`payment_intent.succeeded`. An endpoint without the `payment_intent.*` events leaves every online
payment `pending` with its charge reserved; it fails quietly, because Stripe reports the events it
did send as delivered. This happened in the 2026-12-18 sandbox walkthrough. To recover, add the
events and resend each missed `payment_intent.succeeded` from the Stripe dashboard (or
`stripe events resend <evt> --webhook-endpoint <we_…> --account <acct_…>`). Replays are idempotent.

### Optional

`STAFF_INVITATION_TOKEN_SECRET` and `RELATIONSHIP_INVITATION_TOKEN_SECRET` are dedicated HMAC secrets
for invitation tokens. Omit them and `SUPABASE_SECRET_KEY` is used instead, which works; set them
(`openssl rand -hex 32` each) if you want invitation tokens to survive a rotation of the Supabase key.

### Deliberately not set

`CRECY_DEPLOYMENT_ENV` — Vercel sets `VERCEL_ENV` automatically and `production` always wins. An
unlabeled build is treated as production and fails closed. Setting this to anything other than
`production` **relaxes the legal-consent gate**, so it must never appear on a real deployment.

---

## 1b. Domains

For each origin, capture the deployment alias, DNS, TLS and route smoke result for the expected
build. The December alias capture identifies the production baseline for comparison.

| Origin | Purpose |
| --- | --- |
| `crecyos.com` and `www.crecyos.com` | Marketing and its canonical redirect |
| `app.crecyos.com` | Operator application and auth entry |
| `rent.crecyos.com` | Public listings |
| `crecyliving.com` | Resident root |
| `*.crecyliving.com` | Community portals within the configured rollout |
| `owner.crecyos.com` | Owner portal |

Vendor access remains reserved. [Alias capture](./MIGRATION_LEDGER_PREFLIGHT.md) · [Host classifier](../../src/lib/runtime/host.ts)

### Supabase Auth — required after the domains resolve

Supabase → Authentication → URL Configuration:

- **Site URL:** `https://app.crecyos.com` — the operator app, not the marketing site.
- **Redirect URLs:** add only the callbacks the flows actually use, e.g. `https://app.crecyos.com/auth/callback`
  and `https://owner.crecyos.com/auth/callback`. Do not add a broad wildcard for operator/auth callbacks.
- **Resident community callbacks.** Supabase supports wildcard redirect patterns; use the narrowest one the
  flow actually needs. Prefer a single-label subdomain plus the exact callback route —
  `https://*.crecyliving.com/auth/callback` — over an all-path globstar like
  `https://*.crecyliving.com/**`, which would accept any path on any community host. The wildcard covers
  ONE label only, which is the same shape the host classifier enforces (`a.b.crecyliving.com` is not a
  community). Do not widen the operator/owner callbacks to accommodate residents.

### Transactional email — required before any invitation is sent

Nothing in this section is performed by the code. Each item is a console change a human makes, and
until then invitations queue and are never delivered.

**1. Resend.** `RESEND_API_KEY` (Resend → API Keys). Verify the two sending domains and add their DNS
records:

| Sending domain | Sends as | Used for |
| --- | --- | --- |
| `mail.crecyos.com` | `Crecy <notifications@mail.crecyos.com>` / `Crecy Owner <notifications@mail.crecyos.com>` | operator and owner mail |
| `mail.crecyliving.com` | `Crecy Living <notifications@mail.crecyliving.com>` | resident mail |

Two domains rather than one is deliberate: resident mail links to `crecyliving.com`, and a From domain
that disagrees with the link domain reads as phishing to both the recipient and the receiving filter.
Override either identity with `CRECY_MAIL_FROM_OPERATOR` / `_RESIDENT` / `_OWNER` if the addresses
change; the defaults above apply when they are unset.

**2. Turn OFF Resend click and open tracking** for both domains. Tracking rewrites every href through a
tracking domain, and an authentication link that arrives pointing at a redirector is both less likely to
survive a mail filter and impossible for a recipient to check before clicking. This is the single
setting most likely to break sign-in while appearing to work.

**3. Reply-To.** Defaults to `support@crecyos.com` (operator, owner) and `support@crecyliving.com`
(resident), overridable per audience with `CRECY_MAIL_REPLY_TO_OPERATOR` / `_RESIDENT` / `_OWNER`.
**Neither inbox is known to be monitored — this is an external check for the founder, not a code
change.** Confirm each address receives mail and is read, or set the overrides to an address that is,
before the first invitation goes out. A Reply-To that bounces is worse than none: it tells a recipient
their reply was received when it was not.

**4. The relay.** `CRECY_NOTIFICATION_RELAY_URL` = `https://app.crecyos.com/api/internal/notifications/relay`
and `CRECY_NOTIFICATION_RELAY_SECRET` = `openssl rand -hex 32`. The worker embeds no mail vendor; it
POSTs rendered messages to this URL, which is why the vendor stays swappable.

**5. Supabase Site URL and Redirect URLs — still required, but NOT by the invitation flow.** Configure
them as §1b describes: the ordinary Supabase auth callback (PKCE `?code=` through `/auth/callback`)
depends on them, and a wrong Site URL still breaks sign-in.

What they no longer govern is invitation delivery. `generateInvitationAuthToken()` calls
`auth.admin.generateLink({ type: "magiclink", email })` with **no `redirectTo`**, discards
`action_link`, and keeps only `properties.hashed_token`; the worker then builds Crecy's own
`/auth/confirm?token_hash=…&next=…`. So GoTrue is never asked to choose a destination for an
invitation, and no invitation acceptance path needs to be on the Redirect URLs list.

An earlier version of this runbook said the opposite, and called it a hard prerequisite. It described a
real hazard of the design that PR #60 replaced — GoTrue validates `redirect_to` against that list and
**silently substitutes the Site URL** on a miss, which presents as "the link works but lands on the
wrong page" with nothing in any log. Discarding `redirect_to` is what removed it. The invitation
destination boundary is now Crecy's own `safeRedirectPath`, applied at `/auth/confirm`.

**6. The Send Email Auth Hook — built, deliberately NOT enabled.** `/api/internal/auth/send-email`
renders Supabase's own authentication mail (sign-in links, password resets, email change, the security
notifications) in Crecy's design instead of Supabase's defaults. Enabling it is a production step to
take **after** the deployed URL has been verified, in this order:

  1. In Supabase → Authentication → Hooks, generate the Send Email Hook secret and copy it **verbatim**
     into `SUPABASE_AUTH_HOOK_SECRET` on Vercel, then deploy. The route answers **500** until it is set
     — an unconfigured secret is our fault, not a forged request, so it fails loudly rather than
     looking like a rejection.

     **Do not generate this one yourself.** It is a Standard Webhooks symmetric key and looks like
     `v1,whsec_<base64>`; the verifier base64-decodes the part after `whsec_` to get the signing bytes.
     An earlier version of this runbook said `openssl rand -hex 32`, which is the wrong shape: hex text
     is not the base64 the two sides must agree on, so the signature would never match and every
     authentication email would fail with a 401 that looks exactly like an attack. The verifier accepts
     the value with or without the `v1,` prefix, so pasting what the dashboard shows is safe.
  2. Confirm `https://app.crecyos.com/api/internal/auth/send-email` responds (a 401 to an unsigned POST
     is the correct answer and proves the route is live).
  3. Supabase → Authentication → Hooks → Send Email Hook → HTTPS endpoint, same URL, same secret.
  4. Send yourself one password reset and read it before enabling anything else.

  Until step 3, Supabase keeps sending its own default templates and nothing in this route runs.
  Turning the hook on with a wrong or missing secret does not degrade to the defaults — it stops
  authentication mail entirely, because Supabase reads the non-2xx as "not sent".

**Reviewing the templates without sending mail:** `/dev/email-preview/<fixture>` renders 13 fixtures —
nine representative messages plus four layout stress cases (a long organization name, Spanish, French,
and a document for a recipient with no portal). It 404s in production and on any unlabeled deployment; see
`src/lib/notifications/email-fixtures.ts` for the fixture ids and for why the category messages need
the origin variables set to render their button.

### Stripe returns

Connect onboarding uses the operator application origin. Resident Checkout validates the return
against the Crecy Living host or community that began the payment. Verify both origins alongside
the connected account, signed webhook, and reconciliation evidence in the approved test environment.
[Connect onboarding](../../src/app/api/v1/payment-connections/stripe/onboarding-link/route.ts) · [Resident Checkout](../../src/app/api/v1/resident-payment-sessions/route.ts)

## 2. Deploy order

1. **Identify the target.** Record the actual deployed commit and aliases, the expected database
   project and current expand and contract cutoffs. Capture the ledger and v2 catalog in the same
   snapshot. Reconcile retained history and exact SQL digests against the reviewed stage. Resolve
   unexplained entries and function differences before applying migrations.
   [Migration ledger preflight](./MIGRATION_LEDGER_PREFLIGHT.md)
2. **Rehearse recovery.** Verify the hosted backup capabilities for database and Storage. Restore
   a representative, approved copy to isolated staging. Compare record counts, file hashes,
   financial totals and access. Exercise the planned upgrade, compatible caller versions, and
   forward recovery. Record exact versions, artifacts and observations.
   [Restore runbook](./RESTORE_RUNBOOK.md)
3. **Apply the approved expansion.** After approval, apply the ordered expansions named in the
   reviewed release record. Compare the resulting stage with the expected ledger and catalog,
   including grants, constraints and Storage policy. Review existing code and document compatibility
   before advancing the stage.
4. **Deploy the compatible application.** Verify the deployed revision and aliases, exercise the
   scoped callers on the target and record the scheduler and manual worker identities. Confirm
   legacy claims have completed or been recovered. Preserve exact receipts and actor scope.
   [Heartbeat reconciliation](./RUNTIME_HEARTBEAT_RECONCILIATION.md) · [Worker recovery](./RUNTIME_WORKER_RECOVERY.md)
5. **Apply approved contracts individually.** Follow the prerequisites and ordered verification in
   the contract table. Immediately after each step, recheck grants, constraints, policies, caller
   scope, exact reads and the relevant denials.
   [Contract release procedure](../../supabase/migrations-contract/README.md)
6. **Verify and open only the approved rollout.** Complete the remaining launch gates in the
   intended environment. Reconcile the observed running revision, catalog, heartbeats and provider
   outcomes with the release record.

Record a recovery trigger and compatible forward fix for each step. An application rollback must
remain compatible with the installed contracts and preserve their grants and invariants. When an
older path is still reachable, decide containment with the authorized owner before changing a live
surface.

## 3. Publishing the legal documents

`operator_terms` and `privacy_notice` are **published** at `1.0.1`, effective 2026-09-18, and
`esign_consent` at `1.0.0`, effective 2026-09-04. Organization creation is no longer blocked by the
publication gate. That gate remains live: creation **fails closed in production** whenever a required
document is not published, because consent recorded against an unpublished document is not evidence of
anything.

Publishing is a professional human decision, not a code change to work around. When counsel approves
new wording, add a **new version** to `src/lib/legal/documents/` with `state: "published"` and move the
version it replaces into `src/lib/legal/documents/archive/`. Never edit a published artifact in place:
the content hash covers the text as well as the identity, so an amended document can never masquerade
as the version an earlier operator accepted, and the archived copy is what lets a stored consent record
still be checked against the bytes that were actually shown. `registry.test.ts` pins each archived
artifact's hash, so an accidental edit fails the suite.

Versions 1.0.0 of the Terms and the Privacy Notice went out with placeholder `@crecy.example` contact
addresses; 1.0.1 carries `legal@crecyos.com` and `privacy@crecyos.com`. 1.0.1 also removes two
statements about pilot capabilities that are not active: the Terms offered portals to vendors
(`vendor.crecyos.com` is a future surface, so no operator can give a vendor access), and the Privacy
Notice listed "scan uploaded files" among what service providers do (malware scanning is deliberately
off for the controlled pilot) and named a vendor among the people who can see a record. Those are
corrections of fact, not changes to any obligation, and nothing was added. The three legacy
`consent_records` rows carrying `legal_document_version = "2026-07-20"` predate the registry entirely
and are deliberately left alone — they are an honest record of what was
stored at the time, and rewriting them would invent evidence rather than correct it.

---

## 4. Provider activation

Use the authorized provider test accounts and fixtures. Record the project, provider mode, selected
account, build and observed results. Keep credentials out of evidence.

- **Document scanning.** Verify clean and rejected verdicts against exact uploaded versions.
  Verify checksum matching, quarantine during retry and recovery after a lost response. Test the
  selected adapter with a private synthetic file within the configured upload limit.
  [Scanner relay](../../services/document-scanner/README.md) · [Worker recovery](./RUNTIME_WORKER_RECOVERY.md)
- **Transactional mail.** Exercise the approved test inboxes for auth links and invitations,
  including expiry, reissue and exact portal origins. Verify provider acceptance and actual delivery
  separately from job completion.
- **Stripe Connect.** Run the resident Checkout, signed webhook, ledger posting and reconciliation
  on a designated test connected account. Include delayed failure, terminal retry and any refund
  or payout cases in the approved scope. Maintain the operator direct-charge relationship.

## 5. The connected launch journey

Use approved test actors in the release environment. Carry the operator from marketing, pricing,
signup and exact consent through workspace, book, property and occupied tenancy or import. Verify
exact file upload and scan, scheduler-generated rent, resident activation, payment and receipt,
notification, work order, owner statement and organization switching. Check role and workspace
denials as well as successful paths. Run the remaining acceptance cases for the agreed pilot scope.
[Connected verification](./CONNECTED_E2E_VERIFICATION_REPORT.md) · [Acceptance ledger](./CRECY_COMPLETION_EVIDENCE.md#acceptance-cases)

## 6. Hosted drift

The December capture found five missing contract versions, the vendor-management timestamp alias
and other ledger and catalog differences. The strict comparator and individual review records
govern the staged release. Record each reviewed identity and reconcile exact signatures and caller
traffic before retiring historical export or worker paths.
[Ledger and routine differences](./MIGRATION_LEDGER_PREFLIGHT.md)

## 7. Release record and approval

| Gate | Evidence to record |
| --- | --- |
| Hosted stage | Approved target, exact application revision and aliases, same-snapshot ledger and catalog match, expected migration hashes, and explicit reviewed historical identities. |
| Recovery | Dated representative restore, database and Storage checks, financial totals, tenant access and compatible forward-recovery result. |
| Runtime | Actual scheduler and manual callers on the supported build, retired in-flight claims, recent deployment-bound heartbeats and alert delivery. |
| Public and provider scope | Required public routes and localized copy approved for the rollout, published consent artifacts and tested scan, mail and payment provider journeys. |
| Integrated release | Approved scope, required acceptance checks, post-change denials, release owner, approver, timestamps and the exact verified rollback or forward-recovery trigger. |

The completion ledger records current evidence and outstanding gates.
[Completion ledger](./CRECY_COMPLETION_EVIDENCE.md#readiness-layers)
