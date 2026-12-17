# Onboarding locale and country coverage

| Confirmed country | Workspace locale suggestion | Time zone suggestion | New book currency |
| --- | --- | --- | --- |
| United States | `en-US` | `America/New_York` | USD |
| Canada | `en-CA` | `America/Toronto` | CAD |
| Mexico | `es-MX` | `America/Mexico_City` | MXN |

The verified signup intent supplies the initial workspace country suggestion. Workspace setup records the user’s confirmed country and keeps an explicit locale choice independent. A Canadian workspace can use `fr-CA` with the same time-zone and book defaults. A different entity country requires its own book selection. Property setup uses the selected book’s operating country and suggests the workspace time zone if those countries match. An explicitly saved property time zone takes precedence. The server checks the selected workspace, book and operation separately. [Workspace setup](../../src/app/onboarding/organization/organization-form.tsx) · [Property setup](../../src/app/onboarding/property/property-form.tsx) · [Inventory command](../../supabase/migrations/20261204020410_resume_inventory_setup.sql)

| Surface | Supported today |
| --- | --- |
| Sign-in and password recovery | Account forms, headings, validation and recovery messages are available in English and Mexican Spanish through the language selector. `lang=es-MX` carries presentation through Crecy-issued sign-in and recovery links. URLs without this option use English. The desktop brand panel stays in English. [Sign-in](../../src/app/(auth)/login/page.tsx) · [Account locale](../../src/lib/auth/entry-locale.ts) |
| Signup and check-email | The account language selector offers English and Mexican Spanish. Spanish carries through the neutral signup result, resend, sign-in, and verified signup links that lead to initial workspace setup. The switch retains the validated price book, billing period, plan, workspace type and opaque continuation. The Spanish page labels both canonical legal links as English artifacts. Unpriced professional alternate sign-in continues in the same language. Returning operators use the existing workspace selection rules. [Signup page](../../src/app/(auth)/signup/page.tsx) · [Account locale](../../src/lib/auth/entry-locale.ts) |
| Authenticated workspace setup | Continuation, landlord workspace selection, workspace creation, the first professional entity and book, professional portfolio choices, manual property setup, the setup progress sidebar and the first private rental support English and Mexican Spanish. The standard portfolio import carries Spanish through source selection, mapping, validation and commit. Signed-out return links to the initial three workspace routes keep the validated signup context through sign-in. The professional command center also supports an explicit Mexican Spanish choice through setup deferral, scope filters and the completed import receipt. The workspace can store `en-US`, `en-CA`, `es-MX` or `fr-CA` independently of the web interface. [Workspace setup](../../src/app/onboarding/organization/page.tsx) · [Entity and book setup](../../src/app/onboarding/entity/page.tsx) · [Portfolio setup](../../src/app/onboarding/property/page.tsx) · [Portfolio import](../../src/app/app/imports/new/page.tsx) · [Private rental setup](../../src/app/app/rentals/new/page.tsx) |
| Transactional notifications | The templates resolve `en-US` and `en-CA` to English, `es-MX` to Spanish and `fr-CA` to French. The locale comes from the job or recipient settings. [Notification templates](../../src/lib/notifications/templates.ts) |
| Account email | App-issued signup, sign-in and password recovery requests use Mexican Spanish subject, text and HTML after an explicit Mexican Spanish selection. English is the default. The Auth webhook can also render English, Spanish and French from account metadata. Mocked delivery tests verified the exact destinations and retry behavior. Provider delivery remains open. [Auth webhook](../../src/app/api/internal/auth/send-email/route.ts) · [Direct auth link](../../src/lib/auth/send-auth-link.ts) · [Sign-in link action](../../src/app/(auth)/login/actions.ts) |
| Legal consent | Operator Terms, Privacy Notice and E-Sign Consent are registered in `en-US`. Spanish workspace creation identifies its linked Terms and Privacy Notice as English. Both interface languages bind consent to the same exact published artifacts. Regional or translated artifacts need their own reviewed publication and a resolver that selects them before acceptance. [Legal registry](../../src/lib/legal/registry.ts) |
| Dates and money | Rental activity formats timestamps using the saved property time zone and its operating country’s regional locale. Pricing uses explicit book currency symbols, and first book setup displays the functional currency code. App-wide formatting by workspace locale is still open. [Rental activity](../../src/app/app/rentals/[unitId]/page.tsx) · [Pricing](../../src/lib/marketing/pricing.ts) |

