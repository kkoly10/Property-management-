import type { LegalDocument } from "@/lib/legal/types";

/**
 * PILOT RELEASE — published for the Crecy controlled pilot.
 *
 * This is version 1.0.2, effective 2026-12-17. It adds two statements of fact that 1.0.1 left out:
 *
 *   * section 4 now says uploaded files are scanned for malware by Crecy's own scanning service. 1.0.1
 *     said nothing about scanning on purpose, because no scanning was active. Scanning is being turned
 *     on (ClamAV, run by Crecy itself rather than by an outside scanning provider), so the notice now
 *     says so. This version should go live together with the scanner, not before it.
 *   * sections 2, 3 and 4 now cover people who ask about, request a tour of, or apply for a rental
 *     listed through Crecy: Crecy collects their contact details and answers and passes them to the
 *     landlord of that listing. 1.0.1 did not mention them at all, which under-disclosed real processing.
 *
 * Nothing was removed and no other commitment changed.
 *
 * A new version is a new artifact, never an edit of a published one. 1.0.1 (effective 2026-09-18, which
 * itself corrected 1.0.0's placeholder contact, its scanning claim, its vendor claim and its
 * unconditional messaging and payments claim) is preserved verbatim at
 * `@/lib/legal/documents/archive/privacy-notice-1.0.1.ts`, and 1.0.0 at `.../privacy-notice-1.0.0.ts`,
 * so a consent record naming either can still be checked against the bytes that were actually accepted.
 * A later revision must bump the version again and archive this one the same way.
 *
 * The `**Effective … · Version …**` line inside the body must agree with the metadata above it; a test
 * asserts it, because a body that states a different version than the artifact it lives in would put
 * one version in the page badge and another in the text a person actually reads.
 */
export const privacyNotice: LegalDocument = {
  code: "privacy_notice",
  title: "Crecy Privacy Notice",
  audience: "public",
  locale: "en-US",
  jurisdictions: ["*"],
  version: "1.0.2",
  effectiveDate: "2026-12-17",
  state: "published",
  route: "/legal/privacy-notice",
  body: `# Crecy Privacy Notice

**Effective 2026-12-17 · Version 1.0.2 · Published for the Crecy controlled pilot.**

## 1. Two different roles

Crecy handles personal data in two distinct roles, and which one applies changes your rights and who to
contact.

- **As a processor**, for the operational records an operator enters about their residents, owners and
  vendors. The operator decides what is collected and why; we act on their instructions.
- **As a controller**, for the accounts of the people who sign in to Crecy, for security and audit logs,
  and for the information we need to run and bill the service.

## 2. What we collect

Account information (name, email, authentication factors). Operational records an operator enters
(people, households, tenancies, payments, maintenance, documents). Security and audit records of actions
taken in the product. Technical records needed to deliver the service.

If you ask about, request a tour of, or apply for a rental listed through Crecy, we collect your contact
details and the answers you give in that question, tour request or application.

We do not sell personal data, and we do not use the operational records in a workspace to advertise to
anyone.

## 3. Why we hold it

To provide the product, to keep financial and audit history accurate and tamper-evident, to secure
accounts, to send transactional messages about your tenancy, payments, maintenance and documents, and to
meet legal obligations.

When you ask about, request a tour of, or apply for a rental listed through Crecy, we process your
contact details and answers to pass them to the landlord of that listing.

Transactional messages about access and security — invitations in particular — cannot be turned off,
because losing one would lock a person out of their own records. Category notifications can.

## 4. Who else sees it

Only the people in your organization whose role and property scope permit it, and the resident or owner
the record is about. The landlord of a rental listed through Crecy sees the contact details and answers
that people send about that listing. We use service providers to host the product. When messaging or
payment features are enabled, service providers may also deliver messages and process payments; each is
bound to handle data only as instructed.

Uploaded files are scanned for malware by Crecy's own scanning service.

## 5. How long we keep it

Financial and audit history is retained as long as the law requires it and cannot be edited after it is
posted. Other records are kept while the workspace is active and for a limited period afterwards.

## 6. Your rights

Depending on where you live, you may request access to your data, correction, deletion, export,
restriction, or to object to or withdraw consent for a particular use. Crecy provides a request centre
in the product for this. Where the data belongs to an operator's workspace we will route your request to
that operator and support them in answering it.

## 7. Contact

Privacy questions: privacy@crecyos.com.
`,
};
