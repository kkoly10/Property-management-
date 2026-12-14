# P0 Command, API, Error, and Event Contracts v4.1.1

**Status:** Binding P0 server contract. Implement with route handlers/server actions plus domain services. Names may map to established repository conventions only if request, authorization, invariants, response, errors, and events remain equivalent.

## 1. API conventions

Base path: `/api/v1`.

Every user command requires:

- authenticated user;
- `Idempotency-Key` header for create/financial/transition commands;
- server-derived `actorScope` (`user:<uuid>`, signed `preauth:<session-id>`, or `system:<worker>`) stored with idempotency; clients never choose arbitrary actor scope;
- `X-Request-ID` accepted or generated;
- JSON body validated with Zod or equivalent;
- current database membership/relationship authorization;
- transaction boundary;
- audit record;
- outbox event where specified.

### Success envelope

```ts
export type CommandSuccess<T> = {
  ok: true;
  data: T;
  meta: {
    requestId: string;
    correlationId: string;
    idempotentReplay: boolean;
    resourceVersion?: number;
  };
};
```

### Error envelope

```ts
export type CommandError = {
  ok: false;
  error: {
    code: ErrorCode;
    message: string;
    fieldErrors?: Record<string, string[]>;
    retryable: boolean;
    currentVersion?: number;
  };
  meta: { requestId: string; correlationId: string };
};
```

### Stable error codes

```text
AUTH_REQUIRED
AUTH_MFA_REQUIRED
PERMISSION_DENIED
PROPERTY_SCOPE_DENIED
RELATIONSHIP_SCOPE_DENIED
PLAN_LIMIT_EXCEEDED
FEATURE_NOT_ENTITLED
VALIDATION_FAILED
RESOURCE_NOT_FOUND
RESOURCE_CONFLICT
VERSION_CONFLICT
INVALID_STATE_TRANSITION
IDEMPOTENCY_CONFLICT
CURRENCY_MISMATCH
ACCOUNTING_BOOK_CLOSED
JOURNAL_NOT_BALANCED
PAYMENT_OVERALLOCATED
CHARGE_OVERALLOCATED
PROVIDER_CONNECTION_REQUIRED
PROVIDER_REQUIREMENTS_DUE
PAYMENT_METHOD_UNAVAILABLE
PAYMENT_STILL_PENDING
PROVIDER_SIGNATURE_INVALID
PROVIDER_EVENT_DUPLICATE
IMPORT_NOT_READY
IMPORT_VALIDATION_FAILED
DOCUMENT_SCAN_PENDING
DOCUMENT_REJECTED
RATE_LIMITED
SERVICE_UNAVAILABLE
```

HTTP mapping: 400 validation/state, 401 auth, 403 permission/entitlement, 404 not found, 409 conflict/idempotency/version, 422 financial/domain rule, 429 rate limit, 503 provider unavailable.

## 2. Event envelope

```ts
export type DomainEvent<TType extends string, TPayload> = {
  eventId: string;
  eventType: TType;
  eventVersion: 1;
  occurredAt: string;
  organizationId: string | null;
  aggregateType: string;
  aggregateId: string;
  correlationId: string;
  causationId: string | null;
  actor: { type: 'user' | 'system' | 'provider'; userId?: string };
  payload: TPayload;
};
```

Events are written to `private.outbox_events` in the same transaction as domain truth. Consumers are idempotent by `eventId`.

## 3. Authorization codes

```text
organization.manage
property.read
property.manage
resident.read
resident.manage
lease.read
lease.manage
finance.read
finance.manage
maintenance.read
maintenance.manage
owner.read
owner.manage
documents.read
documents.manage
```

## 4. Exact P0 commands

### 4.1 CreateOrganization

`POST /api/v1/organizations`

```ts
interface CreateOrganizationRequest {
  displayName: string;              // 1..160
  slug: string;                     // lowercase URL-safe
  customerPath: 'self_managing' | 'property_manager';
  headquartersCountryCode: 'US' | 'CA' | 'MX';
  defaultLocale: 'en-US' | 'es-MX' | 'en-CA' | 'fr-CA';
  defaultTimeZone: string;          // IANA
}
interface CreateOrganizationResponse {
  organizationId: string;
  membershipId: string;
  roleCode: 'org_owner';
  trial: { planCode: 'growth'; endsAt: string };
}
```

Authorization: authenticated user with no conflicting active organization slug. The server derives `actorScope=user:<auth.uid()>`; pre-auth onboarding, if later supported, must use a signed `preauth:<session-id>` scope.
Transaction: acquire/replay `private.idempotency_records` using `(organization_id NULL, actorScope, route, key)`, then create organization + org-owner membership + Growth trial subscription + audit + event.
Errors: `VALIDATION_FAILED`, `RESOURCE_CONFLICT`.  
Event: `organization.created` `{displayName, customerPath, headquartersCountryCode}`.

### 4.2 CreateOperatingEntityAndBook

`POST /api/v1/operating-entities`

```ts
interface CreateOperatingEntityRequest {
  organizationId: string;
  legalName: string;
  displayName: string;
  countryCode: 'US' | 'CA' | 'MX';
  entityType: 'individual'|'sole_proprietor'|'company'|'partnership'|'trust'|'other';
  functionalCurrencyCode: 'USD' | 'CAD' | 'MXN';
  accountingBookName: string;
}
interface CreateOperatingEntityResponse {
  operatingEntityId: string;
  accountingBookId: string;
  verificationStatus: 'draft';
}
```

Permission: `organization.manage`.  
Rules: currency must match selected P0 country profile unless approved override; one transaction.  
Errors: `PERMISSION_DENIED`, `CURRENCY_MISMATCH`, `RESOURCE_CONFLICT`.  
Events: `operating_entity.created`, `accounting_book.created`.

### 4.3 CreateProperty

`POST /api/v1/properties`

```ts
interface CreatePropertyRequest {
  organizationId: string;
  operatingEntityId: string;
  accountingBookId: string;
  countryProfileCode: 'US_NATIONAL'|'CA_NATIONAL'|'MX_NATIONAL';
  name: string;
  propertyType: 'single_family'|'multifamily'|'mixed_use'|'student_housing'|'other_residential';
  address: {
    line1: string; line2?: string; locality?: string;
    subdivisionCode?: string; postalCode?: string; countryCode: 'US'|'CA'|'MX';
  };
  timeZone: string;
}
interface CreatePropertyResponse { propertyId: string; status: 'draft'; }
```

Permission: `property.manage` or `organization.manage`.  
Rules: entity/book belong to organization; profile country equals address country; book currency matches profile default; plan unit count unaffected until units created.  
Events: `property.created`.

### 4.4 CreateUnit

`POST /api/v1/units`

```ts
interface CreateUnitRequest {
  organizationId: string;
  propertyId: string;
  buildingId?: string;
  unitCode: string;
  unitType?: string;
  bedrooms?: number;
  bathrooms?: number;
  squareFeet?: number;
}
interface CreateUnitResponse { unitId: string; operationalStatus: 'active'; activeUnitUsage: number; }
```

Permission: property-scoped `property.manage`.  
Entitlement: active-unit limit.  
Errors: `PLAN_LIMIT_EXCEEDED`, `RESOURCE_CONFLICT`, `PROPERTY_SCOPE_DENIED`.  
Event: `unit.created`.

### 4.5 CreateImportJob / Validate / Commit

`POST /api/v1/imports`, `POST /api/v1/imports/{id}/validate`, `POST /api/v1/imports/{id}/commit`

```ts
interface CreateImportRequest {
  organizationId: string;
  propertyId?: string;              // required except portfolio imports
  importType: 'portfolio'|'residents'|'leases'|'opening_balances'|'documents'|'combined';
  sourceDocumentId: string;
}
interface CreateImportResponse { importJobId: string; status: 'mapping'; }
interface ValidateImportRequest { mapping: Record<string,string>; options: { dedupeMode:'strict'|'review'; dateLocale:string; }; }
interface ValidateImportResponse {
  status: 'ready'|'mapping';
  totals: { rows:number; valid:number; warnings:number; errors:number; creates:number; updates:number; skips:number; };
  errors: Array<{row:number; field?:string; code:string; message:string}>;
}
interface CommitImportRequest { expectedValidationHash: string; }
interface CommitImportResponse { status:'completed'; committed:Record<string,number>; reportDocumentId:string; }
```

