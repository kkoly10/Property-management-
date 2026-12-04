# Onboarding locale and country coverage

| Confirmed country | Workspace locale suggestion | Time zone suggestion | New book currency |
| --- | --- | --- | --- |
| United States | `en-US` | `America/New_York` | USD |
| Canada | `en-CA` | `America/Toronto` | CAD |
| Mexico | `es-MX` | `America/Mexico_City` | MXN |

The verified signup intent supplies the initial workspace country suggestion. Workspace setup records the user’s confirmed country and keeps an explicit locale choice independent. A Canadian workspace can use `fr-CA` with the same time-zone and book defaults. A different entity country requires its own book selection. Property setup uses the selected book’s operating country and suggests the workspace time zone if those countries match. An explicitly saved property time zone takes precedence. The server checks the selected workspace, book and operation separately. [Workspace setup](../../src/app/onboarding/organization/organization-form.tsx) · [Property setup](../../src/app/onboarding/property/property-form.tsx) · [Inventory command](../../supabase/migrations/20261204020410_resume_inventory_setup.sql)

| Surface | Supported today |
| --- | --- |
| Signup, check-email, sign-in, password recovery and workspace setup | English web copy. The HTML language is `en`. The workspace can store `en-US`, `en-CA`, `es-MX` or `fr-CA`. [App layout](../../src/app/layout.tsx) · [Workspace settings validation](../../src/lib/validation/onboarding.ts) |
| Transactional notifications | The templates resolve `en-US` and `en-CA` to English, `es-MX` to Spanish and `fr-CA` to French. The locale comes from the job or recipient settings. [Notification templates](../../src/lib/notifications/templates.ts) |
| Account email | The Auth webhook can use the account metadata locale to render existing English, Spanish and French template copy. The standalone signup, sign-in link and password recovery actions request English today. Provider delivery remains a separate verification step. [Auth webhook](../../src/app/api/internal/auth/send-email/route.ts) · [Direct auth link](../../src/lib/auth/send-auth-link.ts) · [Sign-in link action](../../src/app/(auth)/login/actions.ts) |
| Legal consent | Operator Terms, Privacy Notice and E-Sign Consent are registered in `en-US`. The consent record binds the exact artifact shown. Regional or translated artifacts need their own reviewed publication and a resolver that selects them before acceptance. [Legal registry](../../src/lib/legal/registry.ts) |
| Dates and money | Rental activity formats timestamps using the saved property time zone and its operating country’s regional locale. Pricing uses explicit book currency symbols, and first book setup displays the functional currency code. App-wide formatting by workspace locale is still open. [Rental activity](../../src/app/app/rentals/[unitId]/page.tsx) · [Pricing](../../src/lib/marketing/pricing.ts) |

The approved specification requires English and Spanish P0 content and French before broad Canadian public launch. Browser translation of onboarding and recovery requires reviewed strings, accessible error states and regional legal artifacts for the intended launch surfaces. Existing email templates cover email copy only. [Product localization boundary](../crecy-v4/00_READ_ME_FIRST.md)

The recovery browser tests use the preview runtime to exercise keyboard submission, email retention, password behavior and accessible errors at 320px and 1440px. The geography browser tests use the same runtime to exercise US, CA and MX selections and book currencies. The property setup test checks same-country time zone inheritance, cross-country book changes and explicit draft restoration. [Recovery tests](../../e2e/signup-recovery.spec.ts) · [Geography tests](../../e2e/onboarding-geography.spec.ts) · [Property setup test](../../src/app/onboarding/property/property-form.test.tsx)