The approved specification requires English and Spanish P0 content and French before broad Canadian public launch. Authenticated workspace setup and portal localization still need reviewed strings and accessible error states. Legally binding regional translations require reviewed publication and exact version binding. [Product localization boundary](../crecy-v4/00_READ_ME_FIRST.md)

The recovery browser tests use the preview runtime to exercise keyboard submission, email retention, password behavior and accessible errors at 320px and 1440px. The geography browser tests use the same runtime to exercise US, CA and MX selections and book currencies. The property setup test checks same-country time zone inheritance, cross-country book changes and explicit draft restoration. [Recovery tests](../../e2e/signup-recovery.spec.ts) · [Geography tests](../../e2e/onboarding-geography.spec.ts) · [Property setup test](../../src/app/onboarding/property/property-form.test.tsx)

Run the connected account-language checks with `playwright.account-entry-local.config.ts`, a production build configured for disposable loopback Supabase, and a matching local `CRECY_PASSWORD_RECOVERY_SECRET`. The fixture uses synthetic identities and mints signup and recovery credentials directly in local Auth. All three cases passed on `08d5270` with 205 expand and seven contract migrations. The workspace case verified cross-device draft resume, Canada annual Pro, the Growth trial, an explicit `fr-CA` workspace locale, the published English consent artifacts and creation of a CAD book. The operator followed the Spanish portfolio choices, deferred without creating records, then saved and restored a manual property draft. PostgreSQL confirmed the property’s exact CAD book, Canadian operating country and explicitly selected Vancouver time zone. [Connected account-language tests](../../e2e-local/account-entry-locale.spec.ts)

The `98b069c` landlord run passed all three connected cases on the same migration manifest. A verified landlord’s Spanish form carried the presentation language from workspace creation into private rental setup. The landlord restored the Canadian draft and its next action across 320px and 390px browser contexts, created a private CAD rental and reached the exact existing-renter setup page. Database readback confirmed the saved action and zero listings, tenancies, invitations or charges. [Connected landlord tests](../../e2e-local/landlord-first-use.spec.ts)

The `2655ef7` demo-browser checks verified the Mexican Spanish setup progress labels at 390px, the current step indication on the entity and property pages, and English fallback for an ambiguous language parameter. [Setup geography and progress tests](../../e2e/onboarding-geography.spec.ts)

The `2198a2b` connected professional journey resumed an exact CAD workspace on another device and carried Mexican Spanish through the portfolio import. The operator downloaded the original scanned CSV after a newer clean file was added. The original bytes still matched the import's checksum. The confirmed batch created one property and two units, with one commit audit and zero tenancies, charges, invitations or notifications. [Professional first-use test](../../e2e-local/professional-first-use.spec.ts)

On `d166394`, the professional operator used the keyboard to defer setup and return through the Spanish readiness notice. The resumed draft kept the same workspace, CAD book, country and selected time zone. The deferral kept the earlier property and import counts at zero. [Connected account-language test](../../e2e-local/account-entry-locale.spec.ts)

The exact `2132e03` build passed all four connected account-entry cases on 220 expand and seven contract migrations. At 1440px in English and 320px in Mexican Spanish, keyboard submission with a missing address focused the property error summary and associated the error with the field. The selected book, time zone and entered name survived validation. Readback found zero property writes before retry. The Spanish flow then saved and reopened the draft and completed the exact Canadian property with its selected accounting book. [Connected account-language tests](../../e2e-local/account-entry-locale.spec.ts)