Permission: property-scoped `property.manage` for all non-portfolio imports; unscoped `organization.manage` for portfolio imports; plus property-scoped `finance.manage` for opening balances.
Rules: `propertyId` is required for residents, leases, opening balances, documents, and combined imports; portfolio imports must omit it; original file immutable; commit only after zero blocking errors; all-or-nothing per declared batch; opening balances create balanced opening journals; commit cannot be replayed with changed hash.
Events: `import.created`, `import.validated`, `import.committed`, `import.failed`.

### 4.6 RecordExistingLeaseAndActivateTenancy

`POST /api/v1/tenancies/activate-existing-lease`

```ts
interface ActivateExistingLeaseRequest {
  organizationId: string;
  propertyId: string;
  unitId: string;
  household: {
    displayName: string;
    members: Array<{
      firstName:string; lastName:string; email?:string; phoneE164?:string;
      primaryContact:boolean; financiallyResponsible:boolean;
    }>;
  };
  lease: {
    source:'operator_supplied'|'imported';
    externalReference?:string;
    startDate:string; endDate?:string;
    rentAmountMinor:number; currencyCode:'USD'|'CAD'|'MXN';
    rentFrequency:'weekly'|'biweekly'|'monthly'|'quarterly'|'semiannual'|'annual'|'custom';
    signedDocumentId:string; signedDocumentVersionId:string;
  };
  openingBalanceMinor?: number;
  firstChargeDueDate?: string;
}
interface ActivateExistingLeaseResponse {
  householdId:string; leaseId:string; tenancyId:string; receivableAccountId:string; chargeScheduleId:string;
  possessionStatus:'active'|'scheduled'; signedDocumentVersionId:string;
}
```

The selected workspace and property-scoped `lease.manage` authorize activation. Direct recorders also need property document read or management access. A nonzero opening balance requires `finance.manage`.

The operator reviews the latest scanned-clean signed PDF for the property and unit. The same transaction pins its exact version to the lease and returns it in the receipt. A replacement uploaded before activation requires a new review. One primary contact is required, possession intervals may not overlap, and currency must match the accounting book. Opening balances post balanced journals.

Events: `lease.recorded`, `tenancy.activated`, `charge_schedule.created`, optionally `opening_balance.posted`.

#### Exact tenancy closeout

`POST /api/v1/tenancies/{tenancyId}/closeout`

The body carries `organizationId`, `expectedVersion`, and `idempotencyKey`.
Use `action: "plan"` with an `effectiveOn` date, `action: "cancel"` without a date,
or `action: "record_return"` with an `effectiveOn` date and `returnConfirmed: true`.
The exact tenancy receipt returns its closeout state, version, and any planned
or recorded handback dates. An identical retry returns the original receipt.

The transition requires property-scoped `lease.manage`. The closeout read also
accepts `lease.read` and only includes accounting with independently scoped
`finance.read` or `finance.manage`. Recorded handback is terminal, uses the
property's local date and ends future rent schedules. Posted ledger entries and
signed lease dates are preserved. Events are `tenancy.closeout_planned`,
`tenancy.closeout_canceled`, and `tenancy.possession_returned`.

#### External security deposit register

`POST /api/v1/tenancies/{tenancyId}/deposit`

Pass the active `organizationId`, an `operationKey`, the register's
`expectedVersion`, and one entry. The entry is an obligation, external receipt,
refund, deduction, other disposition, or correction. Dates follow ISO format and
amounts use integer minor units in the tenancy's deposit currency. The first
entry records that currency and later entries enforce it. Each disposition draws
from an identified receipt and requires confirmation that the activity occurred
outside Crecy. A deduction additionally requires a clean evidence version, a
notice reference, an approval reference, and itemized details.

Property-scoped `finance.manage` authorizes writes. Scoped `finance.read` or
`finance.manage` authorizes the register read. Existing document permissions
control evidence uploads and selection. The first deduction pins the exact
document version to the tenancy. All corrections preserve the original entries
and require a reason. An unchanged retry returns the original receipt.

Each accepted entry emits one audit and outbox event. The external deposit
register is independent of the receivable ledger and payment providers. It
records the operator's evidence and applies no jurisdictional rule or deadline.

#### Same-tenancy fixed-term renewal

`POST /api/v1/tenancies/{tenancyId}/renewal`

The request carries the active `organizationId` and an `operationKey`.
To schedule, submit the current lease ID, renewed end date, confirmed first
charge date or null for zero rent, and the clean signed document version with
explicit confirmation. To apply or cancel, submit the scheduled renewal ID.
An unchanged retry returns the same receipt.

For an externally signed rent change, scheduling also sends
`amendedRent.amountMinor` and `amendedRent.expectedRevision`. Applying or
canceling that record requires its exact `approvalRevision`. The verified
workspace owner uses MFA to record each transition.

Events are `tenancy.renewal_scheduled`, `tenancy.renewal_effective`, and
`tenancy.renewal_canceled`. The [renewal contract](TENANCY_RENEWAL_CONTRACT.md)
specifies property scope, the original charge cadence, and date guards.

### 4.7 InviteRelationshipUser

`POST /api/v1/invitations`

```ts
interface InviteRelationshipRequest {
  organizationId:string;
  relationshipType:'resident_person'|'owner_entity';
  relationshipId:string;
  email:string;
  locale:string;
  redirectSurface:'crecy_living'|'crecy_owner';
}
interface InviteRelationshipResponse { invitationId:string; expiresAt:string; deliveryStatus:'queued'; }
```

Permission: `resident.manage` or `owner.manage`.  
Rules: email/relationship match reviewed; token hashed; 72-hour expiry; replay revokes previous pending token.  
Events: `relationship.invited`, `notification.requested`.

### 4.8 CreateDocumentUploadGrant / FinalizeDocument

`POST /api/v1/documents/upload-grants`, `POST /api/v1/documents/finalize`

```ts
interface UploadGrantRequest {
  organizationId:string;
  parent:{propertyId?:string;unitId?:string;tenancyId?:string;ownerEntityId?:string};
  documentType:string; title:string; originalFilename:string; mimeType:string; sizeBytes:number;
}
interface UploadGrantResponse { uploadUrl:string; grantId:string; expiresAt:string; storagePath:string; }
interface FinalizeDocumentRequest { grantId:string; sha256Hex:string; }
interface FinalizeDocumentResponse { documentId:string; versionId:string; scanStatus:'pending'; }
```

Permission: parent-scoped `documents.manage`; resident upload allowed only through dedicated maintenance/document request command.  
Rules: MIME/size allowlist; private bucket; checksum; quarantine; malware scan; operator-supplied flag.  
Events: `document.uploaded`, then worker event `document.scan_completed` or `document.rejected`.

### 4.9 CreateStripeOnboardingLink

`POST /api/v1/payment-connections/stripe/onboarding-link`

```ts
interface StripeOnboardingLinkRequest { organizationId:string; operatingEntityId:string; returnUrl:string; refreshUrl:string; }
interface StripeOnboardingLinkResponse { providerConnectionId:string; url:string; expiresAt:string; }
```

Permission: `organization.manage` + step-up/MFA.  
Rules: Stripe-hosted onboarding; full Dashboard/Standard-equivalent configuration; direct-charge SaaS posture; no client-supplied provider account ID.  
Errors: `PROVIDER_REQUIREMENTS_DUE`, `SERVICE_UNAVAILABLE`.  
Events: `payment_connection.created`, `payment_connection.onboarding_link_created`.

### Refresh an existing Stripe connection

`POST /api/v1/payment-connections/stripe/refresh` accepts `organizationId` and `operatingEntityId`. The operator explicitly requests the refresh from payment settings after MFA in the selected workspace. The server resolves the registered Standard account and retrieves its provider status. The hosted onboarding return opens payment settings. Stripe documents the redirect as an exit from the onboarding flow and provides account retrieval to check outstanding requirements. [Standard connected accounts](https://docs.stripe.com/connect/standard-accounts#return_url)

The service rechecks `organization.manage` and the exact registered account before writing. It refuses a stale refresh if a newer change has made the retrieved state obsolete. An identical snapshot leaves the connection, audit and outbox records unchanged. A changed snapshot records `payment_connection.status_refreshed` in audit and outbox and returns the connection ID, eligibility status and charge and payout flags. The operation creates no account, onboarding link or payment.

### 4.10 CreateResidentPaymentSession

`POST /api/v1/resident-payment-sessions`

```ts
interface CreateResidentPaymentSessionRequest {
  tenancyId:string;
  amountMinor:number;
  currencyCode:'USD'|'CAD'|'MXN';
  allocationPreference:Array<{chargeId:string;amountMinor:number}>;
  methodPreference?:'bank'|'card';
  returnUrl:string;
}
interface CreateResidentPaymentSessionResponse {
  paymentId:string;
  paymentAttemptId:string;
  providerAccountId:string;
  checkoutUrl?:string;
  clientSecret?:string;
  status:'pending';
}
```

Actor: resident relationship user for tenancy, or authorized operator acting with recorded reason.  
Rules: amount positive; charge access; allocation sum equals amount; method enabled on property/operator connection; payment created on connected account; no success from browser redirect.  
Events: `payment.created`, `payment_attempt.initiated`.

### 4.11 ProcessStripeWebhook (internal)

`POST /api/internal/providers/stripe/webhook`

Inputs: raw body, Stripe signature, connected account header/context. No JSON middleware before signature verification.

Rules:

1. verify signature against active endpoint secret;
2. persist provider event ID/account/hash before handling;
3. reject account mismatch;
4. return 2xx for duplicate already-processed event;
5. map provider state monotonically; out-of-order events cannot regress final state;
6. on success, post balanced payment journal and apply allocations;
7. on delayed method, keep pending until authoritative event;
8. on returned debit/reversal/refund, post reversal/corrective journals and reopen receivable amount;
9. create receipt only for authoritative succeeded state;
10. write audit/outbox in same transaction.

Events: `payment.succeeded`, `payment.failed`, `payment.returned`, `payment.refunded`, `payment.disputed`, `payment.reconciliation_updated`.

### 4.12 RecordManualPayment

`POST /api/v1/manual-payments`

```ts
interface RecordManualPaymentRequest {
  organizationId:string; tenancyId:string;
  source:'cash'|'external_bank_transfer'|'check'|'other_manual';
  amountMinor:number; currencyCode:'USD'|'CAD'|'MXN';
  receivedAt:string; reason:string; evidenceDocumentId?:string;
  allocations:Array<{chargeId:string;amountMinor:number}>;
  externalReference?:string;
}
interface RecordManualPaymentResponse { paymentId:string; publicReference:string; receiptDocumentId:string; reconciliationStatus:'unreconciled'; }
```

The operator form captures the verified actor, selected workspace, payment
body, and UUID idempotency key at review. It sends the actor with
`x-crecy-expected-actor-id` and the key with `Idempotency-Key`. With the review
header present, the route checks the authenticated actor and canonical active
workspace before calling the payment command. A mismatch returns HTTP 409
with `REVIEW_SCOPE_CHANGED`. An unconfirmed submission keeps the same actor,
key, and payment body to recover the original receipt. Authorized callers can
also use the existing explicit-organization request without the review header.

Permission: property-scoped `finance.manage`.  
Rules: allocations sum equals payment; required reason; evidence required above configurable threshold; duplicate external reference warning/conflict; balanced journal; immutable audit.  
Events: `manual_payment.recorded`, `payment.allocated`, `receipt.generated`, `reconciliation_exception.created`.

#### Write off a receivable

`POST /api/v1/receivable-write-offs` accepts the organization, tenancy, one
to 100 distinct charge IDs, and a reason. The command requires current
property-scoped `finance.manage` and rechecks the exact charges, remaining
balances, accounting book, receivable, and payment reservations. It records
the outstanding amount in a balanced journal and returns the tenancy,
receivable, journal, amount, currency, and exact charge IDs. Its existing
audit and outbox event are `receivable.written_off`.

The operator form submits the reviewed actor with `x-crecy-expected-actor-id`
and a UUID `Idempotency-Key`. The route checks the verified actor and active
workspace before posting and returns HTTP 409 with `REVIEW_SCOPE_CHANGED`
when either differs. The form keeps the original request and key after an
unconfirmed result and checks the returned receipt against the reviewed
tenancy and charge set. Authorized callers can also use the existing
explicit-organization request without the review header.

### 4.13 SubmitMaintenanceRequest

`POST /api/v1/maintenance-requests`

```ts
interface SubmitMaintenanceRequestRequest {
  tenancyId:string;
  category:string;
  title:string;
  description:string;
  priorityRequested?:'low'|'medium'|'high';
  accessPermission?:string;
  preferredTimes?:Array<{start:string;end:string}>;
  evidenceDocumentIds?:string[];
}
interface SubmitMaintenanceRequestResponse { maintenanceRequestId:string; publicReference:string; status:'new'; }
```

Actor: resident for tenancy or property-scoped operator.  
Rules: residents cannot set emergency/official priority; operator triage assigns official priority; uploads parented to request; rate limited.  
Events: `maintenance_request.submitted`, `notification.requested`.

### 4.14 CreateAndAssignWorkOrder

`POST /api/v1/work-orders`

```ts
interface CreateWorkOrderRequest {
  organizationId:string; maintenanceRequestId:string;
  vendorId?:string; scope:string;
  scheduledStart?:string; scheduledEnd?:string;
  estimatedCostMinor?:number; currencyCode?:'USD'|'CAD'|'MXN';
  ownerApprovalRequired:boolean;
}
interface CreateWorkOrderResponse { workOrderId:string; status:'assigned'|'draft'; ownerApprovalStatus?:'pending'; }
```

Permission: property-scoped `maintenance.manage`.  
Rules: vendor belongs to org; property/book currency; owner approval threshold cannot be bypassed.  
Events: `work_order.created`, `work_order.assigned`, optionally `owner_approval.requested`.

### 4.15 TransitionWorkOrder

`POST /api/v1/work-orders/{id}/transitions`

```ts
interface TransitionWorkOrderRequest {
  expectedVersion:number;
  transition:'assign_in_house'|'accept'|'schedule'|'start'|'request_approval'|'approve'|'reject'|'complete'|'close'|'cancel';
  reason?:string;
  scheduledStart?:string; scheduledEnd?:string;
  actualCostMinor?:number;
  completionSummary?:string;
  evidenceDocumentIds?:string[];
}
interface TransitionWorkOrderResponse { workOrderId:string; status:string; version:number; }
```

Permission varies by transition: operator `maintenance.manage`; owner relationship only `approve/reject` on owned property; vendor workspace future only assigned vendor transitions.  
Rules: explicit state machine; completion requires summary and evidence when configured; optimistic version. Costs requiring owner review move to `awaiting_approval` until all recipients in the current round approve the applicable amount and currency.

`assign_in_house` moves a vendor-free draft to `accepted` under property-scoped `maintenance.manage`, using the existing audit, status event, and idempotent response. Assigned in-house work follows the same schedule, completion-evidence, and cost approval rules.

Events: `work_order.status_changed`, `work_order.completed`, `owner_approval.responded`.

#### CloseUnassignedMaintenanceRequest

`close_unassigned_maintenance_request` accepts the selected workspace, exact request, expected request version, operation UUID, disposition, 3–500 character internal reason, and explicit confirmation. Current property `maintenance.manage` can close records in `new` or `triaged` with no work-order history. The command returns request ID, closed status, new version, disposition and recorded time. Reusing the operation UUID with identical input and current authority returns the same receipt. A competing work-order insert serializes on the request row. The audit event is `maintenance_request.closed_without_work_order`. The outbox omits the disposition and both events omit the internal reason. The resident projection retains the original report with status `closed`. [Workspace closure boundary](WORKSPACE_CLOSURE_BOUNDARY.md)

#### RequestWorkOrderEstimateApproval

`POST /api/v1/work-orders/{id}/estimate-approval` accepts the selected workspace, work-order version, positive estimate in the accounting book currency, revision reason, and idempotency key. Before work starts, scoped `maintenance.manage` can submit the same or a revised estimate for the exact current owners. A new round supersedes the prior decision for eligibility and retains its history. Current owner responses apply only to that round. The receipt identifies the work order, version, round, status, amount and currency. A stale version fails with HTTP 409. Review records `work_order.estimate_revised` and `owner_approval.estimate_requested`. Cost posting is governed by the actual-cost workflow. [Maintenance cost approval](../implementation/MAINTENANCE_COST_APPROVAL.md)

#### RequestWorkOrderCostApproval

`POST /api/v1/work-orders/{id}/cost-approval`

The request carries `organizationId`, `expectedVersion`, `currencyCode`, optional `amountMinor` and `memo`, and an idempotency key. The receipt includes `workOrderId`, `version`, `approvalStatus`, `approvalRound`, `amountMinor`, and `currencyCode`. Property-scoped finance can request review for completed and closed orders. Property-scoped maintenance can request a replacement while completion is awaiting approval. The cost posting endpoint returns `WORK_ORDER_COST_APPROVAL_REQUIRED` with HTTP 422 if the amount still needs approval. [Maintenance cost approval operations](../implementation/MAINTENANCE_COST_APPROVAL.md)

### Acquisition intent and book setup

Pricing intent records a validated plan, country and interval for the verified signup actor. Claiming it during organization creation preserves the current trial and exact legal acceptance. Professional book setup saves an organization-bound draft with an expected revision, then completes through the existing entity and book command with a durable completion receipt. Current `organization.manage` authority and exact selected workspace are required. The operator can proceed to first property setup or to validation of an import.

### Operational follow-up

`RecordOperationalFollowUp` records a responsible membership, next date, and optional waiting reason for an exact open work order, owner/resident conversation, or verified prospect inquiry or tour. The command binds organization, subject, expected follow-up revision and operation ID, locks the canonical case, and rechecks property and assignee authority. Repeating an identical operation returns its existing receipt. It records `operational_follow_up.recorded` in audit and outbox without case content. The follow-up creates no access entitlement and closes with the canonical case for queue purposes. An expired or revoked assignee is visible as unassigned. A self-managing workspace can default to its sole eligible owner before its first explicit assignment. `GetOperationalAttentionPage` returns independently counted, scoped cases and a bounded keyset page. Operator projections convey only case labels, property, staff display label, date and a waiting code.


### 4.16 FinalizeOwnerStatementSnapshot

`POST /api/v1/owner-statements/finalize`

```ts
interface FinalizeOwnerStatementRequest {
  organizationId:string; accountingBookId:string; ownerEntityId:string; propertyId:string;
  periodStart:string; periodEnd:string;
  expectedCalculationHash:string; correctionReason?:string;
}
interface FinalizeOwnerStatementResponse {
  statementSnapshotId:string; statementSeriesId:string; versionNumber:number; currencyCode:string;
  incomeMinor:number; expenseMinor:number; managementFeeMinor:number; netOwnerPositionMinor:number;
  sha256Hex:string;
}
```

Permission: `owner.manage` + `finance.manage`.  
Rules: only posted entries; one currency/book; period stable; snapshot append-only; no payout transmission.  
Events: `owner_statement.finalized`, `notification.requested`.

The operator form sends the verified review actor using
`x-crecy-expected-actor-id` and a UUID `idempotency-key`. The route checks
the current actor and selected workspace before posting. A retry of an
unconfirmed outcome carries the original book, period, owner, property,
calculation hash, correction reason and key. The form confirms a receipt
with the original calculation hash and currency. Explicit API calls without
the review header continue to use the existing database authority checks.

#### Review executed management agreement evidence

`get_management_agreement_evidence` queries bounded review history for a selected workspace, property and owner. Current property owner, finance and document read scope is required. `record_management_agreement_evidence` requires current property owner and finance management, document access, and AAL2. It checks the record revision, current book and parties, exact ownership interest, dates and the latest clean private PDF version and SHA-256. Recording, replacing and withdrawing append a revision, an audit action and a transactional outbox event named `management_agreement.evidence_recorded`, `management_agreement.evidence_replaced` or `management_agreement.evidence_withdrawn`. The domain payload carries only the record ID, revision and action. Identical authorized retries return the original receipt. Historical reads continue during closure. The governed export includes a sanitized dataset and applies the existing exact-file checks. Fee and statement calculation continue to use posted entries. [Management agreement evidence](../implementation/MANAGEMENT_AGREEMENT_EVIDENCE.md)

The operator owner directory and detail use authenticated projections for the selected workspace and require unscoped `owner.manage`. The document recipient projection returns the owner ID, label and email-availability flag for an active relationship. The existing document command still verifies the recipient against the exact property and document. [Operator owner projections](../../supabase/migrations/20261204021690_project_operator_owner_workspace.sql)


### 4.17 GenerateRecurringCharges

`POST /api/internal/charge-schedules/generate`

Request: `{ runDate:string; scheduleIds?:string[]; workerRunId:string }`.
Authorization: internal worker identity only. Each generated charge uses idempotency key `charge:{scheduleId}:{dueDate}:{chargeType}`. The command locks the schedule, verifies active tenancy/book currency, creates one charge and balanced journal, advances `next_run_on`, and emits `charge.posted`. Duplicate execution returns prior charge IDs.

#### Candidate scheduled workspace batches

`list_due_workspace_charge_batches` and `generate_workspace_recurring_charges` are
internal service-role RPCs for the hourly scheduled worker. The planner derives dates in each
property's configured time zone and interleaves ranked workspace schedules within the existing
500-schedule cap per zone. Each batch identifies one workspace, time zone, and local date,
with a key that binds the exact schedule IDs and their due periods.

The executor locks and rechecks that exact scope and period before calling the existing
`generate_recurring_charges` command under the workspace closure fence. Busy or stale
batches defer without posting or advancing schedules. An unchanged batch can retry its
original key. An exact committed replay returns the original receipt. The existing posting
rules, audit and outbox event, legacy planner, and explicit-date manual command remain in
effect. [Scheduled worker and cutover](../implementation/RUNTIME_WORKER_RECOVERY.md#candidate-workspace-isolated-recurring-charges)

### 4.18 RefundPayment

`POST /api/v1/payments/{id}/refunds`

```ts
interface RefundPaymentRequest { amountMinor:number; reason:string; expectedStatus:string; expectedVersion:number; idempotencyKey:string; organizationId?:string; expectedActorId?:string; }
interface RefundPaymentResponse {
  paymentId:string;
  refundId:string;                   // public.payment_refunds.id, persisted before provider call
  refundStatus:'requested'|'pending'|'succeeded';
  paymentStatus:'partially_refunded'|'refunded';
  correctiveJournalTransactionId:string|null;
}
```
Permission: property-scoped `finance.manage`. The transaction first inserts `public.payment_refunds` and the outbox/audit record under the idempotency key. Provider refunds execute in connected-account context; manual payments use a correction workflow. On provider success, update the refund status and create the corrective journal atomically. The sum of nonfailed refunds may not exceed the original payment. Never mutate the original journal or allocation rows. Events: `payment.refund_requested`, then `payment.refunded` or `payment.refund_failed`.

The operator form binds the reviewed request to the active workspace, actor and payment. An uncertain response keeps the original request available for retry while the form remains open. A recorded pending or terminal outcome is returned without another provider submission. An unresolved reservation that reaches the provider's 24-hour key window, or whose age cannot be verified, requires reconciliation from its recorded history. [Stripe idempotency](https://docs.stripe.com/error-low-level#idempotency)

Operational cleanup retains the original request mapping while its exact refund is requested or pending. Once that refund reaches a terminal outcome, the original expiration rule applies. A mapping deleted before this protection was introduced requires reconciliation by recorded refund ID.

#### CheckRecordedProviderRefund

`POST /api/v1/payments/{paymentId}/refunds/{refundId}/reconcile` takes `{ organizationId, expectedActorId }`.
The initiating actor must have current `finance.manage` for the payment's actual property in the selected workspace. A terminal local result returns its recorded receipt. For an unresolved refund, the server reads the registered Stripe account and charge and verifies a unique refund by Crecy metadata, charge, amount and currency. A matching result enters the established refund completion transaction after authority is rechecked. A confirmed pending result returns HTTP 202, and a terminal receipt returns HTTP 200. A missing, ambiguous or mismatched provider result keeps the reservation unresolved.

### 4.19 ReverseOrCorrectPayment

`POST /api/v1/payments/{id}/corrections`

Request includes `correctionType:'return'|'reversal'|'allocation_correction'|'metadata_correction'`, reason, expected version/status, and replacement allocations when applicable. Creates reversal/corrective journals, reverses allocations, reopens receivables, and emits `payment.corrected`.

### 4.20 ManageStaffMembership

Routes: `POST /api/v1/staff/invitations`, `PATCH /api/v1/staff/{membershipId}`, `POST /api/v1/staff/{membershipId}/revoke`, `PUT /api/v1/staff/{membershipId}/property-scopes`.

Permission: `organization.manage`; role/scope changes use expected version, active date validation, audit, invitation token hashes, plan staff-seat limits, and immediate revocation semantics. Organization-owner assignment requires an active organization owner. Owner, administrator, and accountant assignment requires AAL2 plus an audit reason. Property-scoped roles require at least one in-organization property. Supporting invitation acceptance is recipient-bound, activates only the persisted membership, and is idempotent. Events: `membership.invited`, `membership.activated`, `membership.changed`, `membership.scopes_changed`, `membership.revoked`, and `notification.requested`.

### 4.21 RecordOwnerRemittance

`POST /api/v1/owner-remittances`

Request includes owner, property, optional statement version, amount/currency, paid date, external reference, evidence document, and idempotency key. Permission: property-scoped `owner.manage` + `finance.manage`. P0 records funds paid outside Crecy; it does not transmit funds.

After owner-feature access ends, authorized operators can review and export an existing finalized statement. A new external settlement requires AAL2, the exact current version, and an external payment reference. The record still uses the existing property evidence, ownership on the paid date, currency, and available-payable checks. Statement finalization and remittance share a book write boundary so the final checks use the current statement and amounts. An exact authorized retry keeps its original receipt. [Accounting and billing continuity](../implementation/PROFESSIONAL_ACCOUNTING_AND_AUTOPAY_DECISIONS.md#existing-owner-payables-after-a-plan-change)

### 4.22 SendConversationMessage

`POST /api/v1/conversations/{id}/messages`

Request: `{ bodyText:string; idempotencyKey:string }`. Actor must be an active conversation participant or an authorized property-scoped operator. Creates message + notification jobs atomically and emits `message.sent`.

### 4.23 PublishAnnouncement

`POST /api/v1/announcements`, `POST /api/v1/announcements/{id}/publish`, `POST /api/v1/announcements/{id}/cancel`.

Permission: property-scoped `resident.manage`. Audience expansion is persisted in delivery rows; transactional announcements contain no marketing content.

### 4.24 ChangeSubscription

`POST /api/v1/billing/subscription-changes`

Request: `{ targetPlanCode:'free'|'starter'|'growth'|'pro'; billingInterval:'month'|'year'; effectiveMode:'immediate'|'period_end'; idempotencyKey:string }`. Permission: organization owner/admin + step-up authentication. Server resolves active localized price book, validates unit limits, and persists provider invoice/subscription identifiers. Downgrades that violate limits return `PLAN_LIMIT_EXCEEDED` with required remediation.

### 4.25 SubmitPrivacyRequest

`POST /api/v1/privacy/requests`, `POST /api/v1/privacy/requests/{id}/verify`, `POST /api/v1/privacy/requests/{id}/cancel`.

Request type is access, correction, deletion, export, restriction, objection, withdrawal, or appeal. The command persists jurisdiction, controller routing, due date, identity-verification state, audit evidence, and jobs. It does not promise deletion where legal holds or operator instructions apply.

#### Review organization closure readiness

`/settings/organization-closure` calls `get_organization_closure_readiness(p_organization_id)` with the current selected workspace and its authenticated session. The query requires MFA (AAL2) and unscoped `organization.manage`. It returns the workspace identifier, recorded status, check time, and counts of tracked obligations. Occupancy and signing counts use current statuses and expiry. Resident and owner ledger positions are counted separately by accounting book and underlying account dimensions, so unrelated debits and credits cannot hide a balance. A recorded privacy hold is a case with at least one job blocked by hold. External obligations and holds require independent review even when every count is zero. Open operations include maintenance intake without a work order, unfinished import jobs, listings marked published, open verified inquiries and applications, and verified tours that still require action. A saved review made before these counts were added keeps the original values and can be refreshed for current coverage. The query grants no additional access to source records and remains available to authorized managers of closed workspaces. Actual closure, exports, retention and deletion remain separate policy-controlled operations.

`get_workspace_closure_review` and `record_workspace_closure_action` require an active, unscoped workspace owner and AAL2 in the exact selected workspace. An owner can request a review, record or refresh the current tracked readiness snapshot, and cancel the review. Each action retains its versioned receipt and writes `organization_closure.action_recorded` to the audit trail and outbox. The command binds the expected case and version to the action idempotency key. The latest reviewed snapshot remains accessible on the current case after cancellation. Actual closure requires a database write boundary that distinguishes new operational work from historical access and outstanding settlement or retention obligations.

`get_workspace_intake_control` and `record_workspace_intake_action` add an owner-MFA pause and resume for tracked intake. Pause pins the latest reviewed case and exact control version. Under the workspace and admission locks it rereads occupancy, rent schedules, and signature commitments before changing the workspace to `closing`. Resume pins the pause version and restores the prior `trial` or `active` status. Exact repeats read the existing receipt. Audit and outbox record the action once. [Workspace closure boundary](WORKSPACE_CLOSURE_BOUNDARY.md#reversible-intake-pause)

The external deposit count includes a tenancy once when effective receipts exceed effective dispositions or its latest recorded obligation exceeds effective receipts. Corrected receipts and dispositions are excluded. A fully received and disposed deposit clears from the count. This calculation reflects the register, including historical tenancies, and does not infer a legal due date or release funds.

Worker readiness counts include workspace-assigned notification and scan jobs that are waiting or claimed, failed notifications and dead-lettered jobs requiring review, and unresolved provider events assigned to the workspace. The projection contains counts only. Recorded reviews retain the counts available at the time of review. Provider events awaiting workspace assignment require separate operational review. [Worker recovery](../implementation/RUNTIME_WORKER_RECOVERY.md)

`/settings/privacy?view=personal` lists cases submitted by the authenticated requester. The selected workspace projection limits review to one current organization. The exact receipt at `/settings/privacy/{id}` requires the original verified requester and AAL2. The receipt describes the recorded case and persists after command idempotency records expire. [Privacy request continuity](../implementation/PRIVACY_REQUEST_CONTINUITY.md)

`GET /api/v1/privacy/requests/{id}/account-export` provides a private JSON attachment for the authenticated, verified requester with AAL2 on a platform access or export case. Its bounded projection covers account profile, notification preferences, and up to 500 platform consent records.

`POST /api/v1/privacy/requests/{id}/outcome` records a reviewed operator decision on the selected workspace's exact verified case. It requires AAL2, unscoped `organization.manage`, the expected version, an idempotency key, a requester-facing explanation, and an internal review reference. It records the decision and preserves jobs blocked by hold. The requester can read the explanation in their verified receipt. [Privacy fulfillment](../implementation/PRIVACY_REQUEST_CONTINUITY.md#account-export-and-workspace-outcomes)

### 4.26 DeliverDocument / AcknowledgeDocumentDelivery

**DeliverDocument** — RPC command `deliver_document(p_organization_id, p_document_version_id, p_recipient_relationship_type, p_recipient_relationship_id, p_delivery_channel, p_idempotency_key)`. Operator posts a finalized (`upload_status='clean'`) document version to a portal recipient identified by their active `user_relationship`; requires parent-scoped `documents.manage` (`PROPERTY_SCOPE_DENIED`/`DOCUMENTS_SCOPE_DENIED`). Only `delivery_channel='portal'` is accepted this pilot (`UNSUPPORTED_DELIVERY_CHANNEL` otherwise — email/secure_link await a delivery worker); `DOCUMENT_VERSION_NOT_FOUND`, `DOCUMENT_NOT_DELIVERABLE` (unscanned), and `DELIVERY_RECIPIENT_NOT_FOUND` (no active relationship user) guard the rest. Creates a `document_deliveries` row (`status='delivered'`), idempotent per (org, actor, `DeliverDocument`, key), and emits `document.delivered`. `POST /api/v1/document-deliveries`. Delivery also grants the recipient RLS read on the delivered document (`private.is_document_delivery_recipient`), so they can view and download it in their portal.

**AcknowledgeDocumentDelivery** — `POST /api/v1/document-deliveries/{id}/acknowledgements` with acknowledgement type and evidence hash. Actor must be the delivery's recipient (`DOCUMENT_DELIVERY_FORBIDDEN`). Creates an append-only acknowledgement (`viewed|received|accepted|declined|signed_external`, unique per delivery+user+type — `DOCUMENT_DELIVERY_ALREADY_ACKNOWLEDGED`, checked after the idempotency short-circuit) and emits `document.acknowledged`.

**Request and record one electronic signature** — The delivery API accepts an explicit `signatureRequested` option and uses `deliver_document_with_purpose`. The same delivery key cannot change purpose on retry. The recipient reviews the pinned clean version at `GET /api/v1/document-deliveries/{id}/download`. `POST /api/v1/document-deliveries/{id}/signature` authenticates the recipient and checks the published disclosure displayed by the ceremony, the confirmed version ID and fingerprint, and affirmative intent. The service-only `sign_reviewed_document` command locks the delivery and checks the exact actor and active relationship, requested purpose, delivered state, expiration, decline, and active clean document. A completed matching replay returns its receipt. The existing immutable signature, consent, audit, and outbox records remain the authority. New signatures omit client network/device claims. Receipt-only, unsigned legacy, and signed historical delivery reads are separate from eligibility for a new signature. Release follows the signing expansion and contraction procedure.

### 4.27 RespondToOwnerApproval

`POST /api/v1/owner-approvals/{id}/decision`

Request: `{ decision:'approved'|'rejected'; reason?:string; expectedVersion:number }`. Actor must be related to the requested owner entity and property. One decision is accepted; concurrent/replayed decisions return prior result or `VERSION_CONFLICT`.

### 4.28 UpdateNotificationPreferences

`PUT /api/v1/notification-preferences`

Request includes locale, reduced-motion/high-contrast/text-scale accessibility choices, the complete transactional channel/category matrix, expected preference version, and an idempotency key. The command is bound to `auth.uid()` and cannot target another user. SMS or WhatsApp activation requires a profile phone. Marketing email/SMS remain off and cannot be enabled by this command because a preference is not consent. The command updates `profiles` and `notification_preferences` atomically, writes an audit record, and emits `notification_preferences.updated`.

`POST /api/internal/providers/resend/webhook` verifies Resend’s Svix signature on the original body with the dedicated `RESEND_WEBHOOK_SECRET`. It accepts delivered, delivery-delayed, and bounced events through a service-only command. It stores the signed event ID, Resend email ID, state, and timestamps. A recipient’s own delivery history correlates only to the exact accepted email. The existing daily operational sweep removes unlinked receipts after two days. A confirmed delivery means the receiving mail server accepted the message. Inbox placement is still determined by the recipient’s provider.

### 4.29 StartSupportSession (platform control plane)

RPC command `start_support_session(p_organization_id, p_reason, p_ttl_minutes, p_idempotency_key)`. No public HTTP route in this foundation slice — the operator/platform HTTP surface and the tenant-policy wiring that will *honor* a session are a later slice; this slice ships the audited grant record and its lifecycle only.

Caller must be an `active` `private.platform_actors` row (`NOT_PLATFORM_ACTOR`), stepped up to AAL2 (`MFA_STEP_UP_REQUIRED`). Reason is mandatory, 8–500 chars (`AUDIT_REASON_REQUIRED`/`INVALID_SUPPORT_REASON`); `ttlMinutes` is 5–240 (`INVALID_SUPPORT_TTL`); target org must exist and not be `closed` (`ORGANIZATION_NOT_FOUND`). Opens a `read_only` `private.support_sessions` row expiring at `now()+ttl`, writes one `audit.audit_events` row with `actor_type='support'`, and emits `support.session_started`. Idempotent per (org, actor, `StartSupportSession`, key); replay returns the stored session. **Granting a session confers no cross-org data access** — `private.has_active_support_session()` exists but is wired into no policy.

### 4.30 EndSupportSession (platform control plane)

RPC command `end_support_session(p_organization_id, p_support_session_id, p_disposition, p_idempotency_key)`. `disposition` ∈ `ended|revoked` (`INVALID_SUPPORT_DISPOSITION`). The session's own actor may end it; a `platform_admin` may end anyone's (`SUPPORT_SESSION_FORBIDDEN` otherwise). `SUPPORT_SESSION_NOT_FOUND` if the session/org pair is unknown; `SUPPORT_SESSION_NOT_ACTIVE` if already closed (checked after the idempotency short-circuit so a true replay returns the stored result). Sets `status`/`ended_at`/`ended_reason`, writes an `actor_type='support'` audit row, and emits `support.session_ended` or `support.session_revoked`. Idempotent per (org, actor, `EndSupportSession`, key).

## 5. Query contracts

Queries are separate from commands and must be permission-scoped. P0 query routes:

```text
GET /api/v1/operator/home?organizationId=&propertyId=&from=&to=
GET /api/v1/operator/search?q=&limit=
GET /api/v1/properties
GET /api/v1/properties/{id}
GET /api/v1/residents
GET /api/v1/tenancies/{id}
GET /api/v1/payments
GET /api/v1/payments/{id}
GET /api/v1/maintenance-requests
GET /api/v1/work-orders/{id}
GET /api/v1/resident/home
GET /api/v1/resident/payments
GET /api/v1/resident/maintenance
GET /api/v1/owner/home
GET /api/v1/owner/statements/{id}
GET /api/v1/notification-preferences
```

Every collection query uses cursor pagination, explicit maximum page size 100, stable sort, organization/property scope, and server-selected fields. Never expose arbitrary table select/filter passthrough as a public API.

Operator search is a bounded exception to cursor pagination because it returns a single relevance-ranked page: `q` is trimmed and 2–80 characters, `limit` defaults to 24 and may not exceed 50, and ordering is exact match, prefix match, resource-type rank, normalized title, then resource ID. Searchable inputs are limited to names, property addresses, unit codes, public references, maintenance titles, and document titles. The response is a sanitized `{ kind, resourceId, title, subtitle, status, propertyId, propertyName, href }` DTO; contact fields, descriptions/access instructions, payment reasons, provider identifiers, and raw rows are forbidden.

## 6. P0 event catalog

| Event | Minimum payload |
|---|---|
| `organization.created` | organizationId, customerPath, country |
| `operating_entity.created` | entityId, country, entityType |
| `accounting_book.created` | bookId, currency |
| `property.created` | propertyId, bookId, country |
| `unit.created` | propertyId, unitId |
| `import.validated` | importJobId, totals, validationHash |
| `import.committed` | importJobId, committed counts, reportDocumentId |
| `lease.recorded` | leaseId, propertyId, unitId, source |
| `tenancy.activated` | tenancyId, householdId, receivableAccountId |
| `charge.posted` | chargeId, amountMinor, currency, dueDate, journalTransactionId |
| `payment.created` | paymentId, amountMinor, currency, source |
| `payment.succeeded` | paymentId, attemptId, providerConnectionId, receivedAt |
| `payment.returned` | paymentId, reasonCode, reversalJournalTransactionId |
| `manual_payment.recorded` | paymentId, source, actorUserId, evidenceDocumentId |
| `payment.allocated` | paymentId, allocations[] |
| `receipt.generated` | paymentId, documentId |
| `maintenance_request.submitted` | requestId, propertyId, unitId, residentVisibleStatus |
| `work_order.assigned` | workOrderId, vendorId, schedule |
| `work_order.status_changed` | workOrderId, from, to, actorType |
| `owner_statement.finalized` | snapshotId, ownerId, propertyId, period, hash |
| `document.uploaded` | documentId, versionId, source, scanStatus |
| `notification.requested` | templateCode, recipientRelationship, locale, channelPreference |
| `message.sent` | conversationId, messageId, senderType |
| `announcement.published` | announcementId, propertyId, audienceType, deliveryCount |
| `document.delivered` | documentDeliveryId, documentVersionId, recipientUserId |
| `document.acknowledged` | deliveryId, acknowledgementId, type |
| `payment.corrected` | paymentId, correctionType, correctiveJournalTransactionId |
| `owner_remittance.recorded` | remittanceId, ownerId, propertyId, amountMinor, currency |
| `owner_approval.responded` | approvalRequestId, ownerId, decision |
| `subscription.change_requested` | organizationId, fromPlan, toPlan, effectiveMode |
| `privacy_request.submitted` | privacyRequestId, requestType, controllerRole, dueAt |
| `privacy_request.verified` | privacyRequestId, controllerRole, status |
| `privacy_request.canceled` | privacyRequestId, status |
| `privacy_request.operator_outcome_recorded` | privacyRequestId, status |
| `membership.invited` | membershipId, invitationId, roleCode, propertyIds |
| `membership.activated` | membershipId, invitationId, roleCode |
| `membership.changed` | membershipId, roleCode, status, version |
| `membership.scopes_changed` | membershipId, propertyIds, version |
| `membership.revoked` | membershipId, revokedUserId, version |
| `notification_preferences.updated` | userId, locale, preferencesVersion |
| `support.session_started` | supportSessionId, organizationId, accessScope, expiresAt |
| `support.session_ended` | supportSessionId, organizationId, disposition |
| `support.session_revoked` | supportSessionId, organizationId, disposition |

## 7. Payment state transition table

| Current | Allowed next |
|---|---|
| created | pending, failed |
| pending | succeeded, failed, returned |
| succeeded | partially_refunded, refunded, disputed, reversed, returned |
| partially_refunded | refunded, disputed |
| disputed | succeeded, reversed |
| failed | terminal; new attempt required |
| returned | terminal correction; new payment required |
| refunded | terminal |
| reversed | terminal |

Provider events cannot move a terminal state backward without an explicit corrective domain command and audit trail.

## 8. Idempotency persistence

Store the exact command lifecycle in `private.idempotency_records`: `{organization_id, actor_user_id, route, idempotency_key, request_hash, state, response_status, response_body, resource_type, resource_id, created_at, completed_at, expires_at}`. Same key + same request returns prior result; same key + different request returns `IDEMPOTENCY_CONFLICT`.


## Homeowner expansion — September 25, 2026

See `HOMEOWNER_RENTAL_SETUP_CONTRACT.md` for the additive command, persistence,
screen states, security tests, and traceability approved under FD-HR-001–005.


## Homeowner A3/A4 — existing signed rental
See `HOMEOWNER_EXISTING_RENTAL_CONTRACT.md` for private drafts, confirmed activation,
upload recovery and recipient-only signed-version handoff. Preserve existing engine gates.

## Homeowner B1 — shared-listing command contract

- `SaveRentalListing(organizationId, unitId, expectedVersion, details, idempotencyKey)` is self-managing-only, property-scoped, version checked and durably idempotent. It snapshots only approved advertising fields and exact clean photo versions. Saving changes to a live listing returns that record to `draft`; a closed historical listing is never edited, and a later relisting starts a new record. Event: `rental_listing.saved`.
- `details.applicationRequirements` accepts bounded public criteria, selected evidence types, and accepted alternatives. An omitted field preserves a previous snapshot. An explicit null clears it. A substantive change gets a new server-generated version and the listing audit records the saved snapshot.
- `SetRentalListingStatus(organizationId, listingId, expectedVersion, status, idempotencyKey)` permits `published`, `paused`, or terminal `closed`. Publish requires shareable visibility, a description, scanner-clean media and an available advertised date. An overlapping recorded tenancy pauses the listing with `rental_listing.status_changed`. The same date check guards public listing reads and new prospect submissions. Release or handback leaves paused listings ready for operator review and republication.
- The editor binds its publish request to the verified actor and selected workspace. A retry can recover the original publication receipt after another transaction advances the listing. Before offering sharing, the editor reads the current listing by workspace, property, unit and listing ID under the existing authenticated scope. A confirmed receipt remains recorded while the editor retries an unavailable current read. A newer current version requires reloading the exact editor before making changes.
- `RotateRentalListingLink(organizationId, listingId, expectedVersion, idempotencyKey)` replaces the public UUID without changing the private listing id. Event: `rental_listing.link_rotated`.
- `GetPublicRentalListing(publicId)` is service-role-only. It returns a sanitized published advertising DTO for explicitly public `unlisted|discoverable` listings; the server converts only its explicitly selected scanner-clean photo paths to short-lived signed URLs.
- The published DTO includes the optional application requirements and their version. It excludes applicant evidence and responses.
- `rental_listing_photo` is advertising media. It may not enter `document_deliveries`.

### Rental activity history

`get_rental_unit_activity_page` reads the exact self-managing rental in the
selected workspace. For a page, it returns up to 15 authorized events and
the total before applying the cursor. It orders by the stored timestamp
and internal event identity. The same scoped reader opens one historical
entry with its derived event key and existing canonical record link. Keys
identify events without disclosing audit or outbox identifiers or payloads.
An invalid or out-of-scope selection reveals no other history. The
original `get_rental_unit_activity` keeps its latest 15 entries and live
next action for existing callers.


## Homeowner B2 — verified rental inquiries (September 26, 2026)

- `SubmitPublicRentalInquiry` is service-role-only behind the public HTTP validator. It derives
  organization/property/unit from the published unlisted `public_id`; none are accepted from the visitor.
- `VerifyPublicRentalInquiry` consumes an opaque email-verification token only on POST. GET renders the
  verification surface and never changes inquiry state.
- The first verified transition queues at most one `message_rental_inquiry_received` email for the authorized workspace owner. The email uses existing Messages preferences and summarizes the listing title, optional renter-selected topic, and inquiry reference. The full question and contact details stay in the dashboard. [Recipient and rollout rules](VERIFIED_RENTAL_INQUIRY_CONTRACT.md#landlord-alert)
- `CloseRentalInquiry` requires an authenticated current operator with `lease.manage` or
  `property.manage` on the exact property and an expected inquiry version.
- Submit and close are durably idempotent. Public submit namespaces its stored idempotency key to the
  listing/email actor scope so the legacy NULL-user uniqueness key cannot collide across visitors.
- Events: `rental_inquiry.pending_verification`, `rental_inquiry.verified`, `rental_inquiry.closed`.

## Homeowner B3 — verified rental tours (October 7, 2026)

- **Submit:** `POST /api/v1/rental-tours` accepts contact identity plus 1–3 preferred local date/times for a currently published unlisted listing. The public route derives listing/property/unit scope; the browser never supplies an organization or property id.
- **Verify:** `POST /api/v1/rental-tours/verify` consumes a hashed, expiring email-verification credential only after explicit visitor action. Opening the verification page does not mutate state.
- **Confirm:** `POST /api/v1/rental-tours/confirm` requires a current scoped operator, optimistic version, one of the visitor's exact submitted preferences, and a private meeting location. Confirmation schedules a 30-minute tour and queues the verified visitor's confirmation email.
- **Time rules:** visitor-local fields are interpreted in the rental property's IANA time zone, round-trip validated through UTC, and rejected when duplicated, in the past, beyond the allowed horizon, or inside a daylight-saving gap.
- **Boundary:** tour confirmation is logistics only. It does not rank, qualify, approve, reserve, or create an application or tenancy.

## Homeowner B5 — rental marketplace discovery

- `SetRentalListingVisibility(organizationId, listingId, expectedVersion, visibility, idempotencyKey)` is an authenticated self-managing operator command. `discoverable` requires the exact listing to already be published with a meaningful description and at least one scanner-clean approved photo. Event: `rental_listing.visibility_changed`.
- `SearchPublicRentalListings(filters, cursor, limit)` is service-role-only. It returns only `published + discoverable` sanitized listing snapshots, one approved clean hero image, and a bounded `(discovered_at,id)` keyset cursor.

### Rooms and whole-home inventory

A self-managing property supports room rentals or a whole-home rental.
The database refuses a new combination of these two declared unit types
on the same property and serializes changes at that exact property. The
check uses the selected property ID and current unit records. An archived
or retired sibling still counts while it has a live tenancy. Separate
properties, multiple rooms and professional inventory use their existing
rules.

For previously recorded mixed inventory, public listings and prospect
admission remain unavailable. Fresh publication, reservation and handover
commands return `MIXED_HOME_INVENTORY_UNSUPPORTED` to the authorized
operator. `get_rental_inventory_blocker` returns that availability flag to
operators with the existing property or lease management scope. Scheduled
starts skip the affected inventory and keep processing eligible rentals.
Existing terms, receipts, handback and authorized cancellation remain
available. The restriction creates no new charge or possession record.

### Scheduled reservation release

- `release_unstarted_tenancy_reservation(organizationId, tenancyId, expectedMoveInVersion, operationId, evidenceReference, confirmed)` records an organization owner's authorized external cancellation decision before handover. The owner needs current property lease authority and MFA. The command releases the unit reservation, ends future charge schedules and retains lease dates, signed evidence and history. Charge, payment, ledger, or external deposit records require a settlement review, including settled activity. Exact retries replay the original receipt and `tenancy.reservation_released` is recorded once.
- `get_tenancy_reservation_release(organizationId, tenancyId)` exposes blocker categories for the exact scheduled tenancy to an eligible releasing owner with property finance access. The move-in review links to that tenancy's accounting and deposit records. The release command rechecks those same categories in its transaction.
- Move-in, deposit and opening-balance activity refreshes the scheduled tenancy revision held by release. A stale transaction must reload. If a reservation was released after import validation, the opening-balance commit fails atomically with `OPENING_BALANCE_RESERVATION_RELEASED`. [Reservation release evidence](../implementation/RESERVATION_RELEASE_FINANCIAL_EVIDENCE.md)

### Condition inspections

- `list_tenancy_condition_inspections` and `get_tenancy_condition_inspection` return the exact episode's operator observations to authorized property lease readers. History uses the creation timestamp and stable ID as its cursor.
- `save_tenancy_condition_inspection` records an observed date, purpose, checklist and notes with current property lease management access, an expected version and an operation ID. A saved draft can be finalized as a read-only observation record. Finalization emits `tenancy.condition_inspection_finalized` once. Use the document workflow for signed reports and photos.
- `save_condition_checklist_template` copies the ordered checklist labels from an exact saved inspection revision into a named professional property template. `list_condition_checklist_templates` returns active names and item counts to current lease managers for the same property. A property supports up to 25 active names. `archive_condition_checklist_template` removes a template from future choices and retains the recorded history.
- `apply_condition_checklist_template` takes an exact tenancy, template, new inspection UUID, operation UUID, purpose and observed date. The normal inspection writer creates version one as an editable draft with each item marked `not_assessed` and empty notes. Exact retries return the original receipt. Finalization, delivery, repairs, financial entries and scheduling use their respective explicit workflows.
- `create_condition_inspection_repair` opens one unit-scoped maintenance request for an actionable finding on an exact finalized report. It requires property maintenance management and lease read or manage access. The operator form binds the submission to the verified actor, selected workspace, episode, report, item index, trimmed title and trimmed description. An unconfirmed submission can be retried with those same fields while the form is open. The command returns the original request ID for matching fields. The form confirms the result by checking that ID and finding in `list_condition_inspection_repairs` before linking to the maintenance request.
- Discovery filters are country, region, locality, rent range, minimum bedrooms, space type and available-by date. B5 has no relevance scoring, paid placement or applicant ranking.
- Editing a live listing saves it back as `draft + unlisted`; pausing or closing also clears discovery. Republishing does not restore discovery without a fresh explicit visibility command.
- Search-result CTAs reuse `/l/:publicId` and the existing B2/B3/B4 inquiry, tour and application paths.

## November 22, 2026 rental agreement and move-in commands

- `issue_rental_agreement` creates a single signing request for an exact rental and clean private PDF version. A verified current workspace owner at AAL2 names the verified renters and confirms signing authority. Agreement idempotency binds the source version, rental, named parties, and expiration choice.
- `issue_rental_application_agreement` uses the verified applicant's stored address, exact prepared lease setup, application version, and existing confirmed signer account. The operator chooses the source PDF. Closure or withdrawal voids pending requests. When linked, exact agreement filing and application conversion must commit together at activation. [Application agreement handoff](../implementation/APPLICANT_AGREEMENT_HANDOFF.md)
- `resend_rental_agreement_invitation` accepts the selected workspace, exact open application agreement and operation UUID. The issuing owner must retain scoped authority and hold AAL2. The command rotates the invitation credential and queues one email to the same verified applicant address in a single transaction. The prior credential is invalid and previously queued mail is superseded. The original deadline and signing evidence remain authoritative. Audit action `rental_agreement.invitation_resent`. The renter's separate one-time sign-in credential is redeemed only by an explicit POST on Crecy Living. [First-time renter signing](FIRST_TIME_RENTAL_AGREEMENT_SIGNING_CONTRACT.md)

### Recover verified rental application access

- `POST /api/v1/rental-applications/recover` accepts a reference, the application email and an idempotency key on the rentals host. The service-owned request RPC returns the same acceptance receipt for matching, unknown, ineligible and rate-limited requests. A server-keyed digest of the exact reference and email enforces their joint budget. A separate network budget spans reference and email attempts. The exact verified application must be submitted or in lease preparation. The command writes the challenge digest and queues email to the stored address in one transaction.
- `POST /api/v1/rental-applications/recover/confirm` redeems the emailed credential once within 30 minutes. The endpoint rechecks the application's active state, rotates only its browser capability and writes the new cookie only on a valid receipt. Withdrawal, closure and conversion invalidate recovery and cancel queued or failed recovery mail. Expired and superseded links cannot grant access.
- `get_rental_agreement`, `list_rental_agreements`, and `get_rental_agreement_artifacts` bind the caller to the selected workspace and property or the exact named participant. The artifact endpoint resolves an authorized PDF download and returns the hashed execution evidence bytes only once every party has signed. `sign_rental_agreement` is service-only and accepts the actor from a verified server session, the exact reviewed version and digest, and the published consent identifier. A pending request can end through an MFA-approved void, a named renter’s decline, or expiry.
- `file_executed_rental_agreement` uses AAL2 and exact workspace scope. Filing makes the PDF available to the existing explicit lease activation transaction. The binding trigger requires the exact clean source, unit, and responsible signers, rechecks that addresses remain verified, and links a package to one tenancy. The operator supplies confirmed lease and financial terms through the existing form.
- `record_tenancy_move_in` accepts the selected workspace, exact tenancy, expected version, and operation UUID. It records a planned or missed appointment and a confirmed handover with keys, condition and existing financial date acknowledgement. The due-tenancy worker holds planned or missed handovers, checks the pinned clean lease source, and enforces vacant possession. `get_tenancy_move_in` returns recent appointment history to current property-scoped lease operators.
- `get_resident_move_in_checklist` returns the property, unit, tenancy start date and current handover date/state to an active verified resident in the exact household. It also accepts an executed application agreement bound to the exact tenancy, allowing its named verified renter to read the checklist before portal enrollment. A revoked relationship denies that fallback. Operator notes, access credentials, people records and other tenancies are outside this projection.

- Imported tenancies can use `get_imported_tenancy_agreement` and `attach_imported_tenancy_agreement` to file an exact, latest clean PDF version uploaded to that unit. An authorized operator confirms that the externally signed copy matches the imported household and terms. Filing preserves the existing tenancy, lease terms, rent schedule and receivable. The scheduler applies its existing eligibility checks after filing.

## Account session revocation

`/settings/security/sessions` provides a signed-in action on the operator, resident, and owner portals. An explicit confirmation must match the current provider-verified session ID. The JWT must report AAL2 and a successful authenticator code within five minutes. Supabase Auth applies the `others` sign-out scope to the same verified JWT and records the sign-out in its Auth audit logs. The release keeps the current session and only reports success after provider acknowledgment. Revoked refresh sessions cannot renew. Previously issued access JWTs can remain valid until their configured expiration. The repository's local Auth configuration sets a 3,600-second JWT lifetime. Verify the hosted JWT lifetime separately when assessing the residual window. [Supabase sign-out behavior](https://supabase.com/docs/guides/auth/signout) · [Auth audit events](https://supabase.com/docs/guides/auth/audit-logs)

## Governed portfolio export

An unscoped workspace owner at AAL2 can prepare an allowlisted cross-domain snapshot in the selected workspace and download its checksum archive. The request uses exact-version Storage reads and final user-session reauthorization. When the recorder is available, the application server records `portfolio_export.archive_generated` with the exact prepared snapshot audit ID, manifest digest, record count and original count before streaming. The event confirms archive generation. [Portfolio export contract](PORTFOLIO_EXPORT_CONTRACT.md)

`record_workspace_archive_review` accepts a confirmed manifest checksum from its originating owner at AAL2 for the exact selected workspace, current reviewed case and active pause. It records a durable reviewed archive reference and `workspace_archive.review_recorded`. An identical operation replays its original receipt under current owner authority. The receipt records the owner's archive and checksum review. [Portfolio export contract](PORTFOLIO_EXPORT_CONTRACT.md)

## Assisted implementation assessment

The marketing-origin intake records a minimized request and stable receipt through a service-only command. The authenticated platform console assigns the case, records contact, and lets an administrator accept it for validation. An authorized reviewer records the validation handoff. These commands persist the assessment and its audit trail without creating an organization or changing permissions, imports or billing. [Assessment command and evidence contract](ENTERPRISE_ASSESSMENT_INTAKE_CONTRACT.md)