The exact `c964038` build passed the four account-entry cases again on 222 expand and seven contract migrations. At 320px the Spanish organization form retained the selected workspace type, Canada, `fr-CA`, Halifax time and entered fields after an invalid identifier and a draft save. The checkbox cleared, and database readback found zero workspace-creation consent records before the fresh acceptance. The resumed session accepted the exact published Terms and Privacy Notice and created the intended workspace. The local Auth password recovery case passed without sending an email. [Connected account-language tests](../../e2e-local/account-entry-locale.spec.ts)

The exact `39cca0c` build passed six account-entry cases. At 320px an unpriced professional signed in from Mexican Spanish signup and reached the Spanish workspace form with the existing published legal binding. A returning professional recovered from an expired disposable Auth link in Spanish, then used a freshly minted local link to choose and subsequently retain the intended workspace. The focused run sent no provider email. [Connected account-language tests](../../e2e-local/account-entry-locale.spec.ts)

At `f9006d0`, the 320px public preview let a Spanish signup user review the same Canadian annual prices by keyboard, choose Starter and return to signup. Country, period, language and the explicit professional workspace choice stayed selected. The new signup link carried a fresh plan choice, and the existing published Operator Terms remained available. [Pricing review browser case](../../e2e/signup-recovery.spec.ts)

At `e8b97c0`, the signup browser kept the workspace type and email after keyboard submission returned a validation error. The form cleared and re-masked a revealed password and focused the error at 320px and 1440px in English and at 320px in Mexican Spanish. The Spanish Canadian annual pricing case passed on the same separate preview build. [Signup validation browser cases](../../e2e/signup-recovery.spec.ts)

At `f41e3fa`, the browser dropped the response after separate workspace creation. A fresh context
still selected the original workspace. The operator recovered the completed workspace using the
original verified pricing intent and explicitly continued in Spanish to set up its CAD accounting
book. PostgreSQL recorded one workspace and one current consent. The original workspace had zero
book or property writes. Membership is checked again when the operator resumes.
[Connected recovery case](../../e2e-local/account-entry-locale.spec.ts)

At `962c712`, connected phone-sized contexts reopened the existing book and manual-property drafts
from signed-out Spanish links. One resumed with a password, and another recovered an expired sign-in
and used a fresh local Auth link. Both returned to the exact Spanish page with the intended workspace,
CAD book, and saved property choices. Stray workspace and pricing parameters were excluded from the
resume target. [Cross-device case](../../e2e-local/account-entry-locale.spec.ts)


At `e0cc0ef`, a fresh signed-out 390px Chromium context opened the saved Spanish rental setup
bookmark directly. After password sign-in the landlord recovered the exact Canadian draft, street
address, Toronto property time zone and selected existing-renter action. The submit carried stored
revision one and created the private rental once. The normal page shows localized recovery guidance
when the workspace loads but its draft read is unavailable. [Connected landlord case](../../e2e-local/landlord-first-use.spec.ts) · [Draft-read coverage](../../src/app/app/rentals/new/page.test.tsx)


At exact `f73879e`, Chromium completed password recovery with disposable Auth,
switched the reset form from Spanish to English and back, and signed in with the new password.
The canonical return opened the same verified Canadian annual Pro setup in Spanish. The Growth
trial remained distinct, and PostgreSQL found zero workspaces created. The existing trusted
origin and proof validation govern the recovery link. The setup destination uses the existing
route allowlist and retains its separate account check.
[Connected password recovery](../../e2e-local/account-entry-locale.spec.ts) · [OWASP recovery guidance](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html)

At `6c9b572`, a keyboard user at 320px reopened a stale Spanish setup link. Pricing retained
Mexican Spanish and the landlord path. The user selected Canada, annual billing, and Starter
before returning to Spanish signup with a displayed price of C$190 a year. The fresh selection
provided the pricing information for signup. [Stale setup browser case](../../e2e/signup-recovery.spec.ts)

At `b353d12`, an explicit Mexican Spanish choice also controls the pricing page’s country and
billing selectors, recurring price period, comparison navigation and signup actions. Both 320px
recovery journeys selected the same Canadian annual price and reached the same signup destination.
Six English pricing cases passed on the same offline production build. The existing English
commercial descriptions, trial and savings text, disclosures and legal artifacts are marked as
English and require review before localized public launch.
[Spanish recovery](../../e2e/signup-recovery.spec.ts) · [English pricing](../../e2e/marketing.spec.ts) · [Release boundary](../crecy-v4/10_PILOT_MVP_SCOPE_AND_RELEASE_BOUNDARY.md)

At `a810f68`, Chromium verified that switching sign-in methods puts keyboard focus back in the
email field and retains its value. The checks covered English at 320px and 1440px and Mexican
Spanish at 320px. The Spanish operator’s trial action opened Spanish signup. The local check
used browser interactions through the public entry screens. Hosted mail remains a separate gate.
[Sign-in recovery](../../e2e/signup-recovery.spec.ts) · [Sign-in focus tests](../../src/app/(auth)/login/login-form.test.tsx)

At `9f6e445`, rejected signup and replacement verification links both opened an explicit
fresh-link form in Mexican Spanish for the original landlord or professional setup destination.
The redirect carries only the canonical unpriced setup path and presentation language. The
form retains that setup path through a language switch and sends a replacement only after the
user submits it. Direct production-build GET checks covered both verification routes. The
320px Chromium test preserved the destination through a language switch and focused the email
field. The checks used invalid local credentials and sent zero emails.
[Signup recovery](../../e2e/signup-recovery.spec.ts) · [Verification route tests](../../src/app/auth/confirm/route.test.ts)

At `2b87ae0`, a Canadian landlord opened first listing setup in Mexican Spanish,
saved a private CAD draft and reopened the exact rental through the Spanish overview.
The anonymous listing request returned 404. The professional used Mexican Spanish
for the command center filters, resumed the original setup and returned there
through the completed import receipt. Local Auth also verified exact Spanish owner,
staff and resident invitation activation against an unrelated verified account.
The staff link reopens the same localized command center subject to its assigned
access requirements. Broader portal and commercial localization and provider mail
certification remain open.
[Connected verification](./CONNECTED_E2E_VERIFICATION_REPORT.md#qualified-spanish-first-use-and-recovery-on-december-11-2026)

At `cee8fea` the primary named renter chose Mexican Spanish on the application
agreement claim and kept it through the synthetic local sign-in link, PDF review
and signature confirmation. The second renter used English. Each signer reviewed
and signed the exact PDF, and the Spanish screen labeled the existing published
English disclosure and consent controls. The initial invitation language,
broader portal translation and actual mail delivery remain separate.
[Connected verification](./CONNECTED_E2E_VERIFICATION_REPORT.md#qualified-262-migration-cloud-preview-on-december-11-2026)

At `469a79e` the direct resident invitation kept Mexican Spanish when the
verified renter continued into the Living home. The connected browser
verified the exact rental, localized home labels, USD and the original lease
PDF download. Focused tests verified the Spanish empty and unavailable states
and English fallback for ambiguous language parameters. Shared portal
navigation and the remaining destination pages retain their published labels.
[Direct resident invitation evidence](./DIRECT_RESIDENT_INVITATION_EVIDENCE.md#spanish-resident-home-on-december-11-2026)

At `06a670c` the owner kept Mexican Spanish from explicit invitation acceptance
into the owner overview and after a reload. The connected browser verified the
exact owner relationship and denied an unrelated owner. Focused tests checked
the correct currency, amounts and statement links, and separate empty and
unavailable states. [Connected owner case](../../e2e-local/owner-invitation.spec.ts)

## Spanish manual property setup handoff

At `6cae644`, Chromium verified that a professional operator could resume
the original Mexican Spanish draft on another device, save the property
in the selected CAD book, and reopen the exact property after reload. The
property view identified its English detail and offered a Spanish link to
the scoped command center. The dashboard kept the verified workspace,
selected the original property and offered its exact guided ownership link.
PostgreSQL found one property and one creation audit. Counts for units,
tenancies, charges, listings, invitations and notification jobs stayed at
zero. The handoff left the database snapshot intact and retained the published
English consent binding shown during signup.
[Connected qualification](./CONNECTED_E2E_VERIFICATION_REPORT.md#current-local-qualification-including-the-demo-suite)

## Bilingual verification on December 13, 2026

A new operator submitted the Mexican Spanish signup form and used a
privately captured local verification link on a second browser. The
verified actor kept Canadian annual Pro intent and had no workspace,
consent or subscription before continuing. The rental setup and saved
history kept Spanish on exact records, stale-link recovery and keyboard
return. Living kept Spanish through the move-in checklist and historical
receipt review, including the authorized return route. Owner statement list,
exact saved versions and recovery links also kept Spanish. Downloaded CSVs
retained their original English headers and exact bytes.

The remaining portal destinations and the public release copy need broader
language checks. Real delivery certification remains separate from the local
Auth mail capture. Regional legal publication requires separate approval and
exact consent version binding.
[Connected evidence](./CONNECTED_E2E_VERIFICATION_REPORT.md#bilingual-portal-and-scheduler-qualification-on-december-13-2026)

## Portal navigation on December 14, 2026

Residents and owners can follow the Spanish navigation to the delivered
document register and back to the exact supported portal routes. Living
keeps Spanish when opening a message, notification page or related thread.
The reply composer and existing document-signing and certificate views still
use English labels. The signup interface opens the exact published Terms and
Privacy Notice in separate tabs, with accessible review copy in English and
Mexican Spanish. The operator can return to the original signup form.
The landlord can reopen blank setup from a completed rental and its overview
using the selected language.
[Scope and connected evidence](./CONNECTED_E2E_VERIFICATION_REPORT.md#spanish-documents-messages-and-rental-continuity-on-december-14-2026)

## Living message confirmation in Mexican Spanish

At `b09a3ac`, the Living composer uses the selected language through message
entry, definite rejections and confirmation of an unacknowledged send. At
390px, Chromium lost the reply after the local API committed, then used the
Spanish confirmation control to recover the same operation key, body and
receipt. The thread stayed in Mexican Spanish. PostgreSQL found one
resident message, receipt, audit event, outbox event and in-app notification.
The three connected messaging cases passed. The evidence manifest SHA-256
is `1d0b7915a69d4f85f42d70a50db182cd0314b0d2cedce91cb06dffa959c160ef`.
[Message lifecycle evidence](./CRECY_COMPLETION_EVIDENCE.md#latest-local-qualification)

## Portal actions on December 14, 2026

Spanish remains selected through Living maintenance reports and closure
history, eligible payment review and original posted receipt navigation, Owner
approval and decision history, and the exact operator move-in record.
The payment authorization and associated disclosure retain their original
English wording. Resident and owner preference screens render Spanish and
continue to read and save one record for the signed-in account. The Spanish
pricing link opens the landlord workflow and its unpriced Spanish signup
entry. Further Spanish coverage includes the dedicated Owner distributions
and account security screens, along with reviewed commercial copy on the
public site.
[Connected results](./CONNECTED_E2E_VERIFICATION_REPORT.md#spanish-portal-actions-on-december-14-2026)

## Exact rental and portal history on December 14, 2026

Living Home preserves Spanish through the exact inspection review and responses,
including the recovery links and recipient's private deposit correction. Owner
overview leads to Spanish distribution history with original currencies,
references and statement versions. The operator's exact rental displays optional
setup status in Spanish or English. A signed rental receipt can reopen the
original readable PDF. The localized controls preserve the original authored
evidence and issued artifacts.
[Connected results](./CONNECTED_E2E_VERIFICATION_REPORT.md#qualified-rental-and-approval-recovery-preview-on-december-14-2026)

## Account security and the first-rental return

The connected Spanish Owner and Living settings kept the exact preference
return through account sessions. Local authenticator enrollment and
confirmation verified the intended account and closed only its other
refreshable session. The Spanish first-rental flow also preserved the exact
rental path and locale through personal notification settings and the privacy
center. PostgreSQL verified the original preferences and zero new privacy
requests from that visit.
[Connected results](./CONNECTED_E2E_VERIFICATION_REPORT.md#connected-workflow-recovery-on-272-migrations)

## Returning to the workspace in Mexican Spanish

An existing professional operator returning through verified signup can open
their current workspaces or create a separate workspace in Mexican Spanish.
The current-workspaces link now opens the Spanish dashboard. When the
property setup book list cannot load, both landlord and professional
operators can return to the dashboard in the language they selected. Unit
tests checked the Spanish destination and preserved the English default.
The 38 focused tests passed with TypeScript and scoped ESLint. The evidence
seal is `f8184e398f4383acd6755f307857c0e7216185b6de30ba0d71688226f7669249`.

The connected Chromium case passed on managed build `7mIU1loXTVycoNElE8TyR`
with 282 expand and seven contract migrations. A returning professional
operator reused the selected workspace after disposable local Auth sign-in.
The operator resumed a verified Canadian annual Pro pricing preference and
used the keyboard to open `/app?lang=es-MX`. The dashboard rendered in
Mexican Spanish and retained the exact selected workspace. Database readback
found only the two workspaces created for the fixture. All five provider
counters stayed at zero and the managed stack stopped normally. The tested
revision `bf876d2` has the same tree as branch commit `625ce41`. The managed
evidence seal is `dce04f151e9196ae6c47b3865b7f0634094c68cab03784ac719cff81416bef76`.
[Connected account-language test](../../e2e-local/account-entry-locale.spec.ts)

## Optional team setup after the first portfolio

An eligible professional owner or administrator sees an optional team setup
action once the workspace has a book and inventory. The action uses the
selected workspace, and a link from a stale workspace returns to the command
center before reading team records. The Spanish dashboard labels the English
team settings page and carries Mexican Spanish back to the dashboard.

The `2cde1d9` connected case used the keyboard to open team settings after
the first Canadian import. The exact imported property was available as an
access scope. The operator returned to the same Spanish dashboard and the
readback found zero invitations and notification jobs.
[Connected professional first use](../../e2e-local/professional-first-use.spec.ts) · [Sealed qualification](./CONNECTED_E2E_VERIFICATION_REPORT.md#professional-team-setup-maintenance-history-and-refund-recovery)

## Optional ownership setup after the first portfolio

The professional command center offers an optional ownership action once an
eligible workspace has inventory and an accounting book. The action uses the
selected property or one unambiguous authorized property without a recorded
interest. Owners appears in English and the return link restores the selected
dashboard language. The guided form fixes the exact property and asks the
operator for the ownership share and effective dates.

At `5b8e5e4`, the connected case opened the guide after the Spanish Canadian
import, selected an existing owner and recorded the exact interest. The
browser rejected stale links. The database readback verified the holding and
confirmed zero invitations, portal relationships and notification jobs.
[Connected ownership evidence](./CONNECTED_E2E_VERIFICATION_REPORT.md#guided-ownership-after-the-first-portfolio-import)

## Optional payment setup after the first portfolio

The professional dashboard offers the payment guide in English and Mexican
Spanish. It follows the selected property or book to the exact operating
entity. For an unfiltered portfolio it offers the guide when the property
scope resolves to a single book. The settings show the recorded account
status, separate charge and payout availability, and whether Stripe is
configured in the environment. Guided MFA, Stripe callbacks and the dashboard
return retain the selected language. Stripe setup concerns the operator's
merchant account and payouts. Bank feed integration is outside the approved
pilot. [Payment settings](../../src/app/settings/payments/page.tsx) · [Pilot scope](../crecy-v4/10_PILOT_MVP_SCOPE_AND_RELEASE_BOUNDARY.md)

At `e3f75da`, the 390px professional flow carried Mexican Spanish from the
first Canadian portfolio import to its exact entity's payment settings and
back to the same workspace. The browser rejected stale scopes and verified
that provider controls were unavailable in the unconfigured environment.
[Connected payment evidence](./CONNECTED_E2E_VERIFICATION_REPORT.md#guided-payment-setup-after-the-first-portfolio-import)
