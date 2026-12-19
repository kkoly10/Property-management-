import { validateVendorSettlement } from "./validate-vendor-settlement.mjs";
import { validateOperationalNotifications } from "./validate-operational-notifications.mjs";
import { validateTenancyCharges } from "./validate-tenancy-charges.mjs";
import { validateTenancyPaymentRules } from "./validate-tenancy-payment-rules.mjs";
import { validateMoveOutStatement } from "./validate-move-out-statement.mjs";
import { validateRequestPhotosAndVisitMail } from "./validate-request-photos-and-visit-mail.mjs";
import { validateOwnerApprovalLimit } from "./validate-owner-approval-limit.mjs";
import { validateRentRoll } from "./validate-rent-roll.mjs";
import { validateManagementFees } from "./validate-management-fees.mjs";
import { validateAgreementSigningContext } from "./validate-agreement-signing-context.mjs";
import { validateLateAnnouncementRecipients } from "./validate-late-announcement-recipients.mjs";
import { validateMaintenanceTechnician } from "./validate-maintenance-technician.mjs";
import { validateVendorAssignmentEmail } from "./validate-vendor-assignment-email.mjs";
import { validateScopedVendorDirectory } from "./validate-scoped-vendor-directory.mjs";
import { validateFutureRenterInvite } from "./validate-future-renter-invite.mjs";
import { validateFrictionFixes } from "./validate-friction-fixes.mjs";
import { validateStandaloneFirstTimeRenters } from "./validate-standalone-first-time-renters.mjs";
import { validateRecurringChargesAndLateFees } from "./validate-recurring-charges-late-fees.mjs";
import { validateStaffProfilePhotos } from "./validate-staff-profile-photos.mjs";
import { validateWebPush } from "./validate-web-push.mjs";
import { validateTextMessages } from "./validate-text-messages.mjs";
import { validateAfterHours } from "./validate-after-hours.mjs";
import { validatePortfolioExport } from "./validate-portfolio-export.mjs";
import { validateAssistedImplementation } from "./validate-assisted-implementation.mjs";
import { validateAssistedCutover } from "./validate-assisted-cutover.mjs";
import { validateInspectionTemplates } from "./validate-inspection-templates.mjs";
import { validateWorkspaceClosureWorkerCounts } from "./validate-workspace-closure-worker-counts.mjs";
import { validateUnappliedRentCash } from "./validate-unapplied-rent-cash.mjs";
import { validateOnboardingSetup } from "./validate-onboarding-setup.mjs";
import { validateOnboardingInputDrafts } from "./validate-onboarding-input-drafts.mjs";
import { validateOperationalQueues } from "./validate-operational-queues.mjs";
import { validateEnterpriseAssessment } from "./validate-enterprise-assessment.mjs";
import { validateOperationalFollowUps } from "./validate-operational-follow-ups.mjs";
import { validateFinanceContinuity } from "./validate-finance-continuity.mjs";
import { validateHomeownerLease } from "./validate-homeowner-lease.mjs";
import { validateHomeownerRental } from "./validate-homeowner-rental.mjs";
import { validateSharedListing } from "./validate-shared-listing.mjs";
import { validateResendNotificationReceipts } from "./validate-resend-notification-receipts.mjs";
import { validateRentalInquiry } from "./validate-rental-inquiry.mjs";
import { validateRentalTour } from "./validate-rental-tour.mjs";
import { validateRentalApplication } from "./validate-rental-application.mjs";
import { validateRentalApplicationRecovery } from "./validate-rental-application-recovery.mjs";
import { validateRentalEvidence } from "./validate-rental-evidence.mjs";
import { validateRentalMarketplace } from "./validate-rental-marketplace.mjs";
import { validateTenancyEpisodes } from "./validate-tenancy-episodes.mjs";
import { validatePlatformBilling } from "./validate-platform-billing.mjs";
import { validateOrganizationClosure } from "./validate-organization-closure.mjs";
import { validateTenancyCloseout } from "./validate-tenancy-closeout.mjs";
import { validateTenancyMoveIn } from "./validate-tenancy-move-in.mjs";
import { validateImportedTenancyAgreement } from "./validate-imported-tenancy-agreement.mjs";
import { validateTenancyRenewal } from "./validate-tenancy-renewal.mjs";
import { validatePrivacyRequestContinuity } from "./validate-privacy-request-continuity.mjs";
import { validatePrivacyFulfillment } from "./validate-privacy-fulfillment.mjs";
import { validateTenancyDeposit } from "./validate-tenancy-deposit.mjs";
import { readFile } from "node:fs/promises";
import { validateRentalAgreements } from "./validate-rental-agreements.mjs";
import { validateRentalAgreementWorkspaceBindingUpgrade } from "./validate-rental-agreement-workspace-bindings.mjs";
import { proveSelectedApplicationAgreement, validateFirstTimeAgreementSigning } from "./validate-first-time-agreement-signing.mjs";
import { validateDocumentSigningBoundary } from "./validate-document-signing.mjs";
import { validateRuntimeReliability } from "./validate-runtime-reliability.mjs";
import { validateMaintenanceCostApproval } from "./validate-maintenance-cost-approval.mjs";
import { validateRecordEdits } from "./validate-record-edits.mjs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { citext } from "@electric-sql/pglite/contrib/citext";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";

const root = resolve(import.meta.dirname, "..");
const homeownerLeaseSql = await readFile(resolve(root, "supabase/migrations/20260926035733_homeowner_existing_rental.sql"), "utf8");
const homeownerRentalSql = await readFile(resolve(root, "supabase/migrations/20260926031047_homeowner_rental_setup.sql"), "utf8");
const sharedListingSql = await readFile(resolve(root, "supabase/migrations/20260926045852_shared_rental_listings.sql"), "utf8");
const rentalInquirySql = await readFile(resolve(root, "supabase/migrations/20260926054500_verified_rental_inquiries.sql"), "utf8");
const rentalTourSql = await readFile(resolve(root, "supabase/migrations/20261007120000_verified_rental_tours.sql"), "utf8");
const rentalApplicationSql = await readFile(resolve(root, "supabase/migrations/20261008020000_verified_rental_applications.sql"), "utf8");
const rentalMarketplaceSql = await readFile(resolve(root, "supabase/migrations/20261009205544_rental_marketplace_discovery.sql"), "utf8");
const rentalInquiryNotificationSql = await readFile(resolve(root, "supabase/migrations/20261123030424_notify_homeowner_of_verified_rental_inquiry.sql"), "utf8");
const rentalInquirySummarySql = await readFile(resolve(root, "supabase/migrations/20261123034643_add_rental_inquiry_topic_and_landlord_summary.sql"), "utf8");
const rentalListingRequirementsSql = await readFile(resolve(root, "supabase/migrations/20261123055034_rental_listing_application_requirements.sql"), "utf8");
const rentalApplicationPrivateEvidenceSql = await readFile(resolve(root, "supabase/migrations/20261123055139_rental_application_private_evidence.sql"), "utf8");
const resendNotificationReceiptsSql = await readFile(resolve(root, "supabase/migrations/20261123060138_resend_notification_delivery_receipts.sql"), "utf8");
const rentalApplicationRecoverySql = await readFile(resolve(root, "supabase/migrations/20261122165800_rental_application_access_recovery.sql"), "utf8");
const foundationSql = await readFile(resolve(root, "supabase/migrations/20260720095008_phase_1_foundation.sql"), "utf8");
const portfolioSql = await readFile(resolve(root, "supabase/migrations/20260720104921_phase_2_portfolio_foundation.sql"), "utf8");
const documentsSql = await readFile(resolve(root, "supabase/migrations/20260720113426_phase_2_document_ingestion.sql"), "utf8");
const importsSql = await readFile(resolve(root, "supabase/migrations/20260720121643_phase_2_portfolio_imports.sql"), "utf8");
const leasingSql = await readFile(resolve(root, "supabase/migrations/20260720130951_phase_3_existing_lease.sql"), "utf8");
const financeSql = await readFile(resolve(root, "supabase/migrations/20260720144109_phase_4_recurring_charges.sql"), "utf8");
const manualPaymentsSql = await readFile(resolve(root, "supabase/migrations/20260720150956_phase_4_manual_payments.sql"), "utf8");
const contractCorrectionsSql = await readFile(resolve(root, "supabase/migrations/20260722095618_v4_1_1_contract_corrections.sql"), "utf8");
const paymentCorrectionsSql = await readFile(resolve(root, "supabase/migrations/20260722125015_phase_4_payment_corrections.sql"), "utf8");
const stripeOnboardingSql = await readFile(resolve(root, "supabase/migrations/20260722133026_phase_5_stripe_onboarding.sql"), "utf8");
const residentPaymentSessionSql = await readFile(resolve(root, "supabase/migrations/20260722135623_phase_5_resident_payment_session.sql"), "utf8");
const stripeWebhookSql = await readFile(resolve(root, "supabase/migrations/20260722150749_phase_5_stripe_webhook.sql"), "utf8");
const providerRefundsSql = await readFile(resolve(root, "supabase/migrations/20260722154358_phase_5_provider_refunds.sql"), "utf8");
const paymentDisputesSql = await readFile(resolve(root, "supabase/migrations/20260722161627_phase_5_payment_disputes.sql"), "utf8");
const settlementReconciliationSql = await readFile(resolve(root, "supabase/migrations/20260722182753_phase_5_settlement_reconciliation.sql"), "utf8");
const paymentFailureRetrySql = await readFile(resolve(root, "supabase/migrations/20260722193025_phase_5_payment_failure_retry.sql"), "utf8");
const maintenanceIntakeSql = await readFile(resolve(root, "supabase/migrations/20260722201220_phase_6_maintenance_intake.sql"), "utf8");
const workOrdersSql = await readFile(resolve(root, "supabase/migrations/20260723090000_phase_6_work_orders.sql"), "utf8");
const ownerApprovalsSql = await readFile(resolve(root, "supabase/migrations/20260724005718_phase_7_owner_approvals.sql"), "utf8");
const ownerStatementsSql = await readFile(resolve(root, "supabase/migrations/20260724022357_phase_7_owner_statements.sql"), "utf8");
const ownerRemittancesSql = await readFile(resolve(root, "supabase/migrations/20260724032417_phase_7_owner_remittances.sql"), "utf8");
const ownerRemittanceIndexesSql = await readFile(resolve(root, "supabase/migrations/20260724034738_phase_7_owner_remittance_indexes.sql"), "utf8");
const ownerRemittanceConstraintsSql = await readFile(resolve(root, "supabase/migrations/20260724034902_phase_7_owner_remittance_constraints.sql"), "utf8");
const ownerRemittanceProjectionSql = await readFile(resolve(root, "supabase/migrations/20260724035033_phase_7_owner_remittance_projection_only.sql"), "utf8");
const conversationMessagingSql = await readFile(resolve(root, "supabase/migrations/20260724042027_phase_8_conversation_messaging.sql"), "utf8");
const conversationMessagingIndexesSql = await readFile(resolve(root, "supabase/migrations/20260724042144_phase_8_messaging_fk_indexes.sql"), "utf8");
const announcementsSql = await readFile(resolve(root, "supabase/migrations/20260724105606_phase_8_announcements.sql"), "utf8");
const announcementIndexesSql = await readFile(resolve(root, "supabase/migrations/20260724105656_phase_8_announcement_fk_indexes.sql"), "utf8");
const privacyRequestsSql = await readFile(resolve(root, "supabase/migrations/20260724123342_phase_8_privacy_requests.sql"), "utf8");
const staffAccessSql = await readFile(resolve(root, "supabase/migrations/20260724134409_phase_8_staff_access.sql"), "utf8");
const staffAccessIndexesSql = await readFile(resolve(root, "supabase/migrations/20260724134515_phase_8_staff_access_indexes.sql"), "utf8");
const notificationPreferencesSql = await readFile(resolve(root, "supabase/migrations/20260724141225_phase_8_notification_preferences.sql"), "utf8");
const operatorCommandCenterSql = await readFile(resolve(root, "supabase/migrations/20260724145515_phase_8_operator_command_center.sql"), "utf8");
const operatorGlobalSearchSql = await readFile(resolve(root, "supabase/migrations/20260724235523_phase_8_operator_global_search.sql"), "utf8");
const relationshipInvitationsSql = await readFile(resolve(root, "supabase/migrations/20260725090000_phase_8_relationship_invitations.sql"), "utf8");
const maintenanceCostSql = await readFile(resolve(root, "supabase/migrations/20260725100000_phase_6_maintenance_cost.sql"), "utf8");
const reconciliationResolutionSql = await readFile(resolve(root, "supabase/migrations/20260725110000_phase_5_reconciliation_resolution.sql"), "utf8");
const receivableWriteOffSql = await readFile(resolve(root, "supabase/migrations/20260725120000_phase_4_receivable_write_off.sql"), "utf8");
const ownerPortalInviteStateSql = await readFile(resolve(root, "supabase/migrations/20260725130000_phase_8_owner_portal_invite_state.sql"), "utf8");
const journalIdempotencyActorScopeSql = await readFile(resolve(root, "supabase/migrations/20260726090000_phase_4_journal_idempotency_actor_scope.sql"), "utf8");
const platformControlPlaneSql = await readFile(resolve(root, "supabase/migrations/20260726100000_phase_8_platform_control_plane_foundation.sql"), "utf8");
const documentDeliverySql = await readFile(resolve(root, "supabase/migrations/20260726110000_phase_2_document_delivery.sql"), "utf8");
const documentDeliveryRecipientReadSql = await readFile(resolve(root, "supabase/migrations/20260726120000_phase_2_document_delivery_recipient_read.sql"), "utf8");
const platformSupportQueriesSql = await readFile(resolve(root, "supabase/migrations/20260727100000_phase_8_platform_support_queries.sql"), "utf8");
const platformControlPlaneHardeningSql = await readFile(resolve(root, "supabase/migrations/20260727110000_phase_8_platform_control_plane_hardening.sql"), "utf8");
const occupiedLeaseImportSql = await readFile(resolve(root, "supabase/migrations/20260727120000_phase_3_occupied_lease_import.sql"), "utf8");
const notificationWorkerSql = await readFile(resolve(root, "supabase/migrations/20260728100000_phase_4_notification_worker.sql"), "utf8");
const documentDeliveryChannelsSql = await readFile(resolve(root, "supabase/migrations/20260728110000_phase_4_document_delivery_channels.sql"), "utf8");
const combinedImportSql = await readFile(resolve(root, "supabase/migrations/20260729100000_phase_3_combined_import.sql"), "utf8");
const residentBalanceImportSql = await readFile(resolve(root, "supabase/migrations/20260729110000_phase_3_resident_and_balance_imports.sql"), "utf8");
const xlsxSourceDocumentsSql = await readFile(resolve(root, "supabase/migrations/20260729120000_phase_3_xlsx_source_documents.sql"), "utf8");
const secureLinkRawTokenSql = await readFile(resolve(root, "supabase/migrations/20260729130000_phase_4_secure_link_raw_token.sql"), "utf8");
const documentSignaturesSql = await readFile(resolve(root, "supabase/migrations/20260904120000_phase_2_document_signatures.sql"), "utf8");
const invitationActivationTokenSql = await readFile(resolve(root, "supabase/migrations/20260905000000_phase_8_invitation_activation_token.sql"), "utf8");
const deferredConstraintAuthoritySql = await readFile(resolve(root, "supabase/migrations/20260905010000_phase_4_deferred_constraint_authority.sql"), "utf8");
const activationTokenBoundsSql = await readFile(resolve(root, "supabase/migrations/20260905020000_phase_8_activation_token_bounds.sql"), "utf8");
const platformBusinessOverviewSql = await readFile(resolve(root, "supabase/migrations/20260905030000_phase_8_platform_business_overview.sql"), "utf8");
const livingCommunityPresentationSql = await readFile(resolve(root, "supabase/migrations/20260905040000_phase_8_living_community_presentation.sql"), "utf8");
const livingCommunityControlsSql = await readFile(resolve(root, "supabase/migrations/20260905170000_phase_8_living_community_controls.sql"), "utf8");
const vendorManagementSql = await readFile(resolve(root, "supabase/migrations/20260918090000_phase_6_vendor_management.sql"), "utf8");
const invitationEmailDeliverySql = await readFile(resolve(root, "supabase/migrations/20260918120000_phase_8_invitation_email_delivery.sql"), "utf8");
const documentScanLifecycleSql = await readFile(resolve(root, "supabase/migrations/20260828100000_phase_2_document_scan_lifecycle.sql"), "utf8");
const runtimeSchedulerSql = await readFile(resolve(root, "supabase/migrations/20260828110000_phase_4_runtime_scheduler.sql"), "utf8");
const activeOrganizationContextSql = await readFile(resolve(root, "supabase/migrations/20260828120000_phase_8_active_organization_context.sql"), "utf8");
const closeUnscopedOperatorSurfacesSql = await readFile(resolve(root, "supabase/migrations-contract/20260828130000_phase_8_close_unscoped_operator_surfaces.sql"), "utf8");
const retireInvitationEmailMarksSql = await readFile(resolve(root, "supabase/migrations-contract/20260918130000_phase_8_retire_invitation_email_marks.sql"), "utf8");
const batchAReviewCorrectionsSql = await readFile(resolve(root, "supabase/migrations/20260828140000_phase_8_batch_a_review_corrections.sql"), "utf8");
const organizationCreationBoundarySql = await readFile(resolve(root, "supabase/migrations/20260829100000_phase_1_organization_creation_boundary.sql"), "utf8");
const scanRecoveryTracingSql = await readFile(resolve(root, "supabase/migrations/20260829110000_phase_2_scan_recovery_and_tracing.sql"), "utf8");
const relationshipProjectionsSql = await readFile(resolve(root, "supabase/migrations/20260829120000_phase_8_relationship_projections.sql"), "utf8");
const runtimeDiagnosticsSql = await readFile(resolve(root, "supabase/migrations/20260829130000_phase_8_runtime_diagnostics.sql"), "utf8");
const ownerSetupSql = await readFile(resolve(root, "supabase/migrations/20260903000000_phase_8_owner_setup.sql"), "utf8");
const ownershipInvariantsSql = await readFile(resolve(root, "supabase/migrations/20261122072808_enforce_staff_and_property_ownership_invariants.sql"), "utf8");
const platformBillingSql = await readFile(resolve(root, "supabase/migrations/20261122145653_platform_saas_subscriptions.sql"), "utf8");
const platformBillingUsageSql = await readFile(resolve(root, "supabase/migrations/20261122151451_platform_billing_access_floor_and_usage.sql"), "utf8");
const platformFreePlanSql = await readFile(resolve(root, "supabase/migrations/20261122152010_allow_verified_free_plan_changes.sql"), "utf8");
const platformUpgradeSql = await readFile(resolve(root, "supabase/migrations/20261122161850_platform_saas_plan_upgrades.sql"), "utf8");
const organizationClosureSql = await readFile(resolve(root, "supabase/migrations/20261122152552_organization_closure_readiness.sql"), "utf8");
const organizationClosureDepositsSql = await readFile(resolve(root, "supabase/migrations/20261122153559_include_external_deposits_in_closure_readiness.sql"), "utf8");
const workspaceClosureReviewSql = await readFile(resolve(root, "supabase/migrations/20261122162601_phase_8_workspace_closure_review.sql"), "utf8");
const legacyPaymentExportSql = await readFile(resolve(root, "supabase/migrations/20260725020649_phase_8_payment_csv_export.sql"), "utf8");
const scopedPaymentExportSql = await readFile(resolve(root, "supabase/migrations/20261122143914_scope_payment_export_to_explicit_organization.sql"), "utf8");
const retireImplicitPaymentExportSql = await readFile(resolve(root, "supabase/migrations-contract/20261122143918_retire_implicit_payment_export.sql"), "utf8");
const authoritySql = await readFile(resolve(root, "docs/crecy-v4/12_P0_EXECUTABLE_SCHEMA.sql"), "utf8");
const rlsMarkdown = await readFile(resolve(root, "docs/crecy-v4/13_P0_RLS_POLICIES_AND_TEST_MATRIX.md"), "utf8");
const rlsSql = rlsMarkdown.match(/```sql\s*([\s\S]*?)```/)?.[1];

if (!rlsSql) throw new Error("The authoritative RLS SQL fence is missing.");

function createDatabase() {
  return new PGlite({ extensions: { citext, pgcrypto, btree_gist } });
}

async function prepareSupabasePrelude(db) {
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin;
    -- Supabase's own default for tables the postgres role creates in public (read from the live
    -- project's pg_default_acl): the browser roles get TRUNCATE, REFERENCES and TRIGGER.
    alter default privileges in schema public grant truncate, references, trigger on tables to anon, authenticated, service_role;
    create schema auth;
    create table auth.users (
      id uuid primary key,
      email text,
      email_confirmed_at timestamptz,
      created_at timestamptz not null default now(),
      raw_user_meta_data jsonb not null default '{}'::jsonb
    );
    create or replace function auth.uid()
    returns uuid
    language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create or replace function auth.jwt()
    returns jsonb
    language sql stable
    as $$ select coalesce(
      nullif(current_setting('request.jwt.claims', true), '')::jsonb,
      jsonb_build_object(
        'sub',nullif(current_setting('request.jwt.claim.sub', true), ''),
        'aal',coalesce(nullif(current_setting('request.jwt.claim.aal', true), ''),'aal1')
      )
    ) $$;
    create schema storage;
    create table storage.buckets (
      id text primary key,
      name text not null,
      public boolean not null default false,
      file_size_limit bigint,
      allowed_mime_types text[]
    );
    create table storage.objects (
      id uuid primary key default gen_random_uuid(),
      bucket_id text not null references storage.buckets(id),
      name text not null,
      owner_id text,
      created_at timestamptz not null default now(),
      unique(bucket_id,name)
    );
    alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated;
    grant select,insert,update,delete on storage.objects to authenticated;
  `);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function expectDatabaseError(action, expectedMessage) {
  try {
    await action();
  } catch (error) {
    if (error.message.includes(expectedMessage)) return;
    throw error;
  }
  throw new Error(`Expected database error: ${expectedMessage}`);
}

async function validateAuthority() {
  assert(!/grant[^;]+reporting\.(owner_lease_summaries|owner_maintenance_summaries|vendor_work_order_assignments|resident_work_order_statuses)/i.test(authoritySql), "File 12 grants a view that is created only by file 13.");
  assert(rlsMarkdown.includes("| RLS-035 |"), "The mandatory RLS matrix does not reach the homeowner tour boundary.");
  const db = createDatabase();
  await prepareSupabasePrelude(db);
  await db.exec(authoritySql);
  await db.exec(rlsSql);
  const tableResult = await db.query(`select count(*)::integer as count from information_schema.tables where table_schema in ('public','private','audit','reporting')`);
  const policyResult = await db.query(`select count(*)::integer as count from pg_policies where schemaname in ('public','reporting')`);
  assert(tableResult.rows[0].count === 91, "Authority schema table count changed unexpectedly.");
  assert(policyResult.rows[0].count === 65, "Authority RLS policy count changed unexpectedly.");

  const admin = "d0000000-0000-4000-8000-000000000001";
  const ownerA = "d0000000-0000-4000-8000-000000000002";
  const ownerB = "d0000000-0000-4000-8000-000000000003";
  const resident = "d0000000-0000-4000-8000-000000000004";
  const scopedManager = "d0000000-0000-4000-8000-000000000005";
  const org = "d1000000-0000-4000-8000-000000000001";
  const entity = "d2000000-0000-4000-8000-000000000001";
  const book = "d3000000-0000-4000-8000-000000000001";
  const propertyA = "d4000000-0000-4000-8000-000000000001";
  const propertyB = "d4000000-0000-4000-8000-000000000002";
  const unitA = "d5000000-0000-4000-8000-000000000001";
  const ownerEntityA = "d6000000-0000-4000-8000-000000000001";
  const ownerEntityB = "d6000000-0000-4000-8000-000000000002";
  const tenancy = "dd000000-0000-4000-8000-000000000001";
  const announcementA = "e0000000-0000-4000-8000-000000000001";
  const announcementB = "e0000000-0000-4000-8000-000000000002";
  await db.exec(`
    insert into auth.users(id) values ('${admin}'),('${ownerA}'),('${ownerB}'),('${resident}'),('${scopedManager}');
    insert into public.organizations(id,display_name,slug,headquarters_country_code,default_time_zone,customer_path,status,created_by)
    values ('${org}','Authority Atlas','authority-atlas','US','America/New_York','property_manager','active','${admin}');
    insert into public.operating_entities(id,organization_id,legal_name,display_name,country_code,entity_type,status,created_by)
    values ('${entity}','${org}','Authority Atlas LLC','Authority Atlas','US','company','active','${admin}');
    insert into public.accounting_books(id,organization_id,operating_entity_id,name,functional_currency_code,status,created_by)
    values ('${book}','${org}','${entity}','Operating book','USD','open','${admin}');
    insert into public.properties(id,organization_id,operating_entity_id,accounting_book_id,country_profile_id,name,property_type,country_code,locality,postal_code,address_line1,time_zone,status,created_by)
    values
      ('${propertyA}','${org}','${entity}','${book}',(select id from public.country_profiles where code='US_NATIONAL'),'Maple Court','multifamily','US','Richmond','23220','100 Main Street','America/New_York','active','${admin}'),
      ('${propertyB}','${org}','${entity}','${book}',(select id from public.country_profiles where code='US_NATIONAL'),'Oak Court','multifamily','US','Richmond','23221','200 Main Street','America/New_York','active','${admin}');
    insert into public.units(id,organization_id,property_id,unit_code,unit_type) values ('${unitA}','${org}','${propertyA}','101','Apartment');
    insert into public.organization_memberships(id,organization_id,user_id,role_code,status)
    values ('e4000000-0000-4000-8000-000000000001','${org}','${scopedManager}','property_manager','active');
    insert into public.membership_property_scopes(organization_id,membership_id,property_id)
    values ('${org}','e4000000-0000-4000-8000-000000000001','${propertyA}');

    insert into public.owner_entities(id,organization_id,display_name,entity_type) values
      ('${ownerEntityA}','${org}','Owner A LLC','company'),('${ownerEntityB}','${org}','Owner B LLC','company');
    insert into public.ownership_interests(id,organization_id,property_id,owner_entity_id,ownership_fraction,effective_from) values
      ('d7000000-0000-4000-8000-000000000001','${org}','${propertyA}','${ownerEntityA}',0.5,'2026-01-01'),
      ('d7000000-0000-4000-8000-000000000002','${org}','${propertyA}','${ownerEntityB}',0.5,'2026-01-01');
    insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status) values
      ('${ownerA}','${org}','owner_entity','${ownerEntityA}','active'),('${ownerB}','${org}','owner_entity','${ownerEntityB}','active');
    insert into reporting.owner_statement_snapshots(id,organization_id,accounting_book_id,owner_entity_id,property_id,period_start,period_end,currency_code,income_minor,expense_minor,net_owner_position_minor,snapshot_data,finalized_at,finalized_by,sha256_hex) values
      ('d8000000-0000-4000-8000-000000000001','${org}','${book}','${ownerEntityA}','${propertyA}','2026-06-01','2026-06-30','USD',100000,10000,90000,'{}',now(),'${admin}','${"c".repeat(64)}'),
      ('d8000000-0000-4000-8000-000000000002','${org}','${book}','${ownerEntityB}','${propertyA}','2026-06-01','2026-06-30','USD',100000,10000,90000,'{}',now(),'${admin}','${"d".repeat(64)}');
    insert into public.owner_remittance_records(id,organization_id,owner_entity_id,property_id,amount_minor,currency_code,recorded_at,recorded_by) values
      ('d8100000-0000-4000-8000-000000000001','${org}','${ownerEntityA}','${propertyA}',90000,'USD',now(),'${admin}'),
      ('d8100000-0000-4000-8000-000000000002','${org}','${ownerEntityB}','${propertyA}',90000,'USD',now(),'${admin}');

    insert into public.people(id,organization_id,first_name,last_name,email) values ('d9000000-0000-4000-8000-000000000001','${org}','Avery','Morgan','avery@example.com');
    insert into public.households(id,organization_id,display_name,status) values ('da000000-0000-4000-8000-000000000001','${org}','Morgan household','resident');
    insert into public.household_members(organization_id,household_id,person_id,is_primary_contact,is_financially_responsible) values ('${org}','da000000-0000-4000-8000-000000000001','d9000000-0000-4000-8000-000000000001',true,true);
    insert into public.leases(id,organization_id,property_id,unit_id,household_id,country_profile_id,start_date,end_date,rent_amount_minor,currency_code,rent_frequency,status,created_by)
    values ('db000000-0000-4000-8000-000000000001','${org}','${propertyA}','${unitA}','da000000-0000-4000-8000-000000000001',(select id from public.country_profiles where code='US_NATIONAL'),'2026-01-01','2027-12-31',185000,'USD','monthly','active','${admin}');
    insert into public.receivable_accounts(id,organization_id,accounting_book_id,public_reference,currency_code) values ('dc000000-0000-4000-8000-000000000001','${org}','${book}','TEN-AUTH-001','USD');
    insert into public.tenancies(id,organization_id,property_id,unit_id,household_id,lease_id,receivable_account_id,possession_start,status)
    values ('${tenancy}','${org}','${propertyA}','${unitA}','da000000-0000-4000-8000-000000000001','db000000-0000-4000-8000-000000000001','dc000000-0000-4000-8000-000000000001','2026-01-01','active');
    insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status)
    values ('${resident}','${org}','resident_person','d9000000-0000-4000-8000-000000000001','active');
    insert into public.maintenance_requests(id,organization_id,property_id,unit_id,tenancy_id,reported_by_user_id,public_reference,category,title,description)
    values ('de000000-0000-4000-8000-000000000001','${org}','${propertyA}','${unitA}','${tenancy}','${resident}','MR-AUTH-001','plumbing','Leaking sink','Kitchen sink is leaking');
    insert into public.work_orders(id,organization_id,maintenance_request_id,property_id,unit_id,status,scope,estimated_cost_minor,actual_cost_minor,currency_code,owner_approval_required,owner_approval_status,created_by)
    values ('df000000-0000-4000-8000-000000000001','${org}','de000000-0000-4000-8000-000000000001','${propertyA}','${unitA}','assigned','Repair sink',25000,20000,'USD',true,'approved','${admin}');

    insert into public.announcements(id,organization_id,property_id,title,body_text,locale,audience_type,status,published_at,created_by) values
      ('${announcementA}','${org}','${propertyA}','Delivered notice','Water will be off','en-US','selected_tenancies','published',now(),'${admin}'),
      ('${announcementB}','${org}','${propertyA}','Undelivered notice','Private selected notice','en-US','selected_tenancies','published',now(),'${admin}');
    insert into public.announcement_deliveries(id,organization_id,announcement_id,recipient_user_id,recipient_relationship_type,recipient_relationship_id,delivery_status,delivered_at)
    values ('e1000000-0000-4000-8000-000000000001','${org}','${announcementA}','${resident}','resident_person','d9000000-0000-4000-8000-000000000001','delivered',now());

    insert into public.documents(id,organization_id,property_id,document_type,title,source,status,created_by) values
      ('e2000000-0000-4000-8000-000000000001','${org}','${propertyA}','import_source','Property A import','operator_supplied','active','${admin}'),
      ('e2000000-0000-4000-8000-000000000002','${org}','${propertyB}','import_source','Property B import','operator_supplied','active','${admin}');
    insert into public.import_jobs(id,organization_id,property_id,import_type,status,source_document_id,created_by) values
      ('e3000000-0000-4000-8000-000000000001','${org}','${propertyA}','documents','ready','e2000000-0000-4000-8000-000000000001','${admin}'),
      ('e3000000-0000-4000-8000-000000000002','${org}','${propertyB}','documents','ready','e2000000-0000-4000-8000-000000000002','${admin}');
    insert into public.organizations(id,display_name,slug,status,created_by) values ('d1000000-0000-4000-8000-000000000002','Other Authority Org','other-authority-org','active','${admin}');
    insert into public.owner_entities(id,organization_id,display_name,entity_type) values ('d6000000-0000-4000-8000-000000000003','d1000000-0000-4000-8000-000000000002','Cross-org owner','company');
  `);
  await expectDatabaseError(() => db.query(`insert into public.owner_remittance_records(organization_id,owner_entity_id,property_id,amount_minor,currency_code,recorded_at,recorded_by) values ('${org}','d6000000-0000-4000-8000-000000000003','${propertyA}',1,'USD',now(),'${admin}')`), "foreign key constraint");

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${ownerA}'`);
  const ownerStatementRows = (await db.query("select count(*)::integer as count from reporting.owner_statement_snapshots")).rows[0].count;
  assert(ownerStatementRows === 1, "RLS-027 failed: a co-owner crossed the exact owner-entity statement boundary.");
  await expectDatabaseError(() => db.query("select count(*) from public.owner_remittance_records"), "permission denied");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${resident}'`);
  const residentRows = await db.query(`select
    (select count(*)::integer from public.work_orders) as base_work_orders,
    (select count(*)::integer from reporting.resident_work_order_statuses) as projected_work_orders,
    (select count(*)::integer from public.announcements) as announcements`);
  assert(residentRows.rows[0].base_work_orders === 0 && residentRows.rows[0].projected_work_orders === 1, "RLS-028 failed: resident work-order data is not projection-only.");
  assert(residentRows.rows[0].announcements === 1, "RLS-029 failed: announcement access was not limited to explicit deliveries.");
  const residentProjectionColumns = await db.query(`select count(*)::integer as count from information_schema.columns where table_schema='reporting' and table_name='resident_work_order_statuses' and column_name in ('estimated_cost_minor','actual_cost_minor','completion_summary','owner_approval_status')`);
  assert(residentProjectionColumns.rows[0].count === 0, "Resident work-order projection exposes sensitive operational fields.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${scopedManager}'`);
  const scopedRows = await db.query(`select
    (select count(*)::integer from public.documents) as documents,
    (select count(*)::integer from public.import_jobs) as imports,
    (select count(*)::integer from public.properties) as properties`);
  assert(scopedRows.rows[0].documents === 1 && scopedRows.rows[0].imports === 1 && scopedRows.rows[0].properties === 1, "RLS-030 failed: property-scoped import or document data leaked.");

  await db.close();
  return { tables: tableResult.rows[0].count, policies: policyResult.rows[0].count, coOwnerRows: ownerStatementRows, residentWorkOrders: residentRows.rows[0].projected_work_orders, deliveredAnnouncements: residentRows.rows[0].announcements, scopedImports: scopedRows.rows[0].imports };
}

async function validateFoundation() {
  const db = createDatabase();
  await prepareSupabasePrelude(db);
  await db.exec(foundationSql);

  const userA = "00000000-0000-4000-8000-000000000001";
  const userB = "00000000-0000-4000-8000-000000000002";
  const userExpired = "00000000-0000-4000-8000-000000000003";
  await db.exec(`insert into auth.users(id) values ('${userA}'),('${userB}'),('${userExpired}')`);

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${userA}'`);
  const createA = await db.query(`
    select public.create_organization(
      'Northstar','northstar','property_manager','US','en-US','America/New_York','2026-07-20','10000000-0000-4000-8000-000000000001'
    ) as result
  `);
  const organizationA = createA.rows[0].result.organizationId;

  const replayA = await db.query(`
    select public.create_organization(
      'Northstar','northstar','property_manager','US','en-US','America/New_York','2026-07-20','10000000-0000-4000-8000-000000000001'
    ) as result
  `);
  assert(replayA.rows[0].result.organizationId === organizationA, "Idempotent organization replay returned another resource.");

  await expectDatabaseError(
    () => db.query(`select public.create_organization('Changed','changed','property_manager','US','en-US','America/New_York','2026-07-20','10000000-0000-4000-8000-000000000001')`),
    "IDEMPOTENCY_CONFLICT",
  );

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${userB}'`);
  const createB = await db.query(`
    select public.create_organization(
      'Harbor','harbor','self_managing','CA','en-CA','America/Toronto','2026-07-20','20000000-0000-4000-8000-000000000002'
    ) as result
  `);
  const organizationB = createB.rows[0].result.organizationId;

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${userA}'`);
  const visibleOrganizations = await db.query(`select id from public.organizations order by id`);
  assert(visibleOrganizations.rows.length === 1 && visibleOrganizations.rows[0].id === organizationA, "RLS exposed another organization.");

  await expectDatabaseError(
    () => db.query(`select public.create_operating_entity_and_book('${organizationB}','Intruder LLC','Intruder','CA','company','CAD','Book','30000000-0000-4000-8000-000000000003')`),
    "PERMISSION_DENIED",
  );

  const entityResult = await db.query(`
    select public.create_operating_entity_and_book(
      '${organizationA}','Northstar Property Management LLC','Northstar PM','US','company','USD','Virginia operating book','40000000-0000-4000-8000-000000000004'
    ) as result
  `);
  assert(entityResult.rows[0].result.currencyCode === "USD", "Entity/book command returned the wrong currency.");

  await expectDatabaseError(
    () => db.query(`select public.create_operating_entity_and_book('${organizationA}','Wrong Currency LLC','Wrong Currency','US','company','CAD','Wrong','50000000-0000-4000-8000-000000000005')`),
    "CURRENCY_MISMATCH",
  );

  await db.exec(`
    reset role;
    insert into public.organization_memberships(organization_id,user_id,role_code,status,starts_at,ends_at)
    values ('${organizationB}','${userExpired}','read_only_auditor','active',now()-interval '2 days',now()-interval '1 day');
    set role authenticated;
    set request.jwt.claim.sub='${userExpired}';
  `);
  const expiredVisibility = await db.query(`select count(*)::integer as count from public.organizations where id='${organizationB}'`);
  assert(expiredVisibility.rows[0].count === 0, "Expired membership retained organization access.");

  await db.exec("reset role");
  const traces = await db.query(`
    select
      (select count(*)::integer from audit.audit_events) as audit_count,
      (select count(*)::integer from private.outbox_events) as outbox_count,
      (select count(*)::integer from private.idempotency_records where state='completed') as idempotency_count
  `);
  assert(traces.rows[0].audit_count === 3, "Expected one audit event per successful command.");
  assert(traces.rows[0].outbox_count === 3, "Expected one outbox event per successful command.");
  assert(traces.rows[0].idempotency_count === 3, "Expected completed idempotency records.");

  await db.close();
  return { organizations: 2, auditEvents: traces.rows[0].audit_count, outboxEvents: traces.rows[0].outbox_count };
}

async function validatePortfolio() {
  const db = createDatabase();
  await prepareSupabasePrelude(db);
  await db.exec(foundationSql);
  await db.exec(portfolioSql);

  const ownerA = "00000000-0000-4000-8000-000000000011";
  const ownerB = "00000000-0000-4000-8000-000000000012";
  const manager = "00000000-0000-4000-8000-000000000013";
  await db.exec(`insert into auth.users(id) values ('${ownerA}'),('${ownerB}'),('${manager}')`);

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${ownerA}'`);
  const organizationAResult = await db.query(`select public.create_organization('Atlas','atlas','property_manager','US','en-US','America/New_York','2026-07-20','61000000-0000-4000-8000-000000000001') as result`);
  const organizationA = organizationAResult.rows[0].result.organizationId;
  const entityAResult = await db.query(`select public.create_operating_entity_and_book('${organizationA}','Atlas LLC','Atlas','US','company','USD','Operating book','62000000-0000-4000-8000-000000000002') as result`);
  const entityA = entityAResult.rows[0].result.operatingEntityId;
  const bookA = entityAResult.rows[0].result.accountingBookId;

  const propertyA1Result = await db.query(`
    select public.create_property('${organizationA}','${entityA}','${bookA}','US_NATIONAL','Maple Court','multifamily','100 Maple Street',null,'Richmond','VA','23220','US','America/New_York','63000000-0000-4000-8000-000000000003') as result
  `);
  const propertyA1 = propertyA1Result.rows[0].result.propertyId;
  const propertyA1Replay = await db.query(`
    select public.create_property('${organizationA}','${entityA}','${bookA}','US_NATIONAL','Maple Court','multifamily','100 Maple Street',null,'Richmond','VA','23220','US','America/New_York','63000000-0000-4000-8000-000000000003') as result
  `);
  assert(propertyA1Replay.rows[0].result.propertyId === propertyA1, "Property idempotency replay returned another resource.");

  const propertyA2Result = await db.query(`
    select public.create_property('${organizationA}','${entityA}','${bookA}','US_NATIONAL','Oak House','single_family','42 Oak Avenue',null,'Richmond','VA','23221','US','America/New_York','64000000-0000-4000-8000-000000000004') as result
  `);
  const propertyA2 = propertyA2Result.rows[0].result.propertyId;
  const firstUnit = await db.query(`select public.create_unit('${organizationA}','${propertyA1}',null,'101','Apartment',2,1,850,'65000000-0000-4000-8000-000000000005') as result`);
  assert(firstUnit.rows[0].result.activeUnitUsage === 1, "The first active unit did not meter as one.");

  await db.exec(`
    reset role;
    insert into public.organization_memberships(organization_id,user_id,role_code,status,starts_at)
    values ('${organizationA}','${manager}','property_manager','active',now()-interval '1 day');
    insert into public.membership_property_scopes(organization_id,membership_id,property_id)
    select '${organizationA}',id,'${propertyA1}' from public.organization_memberships where organization_id='${organizationA}' and user_id='${manager}';
    set role authenticated;
    set request.jwt.claim.sub='${manager}';
  `);
  const scopedProperties = await db.query(`select id from public.properties order by id`);
  assert(scopedProperties.rows.length === 1 && scopedProperties.rows[0].id === propertyA1, "Property-scoped manager saw an unassigned property.");
  await expectDatabaseError(
    () => db.query(`select public.create_unit('${organizationA}','${propertyA2}',null,'A','House',3,2,1400,'66000000-0000-4000-8000-000000000006')`),
    "PROPERTY_SCOPE_DENIED",
  );
  const scopedUnit = await db.query(`select public.create_unit('${organizationA}','${propertyA1}',null,'102','Apartment',1,1,650,'67000000-0000-4000-8000-000000000007') as result`);
  assert(scopedUnit.rows[0].result.activeUnitUsage === 2, "Scoped unit command returned the wrong active-unit usage.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${ownerB}'`);
  const organizationBResult = await db.query(`select public.create_organization('Beacon','beacon','self_managing','CA','en-CA','America/Toronto','2026-07-20','68000000-0000-4000-8000-000000000008') as result`);
  const organizationB = organizationBResult.rows[0].result.organizationId;
  const entityBResult = await db.query(`select public.create_operating_entity_and_book('${organizationB}','Beacon Inc','Beacon','CA','company','CAD','Operating book','69000000-0000-4000-8000-000000000009') as result`);
  const entityB = entityBResult.rows[0].result.operatingEntityId;
  const bookB = entityBResult.rows[0].result.accountingBookId;
  const propertyBResult = await db.query(`select public.create_property('${organizationB}','${entityB}','${bookB}','CA_NATIONAL','Harbour Home','single_family','10 King Street',null,'Toronto','ON','M5H 1A1','CA','America/Toronto','70000000-0000-4000-8000-000000000010') as result`);
  const propertyB = propertyBResult.rows[0].result.propertyId;

  await db.exec(`reset role; update public.organization_subscriptions set plan_code='free' where organization_id='${organizationB}'`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${ownerB}'`);
  await db.query(`select public.create_unit('${organizationB}','${propertyB}',null,'Main','House',3,2,1600,'71000000-0000-4000-8000-000000000011')`);
  await expectDatabaseError(
    () => db.query(`select public.create_unit('${organizationB}','${propertyB}',null,'Second','House',1,1,500,'72000000-0000-4000-8000-000000000012')`),
    "PLAN_LIMIT_EXCEEDED",
  );

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${ownerA}'`);
  const visibleToOwnerA = await db.query(`select id from public.properties order by id`);
  assert(visibleToOwnerA.rows.length === 2 && visibleToOwnerA.rows.every((row) => row.id !== propertyB), "RLS exposed another organization's property.");
  await expectDatabaseError(
    () => db.query(`select public.create_property('${organizationA}','${entityA}','${bookA}','CA_NATIONAL','Wrong Country','single_family','1 Error Road',null,'Richmond','VA','23220','US','America/New_York','73000000-0000-4000-8000-000000000013')`),
    "COUNTRY_PROFILE_MISMATCH",
  );

  await db.exec("reset role");
  await expectDatabaseError(
    () => db.exec(`insert into public.units(organization_id,property_id,unit_code) values ('${organizationB}','${propertyA1}','cross-org')`),
    "violates foreign key constraint",
  );
  const traces = await db.query(`
    select
      (select count(*)::integer from audit.audit_events where action_code='property.created') as property_audits,
      (select count(*)::integer from private.outbox_events where event_type='unit.created') as unit_events,
      (select count(*)::integer from public.usage_records where meter_code='active_units') as usage_records
  `);
  assert(traces.rows[0].property_audits === 3, "Expected one property audit per successful property command.");
  assert(traces.rows[0].unit_events === 3, "Expected one unit event per successful unit command.");
  assert(traces.rows[0].usage_records === 3, "Expected one usage record per successful unit command.");

  await db.close();
  return { properties: 3, units: 3, scopedManagerVisibleProperties: 1, enforcedFreeUnitLimit: 1 };
}

async function validateDocuments() {
  const db = createDatabase();
  await prepareSupabasePrelude(db);
  await db.exec(foundationSql);
  await db.exec(portfolioSql);
  await db.exec(documentsSql);

  const adminA = "00000000-0000-4000-8000-000000000021";
  const adminB = "00000000-0000-4000-8000-000000000022";
  const manager = "00000000-0000-4000-8000-000000000023";
  await db.exec(`insert into auth.users(id) values ('${adminA}'),('${adminB}'),('${manager}')`);

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${adminA}'`);
  const orgAResult = await db.query(`select public.create_organization('Document A','document-a','property_manager','US','en-US','America/New_York','2026-07-20','81000000-0000-4000-8000-000000000001') as result`);
  const orgA = orgAResult.rows[0].result.organizationId;
  const entityAResult = await db.query(`select public.create_operating_entity_and_book('${orgA}','Document A LLC','Document A','US','company','USD','Operating book','82000000-0000-4000-8000-000000000002') as result`);
  const propertyAResult = await db.query(`select public.create_property('${orgA}','${entityAResult.rows[0].result.operatingEntityId}','${entityAResult.rows[0].result.accountingBookId}','US_NATIONAL','Secure House','single_family','1 Private Way',null,'Richmond','VA','23220','US','America/New_York','83000000-0000-4000-8000-000000000003') as result`);
  const propertyA = propertyAResult.rows[0].result.propertyId;

  const grantResult = await db.query(`select public.create_document_upload_grant(
    '${orgA}','property','${propertyA}','signed_lease','Secure House lease','lease.pdf','application/pdf',1024,
    '84000000-0000-4000-8000-000000000004'
  ) as result`);
  const grant = grantResult.rows[0].result;
  assert(grant.storagePath.startsWith(`organizations/${orgA}/property/${propertyA}/`), "Upload path did not use the scoped private layout.");
  const grantReplay = await db.query(`select public.create_document_upload_grant(
    '${orgA}','property','${propertyA}','signed_lease','Secure House lease','lease.pdf','application/pdf',1024,
    '84000000-0000-4000-8000-000000000004'
  ) as result`);
  assert(grantReplay.rows[0].result.grantId === grant.grantId, "Upload-grant idempotency replay returned another grant.");
  await expectDatabaseError(
    () => db.query(`select public.create_document_upload_grant('${orgA}','property','${propertyA}','bad','Bad','bad.html','text/html',100,'85000000-0000-4000-8000-000000000005')`),
    "MIME_TYPE_NOT_ALLOWED",
  );

  await db.exec(`insert into storage.objects(bucket_id,name,owner_id) values ('private-documents','${grant.storagePath}','${adminA}')`);
  const checksum = "a".repeat(64);
  await expectDatabaseError(
    () => db.query(`select public.finalize_document('${adminA}','${grant.grantId}','${checksum}','86000000-0000-4000-8000-000000000006')`),
    "permission denied for function finalize_document",
  );
  await db.exec("reset role; set role service_role");
  const finalized = await db.query(`select public.finalize_document('${adminA}','${grant.grantId}','${checksum}','86000000-0000-4000-8000-000000000006') as result`);
  assert(finalized.rows[0].result.scanStatus === "pending", "Finalized upload did not remain in scan quarantine.");
  const finalizedReplay = await db.query(`select public.finalize_document('${adminA}','${grant.grantId}','${checksum}','86000000-0000-4000-8000-000000000006') as result`);
  assert(finalizedReplay.rows[0].result.documentId === finalized.rows[0].result.documentId, "Finalize idempotency replay returned another document.");

  await db.exec(`
    reset role;
    insert into public.organization_memberships(organization_id,user_id,role_code,status,starts_at)
    values ('${orgA}','${manager}','property_manager','active',now()-interval '1 day');
    insert into public.membership_property_scopes(organization_id,membership_id,property_id)
    select '${orgA}',id,'${propertyA}' from public.organization_memberships where organization_id='${orgA}' and user_id='${manager}';
    set role authenticated; set request.jwt.claim.sub='${manager}';
  `);
  const scopedGrant = await db.query(`select public.create_document_upload_grant(
    '${orgA}','property','${propertyA}','property_record','Inspection','inspection.jpg','image/jpeg',2048,
    '87000000-0000-4000-8000-000000000007'
  ) as result`);
  assert(Boolean(scopedGrant.rows[0].result.grantId), "Property-scoped manager could not create a property upload grant.");
  await expectDatabaseError(
    () => db.query(`select public.create_document_upload_grant('${orgA}','organization','${orgA}','portfolio_import','Source','source.csv','text/csv',50,'88000000-0000-4000-8000-000000000008')`),
    "PARENT_SCOPE_DENIED",
  );

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${adminB}'`);
  const orgBResult = await db.query(`select public.create_organization('Document B','document-b','self_managing','CA','en-CA','America/Toronto','2026-07-20','89000000-0000-4000-8000-000000000009') as result`);
  const orgB = orgBResult.rows[0].result.organizationId;
  const invisibleDocuments = await db.query(`select count(*)::integer as count from public.documents where organization_id='${orgA}'`);
  assert(invisibleDocuments.rows[0].count === 0, "Document RLS exposed another organization's register.");
  await expectDatabaseError(
    () => db.exec(`insert into storage.objects(bucket_id,name,owner_id) values ('private-documents','${scopedGrant.rows[0].result.storagePath}','${adminB}')`),
    "violates row-level security policy",
  );
  await expectDatabaseError(
    () => db.query(`select public.create_document_upload_grant('${orgA}','property','${propertyA}','other','Intrusion','x.pdf','application/pdf',10,'90000000-0000-4000-8000-000000000010')`),
    "PARENT_SCOPE_DENIED",
  );

  await db.exec("reset role");
  const traces = await db.query(`select
    (select count(*)::integer from audit.audit_events where action_code='document.uploaded') as audits,
    (select count(*)::integer from private.outbox_events where event_type='document.uploaded') as events,
    (select count(*)::integer from public.document_versions where upload_status='quarantined') as quarantined
  `);
  assert(traces.rows[0].audits === 1 && traces.rows[0].events === 1, "Document finalization did not write audit and outbox traces.");
  assert(traces.rows[0].quarantined === 1, "Finalized document skipped quarantine.");

  await db.close();
  return { organizations: 2, verifiedUploads: 1, propertyScopedGrant: 1, quarantined: traces.rows[0].quarantined, isolatedOrganization: orgB };
}

async function validateImports() {
  const db = createDatabase();
  await prepareSupabasePrelude(db);
  await db.exec(foundationSql);
  await db.exec(portfolioSql);
  await db.exec(documentsSql);
  await db.exec(importsSql);

  const adminA = "00000000-0000-4000-8000-000000000031";
  const adminB = "00000000-0000-4000-8000-000000000032";
  const manager = "00000000-0000-4000-8000-000000000033";
  const sourceDocument = "91000000-0000-4000-8000-000000000001";
  const sourceVersion = "92000000-0000-4000-8000-000000000002";
  await db.exec(`insert into auth.users(id) values ('${adminA}'),('${adminB}'),('${manager}')`);

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${adminA}'`);
  const orgResult = await db.query(`select public.create_organization('Import Atlas','import-atlas','property_manager','US','en-US','America/New_York','2026-07-20','93000000-0000-4000-8000-000000000003') as result`);
  const orgA = orgResult.rows[0].result.organizationId;
  await db.query(`select public.create_operating_entity_and_book('${orgA}','Import Atlas LLC','Import Atlas','US','company','USD','Operating book','94000000-0000-4000-8000-000000000004') as result`);

  await db.exec(`
    reset role;
    insert into public.documents(id,organization_id,document_type,title,source,status,operator_supplied_unverified,created_by)
    values ('${sourceDocument}','${orgA}','portfolio_import','Portfolio source','operator_supplied','active',true,'${adminA}');
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
    values ('${sourceVersion}','${orgA}','${sourceDocument}',1,'private-documents','organizations/${orgA}/organization/${orgA}/${sourceVersion}/portfolio.csv','text/csv',512,'${"b".repeat(64)}','portfolio.csv','${adminA}','clean');
    set role authenticated; set request.jwt.claim.sub='${adminA}';
  `);

  const headers = ["Property Name","Property Type","Address","City","State","Postal","Country","Time Zone","Unit","Unit Type","Beds","Baths","Sq Ft"];
  const rows = [
    { "Property Name":"Maple Court","Property Type":"multifamily","Address":"100 Maple Street","City":"Richmond","State":"VA","Postal":"23220","Country":"US","Time Zone":"America/New_York","Unit":"101","Unit Type":"Apartment","Beds":"2","Baths":"1","Sq Ft":"850" },
    { "Property Name":"Maple Court","Property Type":"multifamily","Address":"100 Maple Street","City":"Richmond","State":"VA","Postal":"23220","Country":"US","Time Zone":"America/New_York","Unit":"102","Unit Type":"Apartment","Beds":"1","Baths":"1","Sq Ft":"650" },
    { "Property Name":"Oak House","Property Type":"single_family","Address":"42 Oak Avenue","City":"Richmond","State":"VA","Postal":"23221","Country":"US","Time Zone":"America/New_York","Unit":"","Unit Type":"","Beds":"","Baths":"","Sq Ft":"" },
  ];
  const mapping = {
    propertyName:"Property Name",propertyType:"Property Type",addressLine1:"Address",locality:"City",
    subdivisionCode:"State",postalCode:"Postal",countryCode:"Country",timeZone:"Time Zone",
    unitCode:"Unit",unitType:"Unit Type",bedrooms:"Beds",bathrooms:"Baths",squareFeet:"Sq Ft",
  };
  const options = { dedupeMode:"strict",dateLocale:"en-US" };
  const createResult = await db.query(`select public.create_import_job('${orgA}','portfolio','${sourceDocument}','${sourceVersion}','${JSON.stringify(headers)}'::jsonb,'${JSON.stringify(rows)}'::jsonb,'95000000-0000-4000-8000-000000000005') as result`);
  const importJob = createResult.rows[0].result.importJobId;
  const createReplay = await db.query(`select public.create_import_job('${orgA}','portfolio','${sourceDocument}','${sourceVersion}','${JSON.stringify(headers)}'::jsonb,'${JSON.stringify(rows)}'::jsonb,'95000000-0000-4000-8000-000000000005') as result`);
  assert(createReplay.rows[0].result.importJobId === importJob, "Import creation replay returned another job.");

  const validation = await db.query(`select public.validate_portfolio_import('${importJob}','${JSON.stringify(mapping)}'::jsonb,'${JSON.stringify(options)}'::jsonb) as result`);
  assert(validation.rows[0].result.status === "ready", "Valid portfolio rows did not reach ready status.");
  assert(validation.rows[0].result.totals.creates === 4, "Validation did not deduplicate the repeated property resource.");
  const validationHash = validation.rows[0].result.validationHash;
  const committed = await db.query(`select public.commit_portfolio_import('${importJob}','${validationHash}') as result`);
  assert(committed.rows[0].result.committed.properties === 2 && committed.rows[0].result.committed.units === 2, "Atomic import committed the wrong resource counts.");
  const commitReplay = await db.query(`select public.commit_portfolio_import('${importJob}','${validationHash}') as result`);
  assert(commitReplay.rows[0].result.reportDocumentId === committed.rows[0].result.reportDocumentId, "Commit replay returned another report document.");
  await expectDatabaseError(() => db.query(`select public.commit_portfolio_import('${importJob}','${"c".repeat(64)}')`), "VALIDATION_HASH_CONFLICT");

  await db.exec(`
    reset role;
    insert into public.organization_memberships(organization_id,user_id,role_code,status,starts_at)
    values ('${orgA}','${manager}','property_manager','active',now()-interval '1 day');
    insert into public.membership_property_scopes(organization_id,membership_id,property_id)
    select '${orgA}',m.id,p.id from public.organization_memberships m cross join lateral (select id from public.properties where organization_id='${orgA}' order by created_at limit 1) p
    where m.organization_id='${orgA}' and m.user_id='${manager}';
    set role authenticated; set request.jwt.claim.sub='${manager}';
  `);
  await expectDatabaseError(
    () => db.query(`select public.create_import_job('${orgA}','portfolio','${sourceDocument}','${sourceVersion}','${JSON.stringify(headers)}'::jsonb,'${JSON.stringify(rows)}'::jsonb,'96000000-0000-4000-8000-000000000006')`),
    "PROPERTY_SCOPE_DENIED",
  );

  await db.exec(`reset role; update public.organization_subscriptions set plan_code='starter' where organization_id='${orgA}'; set role authenticated; set request.jwt.claim.sub='${adminA}'`);
  const tooManyRows = Array.from({ length: 9 }, (_, index) => ({ ...rows[0], Unit: String(201 + index) }));
  const limitedCreate = await db.query(`select public.create_import_job('${orgA}','portfolio','${sourceDocument}','${sourceVersion}','${JSON.stringify(headers)}'::jsonb,'${JSON.stringify(tooManyRows)}'::jsonb,'97000000-0000-4000-8000-000000000007') as result`);
  const limitedJob = limitedCreate.rows[0].result.importJobId;
  const limitedValidation = await db.query(`select public.validate_portfolio_import('${limitedJob}','${JSON.stringify(mapping)}'::jsonb,'${JSON.stringify(options)}'::jsonb) as result`);
  assert(limitedValidation.rows[0].result.status === "ready", "Limit test import did not validate.");
  const unitsBeforeFailure = await db.query(`select count(*)::integer as count from public.units where organization_id='${orgA}'`);
  const limitedCommit = await db.query(`select public.commit_portfolio_import('${limitedJob}','${limitedValidation.rows[0].result.validationHash}') as result`);
  const unitsAfterFailure = await db.query(`select count(*)::integer as count from public.units where organization_id='${orgA}'`);
  assert(limitedCommit.rows[0].result.status === "failed", "Plan-limit commit did not fail safely.");
  assert(unitsBeforeFailure.rows[0].count === unitsAfterFailure.rows[0].count, "Failed import left partially committed units.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${adminB}'`);
  const orgBResult = await db.query(`select public.create_organization('Import Beacon','import-beacon','self_managing','CA','en-CA','America/Toronto','2026-07-20','98000000-0000-4000-8000-000000000008') as result`);
  const orgB = orgBResult.rows[0].result.organizationId;
  const invisibleJobs = await db.query(`select count(*)::integer as count from public.import_jobs where organization_id='${orgA}'`);
  assert(invisibleJobs.rows[0].count === 0, "Import-job RLS exposed another organization's jobs.");
  // validateImports replays only through the imports migration, so the unscoped form still exists here.
  // The organization-scoped form is exercised in validateRecurringCharges, which replays the whole chain.
  await expectDatabaseError(() => db.query(`select public.get_import_job_detail('${importJob}')`), "IMPORT_NOT_FOUND");

  await db.exec("reset role");
  const traces = await db.query(`select
    (select count(*)::integer from audit.audit_events where action_code='import.created') as created_audits,
    (select count(*)::integer from private.outbox_events where event_type='import.validated') as validated_events,
    (select count(*)::integer from private.outbox_events where event_type='import.committed') as committed_events,
    (select count(*)::integer from private.outbox_events where event_type='import.failed') as failed_events
  `);
  assert(traces.rows[0].created_audits === 2 && traces.rows[0].validated_events === 2, "Import creation or validation traces are incomplete.");
  assert(traces.rows[0].committed_events === 1 && traces.rows[0].failed_events === 1, "Import completion/failure events are incomplete.");
  await db.close();
  return { organizations: 2, importedProperties: 2, importedUnits: 2, atomicLimitFailure: true, isolatedOrganization: orgB };
}

async function validateLeasing() {
  const db = createDatabase();
  await prepareSupabasePrelude(db);
  await db.exec(foundationSql);
  await db.exec(portfolioSql);
  await db.exec(documentsSql);
  await db.exec(leasingSql);

  const admin = "00000000-0000-4000-8000-000000000041";
  const scopedLeasingAgent = "00000000-0000-4000-8000-000000000042";
  const residentA = "00000000-0000-4000-8000-000000000043";
  const residentB = "00000000-0000-4000-8000-000000000044";
  const outsider = "00000000-0000-4000-8000-000000000045";
  await db.exec(`insert into auth.users(id) values ('${admin}'),('${scopedLeasingAgent}'),('${residentA}'),('${residentB}'),('${outsider}')`);

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const organizationResult = await db.query(`select public.create_organization('Lease Atlas','lease-atlas','property_manager','US','en-US','America/New_York','2026-07-20','a1000000-0000-4000-8000-000000000001') as result`);
  const organizationId = organizationResult.rows[0].result.organizationId;
  const entityResult = await db.query(`select public.create_operating_entity_and_book('${organizationId}','Lease Atlas LLC','Lease Atlas','US','company','USD','Virginia book','a2000000-0000-4000-8000-000000000002') as result`);
  const operatingEntityId = entityResult.rows[0].result.operatingEntityId;
  const accountingBookId = entityResult.rows[0].result.accountingBookId;
  const propertyResult = await db.query(`select public.create_property('${organizationId}','${operatingEntityId}','${accountingBookId}','US_NATIONAL','River House','multifamily','10 River Road',null,'Richmond','VA','23220','US','America/New_York','a3000000-0000-4000-8000-000000000003') as result`);
  const propertyId = propertyResult.rows[0].result.propertyId;
  const unitAResult = await db.query(`select public.create_unit('${organizationId}','${propertyId}',null,'101','Apartment',2,1,850,'a4000000-0000-4000-8000-000000000004') as result`);
  const unitA = unitAResult.rows[0].result.unitId;
  const unitBResult = await db.query(`select public.create_unit('${organizationId}','${propertyId}',null,'102','Apartment',1,1,650,'a5000000-0000-4000-8000-000000000005') as result`);
  const unitB = unitBResult.rows[0].result.unitId;

  const signedDocumentA = "a6000000-0000-4000-8000-000000000006";
  const signedVersionA = "a7000000-0000-4000-8000-000000000007";
  const signedDocumentB = "a8000000-0000-4000-8000-000000000008";
  const signedVersionB = "a9000000-0000-4000-8000-000000000009";
  const pendingDocument = "aa000000-0000-4000-8000-000000000010";
  const pendingVersion = "ab000000-0000-4000-8000-000000000011";
  const overlapDocument = "ac100000-0000-4000-8000-000000000011";
  const overlapVersion = "ac200000-0000-4000-8000-000000000011";
  await db.exec(`
    reset role;
    insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,source,status,operator_supplied_unverified,created_by) values
      ('${signedDocumentA}','${organizationId}','${propertyId}','${unitA}','signed_lease','Unit 101 signed lease','operator_supplied','active',true,'${admin}'),
      ('${signedDocumentB}','${organizationId}','${propertyId}','${unitB}','signed_lease','Unit 102 signed lease','operator_supplied','active',true,'${admin}'),
      ('${pendingDocument}','${organizationId}','${propertyId}','${unitB}','signed_lease','Pending lease','operator_supplied','active',true,'${admin}'),
      ('${overlapDocument}','${organizationId}','${propertyId}','${unitA}','signed_lease','Overlapping lease','operator_supplied','active',true,'${admin}');
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status) values
      ('${signedVersionA}','${organizationId}','${signedDocumentA}',1,'private-documents','lease-a.pdf','application/pdf',100,'${"d".repeat(64)}','lease-a.pdf','${admin}','clean'),
      ('${signedVersionB}','${organizationId}','${signedDocumentB}',1,'private-documents','lease-b.pdf','application/pdf',100,'${"e".repeat(64)}','lease-b.pdf','${admin}','clean'),
      ('${pendingVersion}','${organizationId}','${pendingDocument}',1,'private-documents','pending.pdf','application/pdf',100,'${"f".repeat(64)}','pending.pdf','${admin}','quarantined'),
      ('${overlapVersion}','${organizationId}','${overlapDocument}',1,'private-documents','overlap.pdf','application/pdf',100,'${"1".repeat(64)}','overlap.pdf','${admin}','clean');
    set role authenticated; set request.jwt.claim.sub='${admin}';
  `);

  const householdA = { displayName: "Jordan Rivera household", members: [{ firstName: "Jordan", lastName: "Rivera", email: "jordan@example.com", phoneE164: "+12025550110", primaryContact: true, financiallyResponsible: true }] };
  const leaseA = { source: "operator_supplied", externalReference: "LEGACY-101", startDate: "2026-01-01", endDate: "2026-12-31", rentAmountMinor: 185000, currencyCode: "USD", rentFrequency: "monthly", signedDocumentId: signedDocumentA };
  const readyDocuments = await db.query(`select d.id from public.documents d where d.id='${signedDocumentA}' and d.organization_id='${organizationId}' and d.property_id='${propertyId}' and d.unit_id='${unitA}' and d.status='active' and d.tenancy_id is null and d.document_type in ('signed_lease','lease') and exists(select 1 from public.document_versions dv where dv.document_id=d.id and dv.organization_id=d.organization_id and dv.upload_status='clean')`);
  assert(readyDocuments.rows.length === 1, "The clean signed lease fixture is not visible to the activating operator.");
  const activation = await db.query(`select public.activate_existing_lease('${organizationId}','${propertyId}','${unitA}','${JSON.stringify(householdA)}'::jsonb,'${JSON.stringify(leaseA)}'::jsonb,42500,'2026-08-01','ac000000-0000-4000-8000-000000000012') as result`);
  const tenancyA = activation.rows[0].result.tenancyId;
  const replay = await db.query(`select public.activate_existing_lease('${organizationId}','${propertyId}','${unitA}','${JSON.stringify(householdA)}'::jsonb,'${JSON.stringify(leaseA)}'::jsonb,42500,'2026-08-01','ac000000-0000-4000-8000-000000000012') as result`);
  assert(replay.rows[0].result.tenancyId === tenancyA, "Lease activation replay returned another tenancy.");
  await expectDatabaseError(
    () => db.query(`select public.activate_existing_lease('${organizationId}','${propertyId}','${unitA}','${JSON.stringify({ ...householdA, displayName: "Changed" })}'::jsonb,'${JSON.stringify(leaseA)}'::jsonb,42500,'2026-08-01','ac000000-0000-4000-8000-000000000012')`),
    "IDEMPOTENCY_CONFLICT",
  );
  const balance = await db.query(`select sum(debit_minor)::integer as debits,sum(credit_minor)::integer as credits from public.journal_entries where tenancy_id='${tenancyA}'`);
  assert(balance.rows[0].debits === 42500 && balance.rows[0].credits === 42500, "Opening balance journal was not balanced.");
  const attached = await db.query(`select tenancy_id,operator_supplied_unverified from public.documents where id='${signedDocumentA}'`);
  assert(attached.rows[0].tenancy_id === tenancyA && attached.rows[0].operator_supplied_unverified, "Signed lease disclaimer or tenancy link was not retained.");

  const rowsBeforeOverlap = await db.query(`select count(*)::integer as people from public.people`);
  await expectDatabaseError(
    () => db.query(`select public.activate_existing_lease('${organizationId}','${propertyId}','${unitA}','${JSON.stringify({ displayName: "Overlap", members: [{ firstName: "Casey", lastName: "Lee", primaryContact: true, financiallyResponsible: true }] })}'::jsonb,'${JSON.stringify({ ...leaseA, signedDocumentId: overlapDocument })}'::jsonb,0,null,'ad000000-0000-4000-8000-000000000013')`),
    "TENANCY_OVERLAP",
  );
  const rowsAfterOverlap = await db.query(`select count(*)::integer as people from public.people`);
  assert(rowsAfterOverlap.rows[0].people === rowsBeforeOverlap.rows[0].people, "Rejected overlap left partial household rows.");
  await expectDatabaseError(
    () => db.query(`select public.activate_existing_lease('${organizationId}','${propertyId}','${unitB}','${JSON.stringify({ displayName: "No primary", members: [{ firstName: "A", lastName: "B", primaryContact: false, financiallyResponsible: true }] })}'::jsonb,'${JSON.stringify({ ...leaseA, signedDocumentId: signedDocumentB })}'::jsonb,0,null,'ae000000-0000-4000-8000-000000000014')`),
    "PRIMARY_CONTACT_REQUIRED",
  );
  await expectDatabaseError(
    () => db.query(`select public.activate_existing_lease('${organizationId}','${propertyId}','${unitB}','${JSON.stringify(householdA)}'::jsonb,'${JSON.stringify({ ...leaseA, currencyCode: "CAD", signedDocumentId: signedDocumentB })}'::jsonb,0,null,'af000000-0000-4000-8000-000000000015')`),
    "CURRENCY_MISMATCH",
  );
  await expectDatabaseError(
    () => db.query(`select public.activate_existing_lease('${organizationId}','${propertyId}','${unitB}','${JSON.stringify(householdA)}'::jsonb,'${JSON.stringify({ ...leaseA, signedDocumentId: pendingDocument })}'::jsonb,0,null,'b0000000-0000-4000-8000-000000000016')`),
    "SIGNED_DOCUMENT_NOT_READY",
  );

  await db.exec(`
    reset role;
    insert into public.organization_memberships(organization_id,user_id,role_code,status,starts_at)
    values ('${organizationId}','${scopedLeasingAgent}','leasing_agent','active',now()-interval '1 day');
    insert into public.membership_property_scopes(organization_id,membership_id,property_id)
    select '${organizationId}',id,'${propertyId}' from public.organization_memberships where organization_id='${organizationId}' and user_id='${scopedLeasingAgent}';
    set role authenticated; set request.jwt.claim.sub='${scopedLeasingAgent}';
  `);
  const householdB = { displayName: "Morgan Chen household", members: [{ firstName: "Morgan", lastName: "Chen", email: "morgan@example.com", primaryContact: true, financiallyResponsible: true }] };
  const leaseB = { ...leaseA, externalReference: "LEGACY-102", signedDocumentId: signedDocumentB };
  await expectDatabaseError(
    () => db.query(`select public.activate_existing_lease('${organizationId}','${propertyId}','${unitB}','${JSON.stringify(householdB)}'::jsonb,'${JSON.stringify(leaseB)}'::jsonb,1000,'2026-08-01','b1000000-0000-4000-8000-000000000017')`),
    "FINANCE_PERMISSION_REQUIRED",
  );
  const scopedActivation = await db.query(`select public.activate_existing_lease('${organizationId}','${propertyId}','${unitB}','${JSON.stringify(householdB)}'::jsonb,'${JSON.stringify(leaseB)}'::jsonb,0,'2026-08-01','b2000000-0000-4000-8000-000000000018') as result`);
  const tenancyB = scopedActivation.rows[0].result.tenancyId;

  await db.exec("reset role");
  const personAResult = await db.query(`select hm.person_id from public.household_members hm where hm.household_id='${activation.rows[0].result.householdId}' and hm.is_primary_contact`);
  const personBResult = await db.query(`select hm.person_id from public.household_members hm where hm.household_id='${scopedActivation.rows[0].result.householdId}' and hm.is_primary_contact`);
  await db.exec(`insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status) values
    ('${residentA}','${organizationId}','resident_person','${personAResult.rows[0].person_id}','active'),
    ('${residentB}','${organizationId}','resident_person','${personBResult.rows[0].person_id}','active')`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${residentA}'`);
  const residentVisibility = await db.query(`select
    (select count(*)::integer from public.tenancies) as tenancies,
    (select count(*)::integer from public.people) as people,
    (select count(*)::integer from public.leases) as leases,
    (select count(*)::integer from public.documents where document_type='signed_lease') as documents`);
  assert(residentVisibility.rows[0].tenancies === 1 && residentVisibility.rows[0].people === 1 && residentVisibility.rows[0].leases === 1 && residentVisibility.rows[0].documents === 1, `Resident RLS exposed another household or hid the resident's lease: ${JSON.stringify(residentVisibility.rows[0])}`);

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${outsider}'`);
  const outsiderVisibility = await db.query(`select count(*)::integer as count from public.tenancies`);
  assert(outsiderVisibility.rows[0].count === 0, "Unrelated user could read a tenancy.");
  await expectDatabaseError(
    () => db.query(`select public.activate_existing_lease('${organizationId}','${propertyId}','${unitB}','${JSON.stringify(householdB)}'::jsonb,'${JSON.stringify(leaseB)}'::jsonb,0,null,'b3000000-0000-4000-8000-000000000019')`),
    "PROPERTY_SCOPE_DENIED",
  );

  await db.exec("reset role");
  const traces = await db.query(`select
    (select count(*)::integer from private.outbox_events where event_type='lease.recorded') as leases,
    (select count(*)::integer from private.outbox_events where event_type='tenancy.activated') as tenancies,
    (select count(*)::integer from private.outbox_events where event_type='charge_schedule.created') as schedules,
    (select count(*)::integer from private.outbox_events where event_type='opening_balance.posted') as opening_balances
  `);
  assert(traces.rows[0].leases === 2 && traces.rows[0].tenancies === 2 && traces.rows[0].schedules === 2 && traces.rows[0].opening_balances === 1, "Lease activation audit/outbox traces are incomplete.");
  await db.close();
  return { activatedTenancies: 2, balancedOpeningBalance: true, residentVisibleTenancies: residentVisibility.rows[0].tenancies, isolatedTenancy: tenancyB };
}

/**
 * Create an organization the way the product now does: the server derives the actor from the session
 * and calls the service_role-only command. The browser surface (public.create_organization) is revoked
 * by the contract release, so a test that still called it would be asserting a path that no longer
 * exists in the deployed end state.
 *
 * Restores the caller's authenticated role afterwards so surrounding assertions are unaffected.
 */
async function createOrganizationAsServer(db, actorId, argsSql, { aal } = {}) {
  await db.exec("reset role; set role service_role");
  const result = await db.query(`select public.create_organization_as_actor('${actorId}',${argsSql}) as result`);
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${actorId}'`);
  if (aal) await db.exec(`set request.jwt.claim.aal='${aal}'`);
  return result;
}

/**
 * Owners see unit counts for the properties they own today -- and nothing else. Runs inside a rolled-back
 * transaction so the extra owner, units and relationship it creates never reach later assertions.
 */
async function validateOwnerPropertyOccupancy(db, { organizationId, propertyId, admin, resident }) {
  const owner = "c4100000-0000-4000-8000-000000000041";
  const entity = "c4200000-0000-4000-8000-000000000042";
  const read = async (who) => {
    await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${who}'; set request.jwt.claim.aal='aal1'`);
    const result = (await db.query("select public.get_owner_property_occupancy() as result")).rows[0].result;
    await db.exec("reset role");
    return result;
  };
  await db.exec("reset role; begin");
  try {
    await db.exec(`insert into auth.users(id) values ('${owner}');
      insert into public.owner_entities(id,organization_id,display_name,entity_type)
        values ('${entity}','${organizationId}','Occupancy Owner','person');
      insert into public.ownership_interests(organization_id,property_id,owner_entity_id,ownership_fraction,effective_from)
        values ('${organizationId}','${propertyId}','${entity}',0.1,current_date-1);
      insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status)
        values ('${owner}','${organizationId}','owner_entity','${entity}','active');`);
    // Counted independently of the function: units in service, and units with someone living there today.
    const expected = (await db.query(`select
      (select count(*)::int from public.units u where u.property_id=$1 and u.operational_status<>'retired' and u.archived_at is null) as total,
      (select count(distinct t.unit_id)::int from public.tenancies t join public.units u on u.id=t.unit_id
        where u.property_id=$1 and u.operational_status<>'retired' and u.archived_at is null
          and t.status in ('active','notice_given','move_out_in_progress')
          and daterange(t.possession_start,coalesce(t.possession_end,'infinity'::date),'[]') @> current_date) as occupied,
      (select name from public.properties where id=$1) as name`, [propertyId])).rows[0];
    const first = await read(owner);
    assert(first.items.length === 1, "Owner occupancy did not return exactly the one owned property.");
    const [row] = first.items;
    assert(JSON.stringify(Object.keys(row).sort()) === JSON.stringify(["occupiedUnits", "propertyId", "propertyName", "totalUnits", "vacantUnits"]),
      "Owner occupancy returned fields beyond the property counts.");
    assert(row.propertyId === propertyId && row.propertyName === expected.name, "Owner occupancy named the wrong property.");
    assert(row.totalUnits === expected.total && row.occupiedUnits === expected.occupied
      && row.vacantUnits === expected.total - expected.occupied, "Owner occupancy counts disagree with the units and tenancies.");

    await db.exec(`insert into public.units(organization_id,property_id,unit_code,operational_status)
      values ('${organizationId}','${propertyId}','OCC-VACANT','active'),('${organizationId}','${propertyId}','OCC-RETIRED','retired');`);
    const added = (await read(owner)).items[0];
    assert(added.totalUnits === row.totalUnits + 1 && added.vacantUnits === row.vacantUnits + 1 && added.occupiedUnits === row.occupiedUnits,
      "A new vacant unit was not counted, or a retired unit was.");

    for (const who of [admin, resident]) {
      assert((await read(who)).items.length === 0, "Someone who does not own the property saw its occupancy.");
    }
    await db.exec(`update public.ownership_interests set effective_from=current_date+1 where owner_entity_id='${entity}'`);
    assert((await read(owner)).items.length === 0, "An ownership interest that starts tomorrow already showed occupancy.");
    await db.exec(`update public.ownership_interests set effective_from=current_date-1 where owner_entity_id='${entity}';
      update public.user_relationships set status='revoked' where user_id='${owner}';`);
    assert((await read(owner)).items.length === 0, "A revoked owner still saw occupancy.");
  } finally {
    await db.exec("reset role; rollback");
  }
  for (const role of ["anon", "service_role"]) {
    await expectDatabaseError(() => db.exec(`set role ${role}; select public.get_owner_property_occupancy()`), "permission denied");
    await db.exec("reset role");
  }
  await db.exec("set role authenticated; reset request.jwt.claim.sub");
  await expectDatabaseError(() => db.query("select public.get_owner_property_occupancy()"), "AUTHENTICATION_REQUIRED");
  await db.exec("reset role");
}

/**
 * Owners open the evidence files on an approval request addressed to their owner entity -- and nothing
 * else. Every refusal must be the same not-found error. Runs inside a rolled-back transaction so the
 * documents, versions and ownership changes it makes never reach later assertions.
 */
async function validateOwnerApprovalEvidence(db, {
  organizationId, propertyId, otherOrganizationId, otherPropertyId, admin, resident, coordinator,
  ownerA, ownerB, ownerEntityA, ownerEntityB, approvalA, approvalB, evidenceDocumentId, workOrderId, otherWorkOrderId,
}) {
  const notFound = "OWNER_APPROVAL_EVIDENCE_NOT_FOUND";
  const actAs = (who) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${who}'; set request.jwt.claim.aal='aal1'`);
  const open = async (who, approvalId, documentId) => {
    await actAs(who);
    const result = (await db.query("select public.get_owner_approval_evidence_file($1,$2) as result", [approvalId, documentId])).rows[0].result;
    await db.exec("reset role");
    return result;
  };
  const detail = async (who, approvalId) => {
    await actAs(who);
    const result = (await db.query("select public.get_owner_approval_detail($1) as result", [approvalId])).rows[0].result;
    await db.exec("reset role");
    return result;
  };
  // A raised error aborts the surrounding transaction, so each refusal runs inside its own savepoint.
  let refusals = 0;
  const refused = async (label, who, approvalId, documentId) => {
    await db.exec("reset role; savepoint owner_evidence_refusal");
    try {
      await expectDatabaseError(() => open(who, approvalId, documentId), notFound);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    } finally {
      await db.exec("rollback to savepoint owner_evidence_refusal; release savepoint owner_evidence_refusal; reset role");
    }
    refusals += 1;
  };
  const evidenceOf = async (who, approvalId, documentId) =>
    (await detail(who, approvalId)).evidence.find((file) => file.documentId === documentId);
  const currentVersion = async (documentId) => (await db.query(`select d.title,dv.id,dv.original_filename,dv.mime_type,
      dv.storage_bucket,dv.storage_path,dv.size_bytes::integer as size_bytes
    from public.documents d join public.document_versions dv on dv.document_id=d.id and dv.organization_id=d.organization_id
    where d.id=$1 order by dv.version_number desc limit 1`, [documentId])).rows[0];
  const addEvidence = (documentId, versionId, organization, property, uploadStatus, attachTo) => db.exec(`
    insert into public.documents(id,organization_id,property_id,document_type,title,status)
      values ('${documentId}','${organization}','${property}','work_order_evidence','Synthetic evidence ${documentId.slice(-4)}','active');
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,upload_status)
      values ('${versionId}','${organization}','${documentId}',1,'private-documents',
        'organizations/${organization}/work_order/${attachTo ?? documentId}/${versionId}/evidence.pdf',
        'application/pdf',2048,'${"a".repeat(64)}','evidence-${documentId.slice(-4)}.pdf','${uploadStatus}');
    ${attachTo ? `insert into private.work_order_evidence(organization_id,work_order_id,document_id)
      values ('${organization}','${attachTo}','${documentId}');` : ""}`);

  await db.exec("reset role; begin");
  try {
    // The owner the request is addressed to receives exactly the current clean version's coordinates.
    const expected = await currentVersion(evidenceDocumentId);
    const file = await open(ownerA, approvalA, evidenceDocumentId);
    assert(JSON.stringify(Object.keys(file).sort())
      === JSON.stringify(["documentId", "fileName", "mimeType", "storageBucket", "storagePath", "versionId"]),
    "The evidence release returned fields beyond the file's storage coordinates.");
    assert(file.documentId === evidenceDocumentId && file.versionId === expected.id && file.storageBucket === expected.storage_bucket
      && file.storagePath === expected.storage_path && file.fileName === expected.original_filename && file.mimeType === expected.mime_type,
    "The evidence release did not return the current clean version of the requested file.");

    const ownDetail = await detail(ownerA, approvalA);
    assert(ownDetail.items.length === 1 && ownDetail.evidence.length === ownDetail.items[0].evidenceCount,
      "The owner's evidence list disagrees with the approval's evidence count.");
    const listed = ownDetail.evidence.find((item) => item.documentId === evidenceDocumentId);
    assert(listed && JSON.stringify(Object.keys(listed).sort())
      === JSON.stringify(["availability", "documentId", "mimeType", "sizeBytes", "source", "title", "uploadedAt"]),
    "The owner's evidence list returned fields beyond the file metadata.");
    assert(listed.source === "work_order", "Work-order evidence was not marked as coming from the work order.");
    assert(listed.availability === "available" && listed.title === expected.title && listed.mimeType === expected.mime_type
      && Number(listed.sizeBytes) === Number(expected.size_bytes), "The owner's evidence list misdescribed the clean file.");
    assert(!JSON.stringify(ownDetail).includes(expected.storage_path), "The approval detail leaked a storage path.");

    // A co-owner opens the same file through the request addressed to their own owner entity only. The
    // chain edits co-owner B's interest earlier, so its dates are pinned here rather than inherited.
    await db.exec(`update public.ownership_interests set effective_to=current_date-1
      where owner_entity_id='${ownerEntityB}' and property_id='${propertyId}'`);
    await refused("A co-owner whose ownership ended yesterday released evidence", ownerB, approvalB, evidenceDocumentId);
    await db.exec(`update public.ownership_interests set effective_to=null
      where owner_entity_id='${ownerEntityB}' and property_id='${propertyId}'`);
    assert((await open(ownerB, approvalB, evidenceDocumentId)).versionId === expected.id,
      "A co-owner could not open the evidence on their own approval request.");
    await refused("Another owner entity's approval released evidence", ownerB, approvalA, evidenceDocumentId);
    await refused("An approval addressed to another owner entity released evidence", ownerA, approvalB, evidenceDocumentId);
    const crossDetail = await detail(ownerB, approvalA);
    assert(crossDetail.items.length === 0 && crossDetail.evidence.length === 0,
      "Another owner entity saw the evidence list on an approval not addressed to them.");
    await refused("A resident opened owner approval evidence", resident, approvalA, evidenceDocumentId);
    await refused("A staff user with no owner relationship opened owner approval evidence", admin, approvalA, evidenceDocumentId);
    await refused("A property-scoped coordinator opened owner approval evidence", coordinator, approvalA, evidenceDocumentId);
    assert((await detail(admin, approvalA)).evidence.length === 0, "Staff without an owner relationship saw the owner evidence list.");
    await refused("A missing approval id released evidence", ownerA, null, evidenceDocumentId);
    await refused("A missing document id released evidence", ownerA, approvalA, null);
    await refused("A document id used as an approval id released evidence", ownerA, evidenceDocumentId, evidenceDocumentId);

    // The same gate as the approval read: ownership in effect today, an active relationship, an active
    // entity. Each change is undone by its savepoint, so the next case starts from the owner's real access.
    for (const [label, change] of [
      ["An ownership interest that ended yesterday", `update public.ownership_interests set effective_to=current_date-1
        where owner_entity_id='${ownerEntityA}' and property_id='${propertyId}'`],
      ["An ownership interest that starts tomorrow", `update public.ownership_interests set effective_from=current_date+1,effective_to=null
        where owner_entity_id='${ownerEntityA}' and property_id='${propertyId}'`],
      ["A revoked owner relationship", `update public.user_relationships set status='revoked'
        where user_id='${ownerA}' and relationship_id='${ownerEntityA}'`],
      ["An inactive owner entity", `update public.owner_entities set status='inactive' where id='${ownerEntityA}'`],
    ]) {
      await db.exec(`reset role; savepoint owner_evidence_gate; ${change}`);
      try {
        await refused(`${label} released evidence`, ownerA, approvalA, evidenceDocumentId);
        assert((await detail(ownerA, approvalA)).evidence.length === 0, `${label} still listed the approval's evidence.`);
      } finally {
        await db.exec("rollback to savepoint owner_evidence_gate; release savepoint owner_evidence_gate; reset role");
      }
    }
    assert((await open(ownerA, approvalA, evidenceDocumentId)).versionId === expected.id,
      "Restoring the owner's access did not restore the evidence release.");

    // A clean evidence file on another work order of the same property is not this approval's evidence.
    const elsewhere = "c4300000-0000-4000-8000-000000000043";
    await addEvidence(elsewhere, "c4310000-0000-4000-8000-000000000043", organizationId, propertyId, "clean", otherWorkOrderId);
    await refused("Evidence attached to another work order released through this approval", ownerA, approvalA, elsewhere);
    const unattached = "c4400000-0000-4000-8000-000000000044";
    await addEvidence(unattached, "c4410000-0000-4000-8000-000000000044", organizationId, propertyId, "clean", null);
    await refused("A clean document attached to no work order released through this approval", ownerA, approvalA, unattached);

    // A clean file in another organization can neither be released nor attached across organizations.
    const foreign = "c4500000-0000-4000-8000-000000000045";
    await addEvidence(foreign, "c4510000-0000-4000-8000-000000000045", otherOrganizationId, otherPropertyId, "clean", null);
    await refused("Another organization's document released through this approval", ownerA, approvalA, foreign);
    for (const organization of [organizationId, otherOrganizationId]) {
      await db.exec("savepoint owner_evidence_cross_org");
      await expectDatabaseError(() => db.exec(`insert into private.work_order_evidence(organization_id,work_order_id,document_id)
        values ('${organization}','${workOrderId}','${foreign}')`), "violates foreign key constraint");
      await db.exec("rollback to savepoint owner_evidence_cross_org; release savepoint owner_evidence_cross_org");
    }
    assert(!(await detail(ownerA, approvalA)).evidence.some((item) => [elsewhere, unattached, foreign].includes(item.documentId)),
      "The owner's evidence list named a file that is not attached to the approval's work order.");

    // Only a current version that passed malware scanning is released; every other state is listed, never served.
    const scanned = "c4600000-0000-4000-8000-000000000046";
    await addEvidence(scanned, "c4610000-0000-4000-8000-000000000046", organizationId, propertyId, "quarantined", workOrderId);
    for (const [status, availability] of [["quarantined", "checking"], ["scanning", "checking"], ["rejected", "unavailable"], ["deleted", "unavailable"]]) {
      await db.exec(`update public.document_versions set upload_status='${status}' where document_id='${scanned}'`);
      assert((await evidenceOf(ownerA, approvalA, scanned))?.availability === availability,
        `An evidence file whose version is ${status} was not listed as ${availability}.`);
      await refused(`An evidence file whose version is ${status} was released`, ownerA, approvalA, scanned);
    }
    await db.exec(`update public.document_versions set upload_status='clean' where document_id='${scanned}'`);
    assert((await open(ownerA, approvalA, scanned)).versionId === "c4610000-0000-4000-8000-000000000046",
      "A clean evidence file was withheld from the owner.");
    await db.exec(`update public.documents set status='void' where id='${scanned}'`);
    assert((await evidenceOf(ownerA, approvalA, scanned))?.availability === "unavailable", "A voided evidence file was listed as available.");
    await refused("A voided evidence file was released", ownerA, approvalA, scanned);

    // A newer version still being scanned withholds the file; the older clean version is not served in its place.
    await db.exec(`insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,upload_status,supersedes_version_id)
      values ('c4700000-0000-4000-8000-000000000047','${organizationId}','${evidenceDocumentId}',2,'private-documents',
        'organizations/${organizationId}/work_order/${workOrderId}/c4700000-0000-4000-8000-000000000047/after-v2.jpg',
        'image/jpeg',512,'${"b".repeat(64)}','after-v2.jpg','quarantined','${expected.id}')`);
    assert((await evidenceOf(ownerA, approvalA, evidenceDocumentId))?.availability === "checking",
      "A file whose newest version is unscanned was still listed as available.");
    await refused("An older clean version was served while the newest version is unscanned", ownerA, approvalA, evidenceDocumentId);
  } finally {
    await db.exec("rollback");
    await db.exec("reset role");
  }

  // Nobody reaches the release or the raw evidence projection without an authenticated session.
  for (const role of ["anon", "service_role"]) {
    await expectDatabaseError(() => db.exec(`set role ${role};
      select public.get_owner_approval_evidence_file('${approvalA}','${evidenceDocumentId}')`), "permission denied");
    await db.exec("reset role");
  }
  for (const role of ["anon", "authenticated", "service_role"]) {
    await expectDatabaseError(() => db.exec(`set role ${role};
      select * from private.owner_approval_evidence_files('${approvalA}')`), "permission denied");
    await db.exec("reset role");
  }
  await db.exec("set role authenticated; reset request.jwt.claim.sub");
  await expectDatabaseError(() => db.query("select public.get_owner_approval_evidence_file($1,$2)", [approvalA, evidenceDocumentId]),
    "AUTHENTICATION_REQUIRED");
  await db.exec("reset role");
  return { refusals };
}

// Opening balances are payable: every positive opening balance is one open charge on the SAME
// journal (no second posting), the backfill never bills more than is still owed, and a manual
// payment can settle it.
async function validateOpeningBalanceCharges(db, { admin, tenancyId, evidenceDocumentId }) {
  await db.exec("reset role");
  const receivableSql = (tenancy) => `coalesce((select sum(e.debit_minor-e.credit_minor) from public.journal_entries e
    join public.ledger_accounts a on a.id=e.ledger_account_id join public.tenancies t on t.id=e.tenancy_id
    where e.tenancy_id=${tenancy} and e.receivable_account_id=t.receivable_account_id and a.account_code='1100'),0)`;
  const openRemainingSql = (tenancy) => `coalesce((select sum(c.amount_minor-coalesce((select sum(pa.amount_minor) from public.payment_allocations pa
    where pa.charge_id=c.id and pa.reversed_at is null),0)) from public.charges c where c.tenancy_id=${tenancy} and c.status in ('open','partially_paid')),0)`;

  const backfill = (await db.query(`select
      (select count(*)::integer from public.charges where charge_type='opening_balance') as charges,
      (select count(distinct journal_transaction_id)::integer from public.charges where charge_type='opening_balance') as journals,
      (select count(*)::integer from public.charges c join public.journal_entries e on e.journal_transaction_id=c.journal_transaction_id
        join public.ledger_accounts a on a.id=e.ledger_account_id
        where c.charge_type='opening_balance' and a.account_code='1100' and (c.amount_minor>e.debit_minor or c.charge_schedule_id is not null)) as oversized,
      (select count(*)::integer from (select distinct c.tenancy_id from public.charges c where c.charge_type='opening_balance') o
        where ${openRemainingSql("o.tenancy_id")} > ${receivableSql("o.tenancy_id")}) as overbilled,
      (select count(*)::integer from public.journal_transactions jt where jt.transaction_type='opening_balance') as opening_journals`)).rows[0];
  assert(backfill.charges > 0, "No earlier opening balance became a payable charge.");
  assert(backfill.charges === backfill.journals, "An opening balance produced more than one charge.");
  assert(backfill.oversized === 0, "An opening-balance charge is larger than its receivable leg or claims a schedule.");
  assert(backfill.overbilled === 0, "The backfill billed more than a tenancy still owes.");

  const tenancy = (await db.query(`select t.organization_id,t.receivable_account_id,t.property_id,t.unit_id,t.status,p.accounting_book_id,p.operating_entity_id,l.currency_code
    from public.tenancies t join public.properties p on p.id=t.property_id join public.leases l on l.id=t.lease_id where t.id=$1`, [tenancyId])).rows[0];
  const balanceBefore = Number((await db.query(`select ${receivableSql(`'${tenancyId}'`)} as v`)).rows[0].v);
  const txId = "c7000000-0000-4000-8000-000000000701";
  const correlationId = "c7000000-0000-4000-8000-000000000702";
  await db.exec(`begin;
    insert into public.ledger_accounts(organization_id,accounting_book_id,account_code,account_name,account_class,normal_balance)
    values ('${tenancy.organization_id}','${tenancy.accounting_book_id}','1100','Accounts receivable','asset','debit'),
           ('${tenancy.organization_id}','${tenancy.accounting_book_id}','3900','Opening balance equity','equity','credit')
    on conflict (accounting_book_id,account_code) do nothing;
    insert into public.journal_transactions(id,organization_id,operating_entity_id,accounting_book_id,transaction_type,effective_date,source_type,source_id,idempotency_key,currency_code,correlation_id,created_by,metadata)
    values ('${txId}','${tenancy.organization_id}','${tenancy.operating_entity_id}','${tenancy.accounting_book_id}','opening_balance',current_date,'tenancy','${tenancyId}','opening:qa-opening-charge-0001','${tenancy.currency_code}','${correlationId}','${admin}','{}'::jsonb);
    insert into public.journal_entries(journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,debit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo)
    select '${txId}','${tenancy.organization_id}','${tenancy.accounting_book_id}',a.id,42000,'${tenancy.property_id}','${tenancy.unit_id}','${tenancyId}','${tenancy.receivable_account_id}','Opening resident balance'
    from public.ledger_accounts a where a.accounting_book_id='${tenancy.accounting_book_id}' and a.account_code='1100';
    insert into public.journal_entries(journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,credit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo)
    select '${txId}','${tenancy.organization_id}','${tenancy.accounting_book_id}',a.id,42000,'${tenancy.property_id}','${tenancy.unit_id}','${tenancyId}','${tenancy.receivable_account_id}','Opening resident balance offset'
    from public.ledger_accounts a where a.accounting_book_id='${tenancy.accounting_book_id}' and a.account_code='3900';
  commit;`);
  const posted = (await db.query(`select c.id,c.amount_minor,c.status,c.due_date,c.charge_schedule_id,c.receivable_account_id,
      (select count(*)::integer from public.charges x where x.journal_transaction_id='${txId}') as charges,
      (select count(*)::integer from public.journal_transactions j where j.correlation_id='${correlationId}') as journals,
      (select count(*)::integer from audit.audit_events ae where ae.resource_id=c.id and ae.action_code='charge.posted' and ae.correlation_id='${correlationId}') as audits,
      (select count(*)::integer from private.outbox_events oe where oe.aggregate_id=c.id and oe.event_type='charge.posted' and oe.correlation_id='${correlationId}') as events
    from public.charges c where c.journal_transaction_id='${txId}'`)).rows[0];
  assert(posted && posted.charges === 1 && Number(posted.amount_minor) === 42000 && posted.status === "open" && posted.charge_schedule_id === null,
    "A new opening balance did not become exactly one open, unscheduled charge for its full amount.");
  assert(posted.receivable_account_id === tenancy.receivable_account_id, "The opening-balance charge is on the wrong receivable account.");
  assert(posted.journals === 1, "The opening-balance charge posted a second journal.");
  assert(posted.audits === 1 && posted.events === 1, "The opening-balance charge is missing its audit or outbox trace.");
  const balancePosted = Number((await db.query(`select ${receivableSql(`'${tenancyId}'`)} as v`)).rows[0].v);
  assert(balancePosted === balanceBefore + 42000, "Creating the opening-balance charge changed the receivable by more than the opening balance.");

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'; set request.jwt.claim.aal='aal2'`);
  const receivedAt = (await db.query("select now()::text as received_at")).rows[0].received_at;
  const payment = (await db.query(`select public.record_manual_payment('${tenancy.organization_id}','${tenancyId}','check',42000,'${tenancy.currency_code}','${receivedAt}','Opening balance paid by check','${evidenceDocumentId}','${JSON.stringify([{ chargeId: posted.id, amountMinor: 42000 }])}'::jsonb,'CHECK-OPENING-1','manual-payment-opening-0001') as result`)).rows[0].result;
  await db.exec("reset role");
  const settled = (await db.query(`select c.status,${receivableSql(`'${tenancyId}'`)} as balance from public.charges c where c.id=$1`, [posted.id])).rows[0];
  assert(payment.paymentId && settled.status === "paid", "A manual payment could not settle the opening-balance charge.");
  assert(Number(settled.balance) === balanceBefore, "Paying the opening balance did not return the receivable to its prior balance.");
  return { backfilledCharges: backfill.charges, settledOpeningMinor: 42000 };
}

async function validateRecurringCharges() {
  const db = createDatabase();
  await prepareSupabasePrelude(db);
  await db.exec(foundationSql);
  await db.exec(portfolioSql);
  await db.exec(documentsSql);
  await db.exec(importsSql);
  await db.exec(leasingSql);
  await db.exec(financeSql);
  await db.exec(manualPaymentsSql);
  await db.exec(contractCorrectionsSql);
  await db.exec(paymentCorrectionsSql);
  await db.exec(stripeOnboardingSql);
  await db.exec(residentPaymentSessionSql);
  await db.exec(stripeWebhookSql);
  await db.exec(providerRefundsSql);
  await db.exec(paymentDisputesSql);
  await db.exec(settlementReconciliationSql);
  await db.exec(paymentFailureRetrySql);
  await db.exec(maintenanceIntakeSql);
  await db.exec(workOrdersSql);
  await db.exec(ownerApprovalsSql);
  await db.exec(ownerStatementsSql);
  await db.exec(ownerRemittancesSql);
  await db.exec(ownerRemittanceIndexesSql);
  await db.exec(ownerRemittanceConstraintsSql);
  await db.exec(ownerRemittanceProjectionSql);
  await db.exec(conversationMessagingSql);
  await db.exec(conversationMessagingIndexesSql);
  await db.exec(announcementsSql);
  await db.exec(announcementIndexesSql);
  await db.exec(privacyRequestsSql);
  await db.exec(staffAccessSql);
  await db.exec(staffAccessIndexesSql);
  await db.exec(notificationPreferencesSql);
  await db.exec(operatorCommandCenterSql);
  await db.exec(operatorGlobalSearchSql);
  await db.exec(legacyPaymentExportSql);
  await db.exec(relationshipInvitationsSql);
  await db.exec(maintenanceCostSql);
  await db.exec(reconciliationResolutionSql);
  await db.exec(receivableWriteOffSql);
  await db.exec(ownerPortalInviteStateSql);
  await db.exec(journalIdempotencyActorScopeSql);
  await db.exec(platformControlPlaneSql);
  await db.exec(documentDeliverySql);
  await db.exec(documentDeliveryRecipientReadSql);
  await db.exec(platformSupportQueriesSql);
  await db.exec(platformControlPlaneHardeningSql);
  await db.exec(occupiedLeaseImportSql);
  await db.exec(notificationWorkerSql);
  await db.exec(documentDeliveryChannelsSql);
  await db.exec(combinedImportSql);
  await db.exec(residentBalanceImportSql);
  await db.exec(xlsxSourceDocumentsSql);
  await db.exec(secureLinkRawTokenSql);
  await db.exec(documentScanLifecycleSql);
  await db.exec(runtimeSchedulerSql);
  await db.exec(activeOrganizationContextSql);
  await db.exec(batchAReviewCorrectionsSql);
  await db.exec(organizationCreationBoundarySql);
  await db.exec(scanRecoveryTracingSql);
  await db.exec(relationshipProjectionsSql);
  await db.exec(runtimeDiagnosticsSql);
  await db.exec(ownerSetupSql);
  await db.exec(documentSignaturesSql);
  await db.exec(invitationActivationTokenSql);
  await db.exec(deferredConstraintAuthoritySql);
  await db.exec(activationTokenBoundsSql);
  await db.exec(platformBusinessOverviewSql);
  await db.exec(livingCommunityPresentationSql);
  await db.exec(livingCommunityControlsSql);
  await db.exec(vendorManagementSql);
  await db.exec(invitationEmailDeliverySql);
  await db.exec(homeownerRentalSql);
  await db.exec(homeownerLeaseSql);
  await db.exec(sharedListingSql);
  await db.exec(rentalInquirySql);
  await db.exec(rentalTourSql);
  await db.exec(rentalApplicationSql);
  await db.exec(rentalMarketplaceSql);
  await db.exec(rentalInquiryNotificationSql);
  await db.exec(rentalInquirySummarySql);
  await db.exec(rentalListingRequirementsSql);
  await db.exec(rentalApplicationPrivateEvidenceSql);
  await db.exec(ownershipInvariantsSql);
  await db.exec(scopedPaymentExportSql);
  await db.exec(platformBillingSql);
  await db.exec(platformBillingUsageSql);
  await db.exec(platformFreePlanSql);
  await db.exec(platformUpgradeSql);
  await db.exec(organizationClosureSql);
  // The CONTRACT release replays last, exactly as a correct rollout applies it: after every additive
  // migration AND after the compatible application build. Its revocations are still proven here — the
  // separation is about when a human may apply them, not about whether they are tested.
  await db.exec(closeUnscopedOperatorSurfacesSql);
  await db.exec(retireInvitationEmailMarksSql);
  await db.exec(retireImplicitPaymentExportSql);

  const admin = "c1000000-0000-4000-8000-000000000001";
  const resident = "c2000000-0000-4000-8000-000000000002";
  const outsider = "c3000000-0000-4000-8000-000000000003";
  const ownerA = "c4000000-0000-4000-8000-000000000004";
  const ownerB = "c5000000-0000-4000-8000-000000000005";
  await db.exec(`insert into auth.users(id) values ('${admin}'),('${resident}'),('${outsider}'),('${ownerA}'),('${ownerB}')`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const organization = (await createOrganizationAsServer(db, admin, `'Finance Atlas','finance-atlas','property_manager','US','en-US','America/New_York','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef','finance-org-0001'`)).rows[0].result;
  const entity = (await db.query(`select public.create_operating_entity_and_book('${organization.organizationId}','Finance Atlas LLC','Finance Atlas','US','company','USD','Operating book','finance-book-0001') as result`)).rows[0].result;
  const returnUrl = "https://app.crecy.example/settings/payments?stripe=return";
  const refreshUrl = "https://app.crecy.example/settings/payments?stripe=refresh";
  await expectDatabaseError(() => db.query(`select public.prepare_stripe_onboarding_link(
    '${organization.organizationId}','${entity.operatingEntityId}','${returnUrl}','${refreshUrl}','stripe-onboarding-0001'
  )`), "MFA_REQUIRED");
  await db.exec("set request.jwt.claim.aal='aal2'");
  const onboardingContext = (await db.query(`select public.prepare_stripe_onboarding_link(
    '${organization.organizationId}','${entity.operatingEntityId}','${returnUrl}','${refreshUrl}','stripe-onboarding-0001'
  ) as result`)).rows[0].result;
  assert(onboardingContext.countryCode === "US" && onboardingContext.providerAccountId === null, "Stripe onboarding preparation did not return the authorized entity context.");
  await db.exec("reset role; set role service_role");
  const stripeLinkUrl = "https://connect.stripe.com/setup/s/acct_testFinance/abc123";
  const providerConnection = (await db.query(`select public.complete_stripe_onboarding_link(
    '${admin}','aal2','${organization.organizationId}','${entity.operatingEntityId}','acct_testFinance',
    '{"card_payments":"inactive","transfers":"inactive"}'::jsonb,
    '{"currentlyDue":["business_profile.url"],"eventuallyDue":[],"pastDue":[],"pendingVerification":[],"disabledReason":null}'::jsonb,
    false,false,'${stripeLinkUrl}',now()+interval '30 minutes','${returnUrl}','${refreshUrl}','stripe-onboarding-0001'
  ) as result`)).rows[0].result;
  assert(providerConnection.providerConnectionId && providerConnection.url === stripeLinkUrl, "Stripe onboarding completion did not persist the provider connection.");
  const providerReplay = (await db.query(`select public.complete_stripe_onboarding_link(
    '${admin}','aal2','${organization.organizationId}','${entity.operatingEntityId}','acct_testFinance',
    '{}'::jsonb,'{"currentlyDue":[]}'::jsonb,true,true,
    'https://connect.stripe.com/setup/s/acct_testFinance/replay',now()+interval '30 minutes',
    '${returnUrl}','${refreshUrl}','stripe-onboarding-0001'
  ) as result`)).rows[0].result;
  assert(providerReplay.providerConnectionId === providerConnection.providerConnectionId && providerReplay.url === stripeLinkUrl, "Stripe onboarding replay did not return the canonical response.");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'; set request.jwt.claim.aal='aal2'`);
  const paymentSettings = (await db.query(`select public.get_payment_connection_settings('${organization.organizationId}') as result`)).rows[0].result;
  assert(paymentSettings.authenticatorLevel === "aal2" && paymentSettings.items.length === 1 && paymentSettings.items[0].status === "requirements_due", "Payment settings did not expose the MFA-gated provider state.");
  await expectDatabaseError(() => db.query(`insert into public.provider_connections(
    organization_id,operating_entity_id,provider_code,provider_account_id,account_configuration,dashboard_access,fees_payer,losses_collector,status
  ) values ('${organization.organizationId}','${entity.operatingEntityId}','stripe','acct_forged','standard','full','connected_account','stripe','pending')`), "permission denied");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${outsider}'; set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query(`select public.prepare_stripe_onboarding_link(
    '${organization.organizationId}','${entity.operatingEntityId}','${returnUrl}','${refreshUrl}','stripe-outsider-0001'
  )`), "ORGANIZATION_SCOPE_DENIED");
  // Since v4.2 A3 the operator surfaces are organization-scoped, so an unrelated user is refused BEFORE
  // any row is read rather than being handed a convincingly empty workspace.
  await expectDatabaseError(
    () => db.query(`select public.get_payment_connection_settings('${organization.organizationId}')`),
    "ORGANIZATION_SCOPE_DENIED",
  );
  await expectDatabaseError(() => db.query("select public.get_payment_connection_settings()"), "permission denied for function get_payment_connection_settings");
  await db.exec("reset role");
  const providerTraces = (await db.query(`select
    (select count(*)::integer from public.provider_connections where id='${providerConnection.providerConnectionId}') as connections,
    (select count(*)::integer from audit.audit_events where resource_id='${providerConnection.providerConnectionId}') as audits,
    (select count(*)::integer from private.outbox_events where aggregate_id='${providerConnection.providerConnectionId}') as events
  `)).rows[0];
  assert(providerTraces.connections === 1 && providerTraces.audits === 2 && providerTraces.events === 2, "Provider connection audit/outbox trace is incomplete or duplicated.");
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'; set request.jwt.claim.aal='aal2'`);
  const property = (await db.query(`select public.create_property('${organization.organizationId}','${entity.operatingEntityId}','${entity.accountingBookId}','US_NATIONAL','Maple Court','multifamily','100 Main Street',null,'Richmond','VA','23220','US','America/New_York','finance-property-0001') as result`)).rows[0].result;
  const unit = (await db.query(`select public.create_unit('${organization.organizationId}','${property.propertyId}',null,'101','Apartment',2,1,850,'finance-unit-0001') as result`)).rows[0].result;
  const documentId = "c4000000-0000-4000-8000-000000000004";
  const versionId = "c5000000-0000-4000-8000-000000000005";
  await db.exec(`
    reset role;
    insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,source,status,operator_supplied_unverified,created_by)
    values ('${documentId}','${organization.organizationId}','${property.propertyId}','${unit.unitId}','signed_lease','Unit 101 lease','operator_supplied','active',true,'${admin}');
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
    values ('${versionId}','${organization.organizationId}','${documentId}',1,'private-documents','finance-lease.pdf','application/pdf',100,'${"a".repeat(64)}','finance-lease.pdf','${admin}','clean');
    set role authenticated; set request.jwt.claim.sub='${admin}';
  `);
  const household = { displayName: "Avery Morgan household", members: [{ firstName: "Avery", lastName: "Morgan", email: "avery@example.com", primaryContact: true, financiallyResponsible: true }] };
  const lease = { source: "operator_supplied", externalReference: "FIN-101", startDate: "2026-01-01", endDate: "2027-12-31", rentAmountMinor: 185000, currencyCode: "USD", rentFrequency: "monthly", signedDocumentId: documentId };
  const activation = (await db.query(`select public.activate_existing_lease('${organization.organizationId}','${property.propertyId}','${unit.unitId}','${JSON.stringify(household)}'::jsonb,'${JSON.stringify(lease)}'::jsonb,42500,'2026-08-31','finance-lease-0001') as result`)).rows[0].result;
  await db.exec("reset role; set role service_role");
  const generated = (await db.query(`select public.generate_recurring_charges('2026-08-31',array['${activation.chargeScheduleId}'::uuid],'finance-worker-2026-08-31') as result`)).rows[0].result;
  assert(generated.generatedCount === 1 && generated.chargeIds.length === 1 && !generated.replayed, "Due rent charge was not generated exactly once.");
  const replay = (await db.query(`select public.generate_recurring_charges('2026-08-31',array['${activation.chargeScheduleId}'::uuid],'finance-worker-2026-08-31') as result`)).rows[0].result;
  assert(replay.replayed && replay.chargeIds[0] === generated.chargeIds[0], "Worker replay did not return the canonical charge.");
  const duplicateDateRun = (await db.query(`select public.generate_recurring_charges('2026-08-31',array['${activation.chargeScheduleId}'::uuid],'finance-worker-2026-08-31-retry') as result`)).rows[0].result;
  assert(duplicateDateRun.generatedCount === 0, "A second worker run duplicated the scheduled charge.");

  // ── The commit boundary ─────────────────────────────────────────────────────────────────────────
  // A DEFERRABLE INITIALLY DEFERRED constraint trigger does not run inside the security definer
  // command that queued it. It runs at COMMIT, and on the live PostgreSQL it runs as the SESSION
  // role. Measured directly against the production engine, a validator queued from inside a definer
  // function reported: "trigger ran as authenticated and saw 0 row(s)" — for a row that same
  // transaction had just inserted, hidden from the validator by the reader's own RLS policy. The two
  // consequences were a rent cron that had never committed a single charge (service_role holds no
  // SELECT on the financial tables, so every worker-driven write aborted at COMMIT with "permission
  // denied for table journal_entries" AFTER the command had returned a success payload), and a
  // balance check that sums only the legs the committing role happens to be allowed to read.
  //
  // PGlite does NOT reproduce this: it restores the definer's context when firing the deferred event,
  // so the probe below passes with or without the fix. That divergence is exactly why the structural
  // guard that follows — not this probe — is the protection. The probe is kept because it still
  // exercises the validators at a forced commit boundary, which is where a real imbalance would show.
  await db.exec("begin");
  const deferredWorkerRun = (await db.query(`select public.generate_recurring_charges('2026-09-30',array['${activation.chargeScheduleId}'::uuid],'finance-worker-deferred-commit') as result`)).rows[0].result;
  assert(deferredWorkerRun.generatedCount === 1, "The deferred-commit probe did not post a charge to validate.");
  await db.exec("set constraints all immediate");
  await db.exec("rollback");

  // The guard that actually holds the line, and the one that caught this: a constraint trigger firing
  // at commit must own the authority to read what it validates. If it does not, it is evaluated
  // against whatever subset the committing role can see, which is not a validation at all.
  await db.exec("reset role");
  const sessionRoleValidators = (await db.query(`
    select coalesce(json_agg(json_build_object('trigger',t.tgname,'function',p.proname) order by t.tgname),'[]'::json) as offenders
    from pg_trigger t
    join pg_proc p on p.oid=t.tgfoid
    where not t.tgisinternal and t.tgconstraint<>0 and t.tgdeferrable and not p.prosecdef`)).rows[0].offenders;
  assert(
    sessionRoleValidators.length === 0,
    `A deferred constraint trigger runs as the session role and will validate an RLS-filtered subset: ${JSON.stringify(sessionRoleValidators)}`,
  );
  await db.exec("reset role; set role service_role");

  await db.exec("reset role");
  const posting = (await db.query(`select
    c.amount_minor,c.due_date,c.currency_code,c.journal_transaction_id,
    sum(e.debit_minor)::integer as debits,sum(e.credit_minor)::integer as credits,
    s.next_run_on,
    (select count(*)::integer from private.outbox_events where event_type='charge.posted' and aggregate_id=c.id) as events
    from public.charges c
    join public.journal_entries e on e.journal_transaction_id=c.journal_transaction_id
    join public.charge_schedules s on s.id=c.charge_schedule_id
    where c.id='${generated.chargeIds[0]}'
    group by c.id,s.next_run_on`)).rows[0];
  assert(posting.amount_minor === 185000 && posting.debits === 185000 && posting.credits === 185000, "Rent posting did not create a balanced journal.");
  assert(new Date(posting.next_run_on).toISOString().slice(0,10)==="2026-09-30", "Month-end schedule advancement did not clamp the due day correctly.");
  assert(posting.events === 1, "Charge posting emitted the wrong number of outbox events.");
  await expectDatabaseError(() => db.query(`update public.accounting_books set functional_currency_code='CAD' where id='${entity.accountingBookId}'`), "ACCOUNTING_BOOK_CURRENCY_IMMUTABLE");
  await expectDatabaseError(() => db.query(`update public.journal_transactions set metadata='{}'::jsonb where id='${posting.journal_transaction_id}'`), "APPEND_ONLY_RECORD");
  await expectDatabaseError(() => db.query(`delete from public.journal_entries where journal_transaction_id='${posting.journal_transaction_id}'`), "APPEND_ONLY_RECORD");

  const evidenceDocumentId = "c6000000-0000-4000-8000-000000000006";
  await db.exec(`
    insert into public.documents(id,organization_id,property_id,unit_id,tenancy_id,document_type,title,source,status,operator_supplied_unverified,created_by)
    values ('${evidenceDocumentId}','${organization.organizationId}','${property.propertyId}','${unit.unitId}','${activation.tenancyId}','payment_evidence','Check 1042 scan','operator_supplied','active',true,'${admin}');
    insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
    values ('${organization.organizationId}','${evidenceDocumentId}',1,'private-documents','payment-evidence.pdf','application/pdf',100,'${"b".repeat(64)}','check-1042.pdf','${admin}','clean');
    set role authenticated; set request.jwt.claim.sub='${admin}';
  `);
  const receivedAt = (await db.query("select now()::text as received_at")).rows[0].received_at;
  const allocations = JSON.stringify([{ chargeId: generated.chargeIds[0], amountMinor: 85000 }]);
  const payment = (await db.query(`select public.record_manual_payment('${organization.organizationId}','${activation.tenancyId}','check',85000,'USD','${receivedAt}','Check received at the office','${evidenceDocumentId}','${allocations}'::jsonb,'CHECK-1042','manual-payment-0001') as result`)).rows[0].result;
  assert(payment.paymentId && payment.receiptDocumentId && payment.reconciliationStatus === "unreconciled", "Manual payment did not return its canonical receipt and reconciliation state.");
  const paymentReplay = (await db.query(`select public.record_manual_payment('${organization.organizationId}','${activation.tenancyId}','check',85000,'USD','${receivedAt}','Check received at the office','${evidenceDocumentId}','${allocations}'::jsonb,'CHECK-1042','manual-payment-0001') as result`)).rows[0].result;
  assert(paymentReplay.paymentId === payment.paymentId, "Manual payment replay did not return the canonical payment.");
  await expectDatabaseError(() => db.query(`select public.record_manual_payment('${organization.organizationId}','${activation.tenancyId}','check',85000,'USD','${receivedAt}','Changed reason','${evidenceDocumentId}','${allocations}'::jsonb,'CHECK-1042','manual-payment-0001')`), "IDEMPOTENCY_CONFLICT");
  await expectDatabaseError(() => db.query(`select public.record_manual_payment('${organization.organizationId}','${activation.tenancyId}','cash',1000,'USD','${receivedAt}','Cash received',null,'[{"chargeId":"${generated.chargeIds[0]}","amountMinor":1000}]'::jsonb,null,'manual-payment-no-evidence')`), "PAYMENT_EVIDENCE_REQUIRED");
  await expectDatabaseError(() => db.query(`select public.record_manual_payment('${organization.organizationId}','${activation.tenancyId}','check',100001,'USD','${receivedAt}','Over allocation check','${evidenceDocumentId}','[{"chargeId":"${generated.chargeIds[0]}","amountMinor":100001}]'::jsonb,'CHECK-1043','manual-payment-overalloc')`), "CHARGE_OVERALLOCATED");
  await expectDatabaseError(() => db.query(`select public.record_manual_payment('${organization.organizationId}','${activation.tenancyId}','check',1000,'USD','${receivedAt}','Duplicate reference','${evidenceDocumentId}','[{"chargeId":"${generated.chargeIds[0]}","amountMinor":1000}]'::jsonb,'CHECK-1042','manual-payment-duplicate')`), "DUPLICATE_EXTERNAL_REFERENCE");
  await expectDatabaseError(() => db.query(`insert into public.payments(organization_id,operating_entity_id,accounting_book_id,receivable_account_id,tenancy_id,public_reference,payment_source,amount_minor,currency_code) values ('${organization.organizationId}','${entity.operatingEntityId}','${entity.accountingBookId}','${activation.receivableAccountId}','${activation.tenancyId}','FORGED','cash',1,'USD')`), "permission denied");
  await db.exec("reset role");
  const paymentPosting = (await db.query(`select p.status,p.reconciliation_status,c.status as charge_status,d.source,d.operator_supplied_unverified,
    sum(e.debit_minor)::integer as debits,sum(e.credit_minor)::integer as credits,
    (select count(*)::integer from public.payment_allocations pa where pa.payment_id=p.id) as allocations,
    (select count(*)::integer from private.outbox_events oe where oe.aggregate_id=p.id and oe.event_type in ('manual_payment.recorded','payment.allocated','reconciliation_exception.created')) as payment_events,
    (select count(*)::integer from private.outbox_events oe where oe.aggregate_id=p.receipt_document_id and oe.event_type='receipt.generated') as receipt_events
    from public.payments p join public.documents d on d.id=p.receipt_document_id join public.charges c on c.id='${generated.chargeIds[0]}'
    join public.journal_entries e on e.journal_transaction_id=p.journal_transaction_id where p.id='${payment.paymentId}' group by p.id,c.status,d.source,d.operator_supplied_unverified`)).rows[0];
  assert(paymentPosting.debits === 85000 && paymentPosting.credits === 85000 && paymentPosting.allocations === 1, "Manual payment journal or allocation is incomplete.");
  assert(paymentPosting.status === "succeeded" && paymentPosting.charge_status === "partially_paid" && paymentPosting.payment_events === 3 && paymentPosting.receipt_events === 1, "Manual payment state or event trace is incomplete.");
  assert(paymentPosting.source === "system_generated" && !paymentPosting.operator_supplied_unverified, "Receipt document provenance is incorrect.");
  await expectDatabaseError(() => db.query(`update public.documents set title='Changed' where id='${payment.receiptDocumentId}'`), "APPEND_ONLY_RECORD");

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const metadataCorrection = (await db.query(`select public.reverse_or_correct_payment(
    '${payment.paymentId}','metadata_correction','Correct the check reference','succeeded',1,null,
    '{"manualReason":"Check received by the front office","externalReference":"CHECK-1042-CORRECTED"}'::jsonb,'payment-correction-meta-0001'
  ) as result`)).rows[0].result;
  assert(metadataCorrection.version === 2 && metadataCorrection.paymentStatus === "succeeded" && metadataCorrection.correctiveJournalTransactionId === null, "Metadata correction changed economic state or failed optimistic versioning.");
  const metadataReplay = (await db.query(`select public.reverse_or_correct_payment(
    '${payment.paymentId}','metadata_correction','Correct the check reference','succeeded',1,null,
    '{"manualReason":"Check received by the front office","externalReference":"CHECK-1042-CORRECTED"}'::jsonb,'payment-correction-meta-0001'
  ) as result`)).rows[0].result;
  assert(metadataReplay.version === metadataCorrection.version, "Payment correction replay did not return the canonical result.");

  const replacementAllocations = JSON.stringify([{ chargeId: generated.chargeIds[0], amountMinor: 85000 }]);
  const allocationCorrection = (await db.query(`select public.reverse_or_correct_payment(
    '${payment.paymentId}','allocation_correction','Reconfirm the intended rent allocation','succeeded',2,
    '${replacementAllocations}'::jsonb,null,'payment-correction-allocation-0001'
  ) as result`)).rows[0].result;
  assert(allocationCorrection.version === 3 && allocationCorrection.correctiveJournalTransactionId, "Allocation correction did not create its corrective journal.");
  await expectDatabaseError(() => db.query(`select public.reverse_or_correct_payment(
    '${payment.paymentId}','allocation_correction','Stale correction attempt','succeeded',2,
    '${replacementAllocations}'::jsonb,null,'payment-correction-stale-0001'
  )`), "PAYMENT_VERSION_CONFLICT");
  await expectDatabaseError(() => db.query(`update public.payment_allocations set amount_minor=1 where payment_id='${payment.paymentId}' and reversed_at is null`), "permission denied");

  const reversal = (await db.query(`select public.reverse_or_correct_payment(
    '${payment.paymentId}','reversal','Check was entered against the wrong resident','succeeded',3,null,null,
    'payment-correction-reversal-0001'
  ) as result`)).rows[0].result;
  assert(reversal.version === 4 && reversal.paymentStatus === "reversed" && reversal.correctiveJournalTransactionId, "Payment reversal did not return its terminal state and corrective journal.");
  const reversalReplay = (await db.query(`select public.reverse_or_correct_payment(
    '${payment.paymentId}','reversal','Check was entered against the wrong resident','succeeded',3,null,null,
    'payment-correction-reversal-0001'
  ) as result`)).rows[0].result;
  assert(reversalReplay.correctiveJournalTransactionId === reversal.correctiveJournalTransactionId, "Payment reversal replay created a second correction.");
  await db.exec("reset role");
  const correctionPosting = (await db.query(`select p.status,p.version,c.status as charge_status,p.manual_external_reference,
    (select count(*)::integer from public.payment_allocations pa where pa.payment_id=p.id) as allocation_rows,
    (select count(*)::integer from public.payment_allocations pa where pa.payment_id=p.id and pa.reversed_at is not null) as reversed_allocations,
    (select count(*)::integer from public.payment_allocations pa where pa.payment_id=p.id and pa.reversed_at is null) as active_allocations,
    (select count(*)::integer from audit.audit_events a where a.resource_id=p.id and a.action_code='payment.corrected') as correction_audits,
    (select count(*)::integer from private.outbox_events o where o.aggregate_id=p.id and o.event_type='payment.corrected') as correction_events,
    (select sum(e.debit_minor)::integer from public.journal_entries e where e.journal_transaction_id='${allocationCorrection.correctiveJournalTransactionId}') as allocation_debits,
    (select sum(e.credit_minor)::integer from public.journal_entries e where e.journal_transaction_id='${allocationCorrection.correctiveJournalTransactionId}') as allocation_credits,
    (select sum(e.debit_minor)::integer from public.journal_entries e where e.journal_transaction_id='${reversal.correctiveJournalTransactionId}') as reversal_debits,
    (select sum(e.credit_minor)::integer from public.journal_entries e where e.journal_transaction_id='${reversal.correctiveJournalTransactionId}') as reversal_credits
    from public.payments p join public.charges c on c.id='${generated.chargeIds[0]}' where p.id='${payment.paymentId}'`)).rows[0];
  assert(correctionPosting.status === "reversed" && correctionPosting.version === 4 && correctionPosting.charge_status === "open", "Reversal did not reopen the charge or advance payment state.");
  assert(correctionPosting.allocation_rows === 2 && correctionPosting.reversed_allocations === 2 && correctionPosting.active_allocations === 0, "Correction did not retain and reverse allocation history.");
  assert(correctionPosting.correction_audits === 3 && correctionPosting.correction_events === 3, "Correction audit/outbox trace is incomplete.");
  assert(correctionPosting.allocation_debits === 85000 && correctionPosting.allocation_credits === 85000 && correctionPosting.reversal_debits === 85000 && correctionPosting.reversal_credits === 85000, "Corrective journals are not balanced.");
  assert(correctionPosting.manual_external_reference === "CHECK-1042-CORRECTED", "Audited metadata correction was not applied.");
  await expectDatabaseError(() => db.query(`update public.payment_allocations set amount_minor=1 where payment_id='${payment.paymentId}'`), "PAYMENT_ALLOCATION_APPEND_ONLY");
  await expectDatabaseError(() => db.query(`update public.payments set amount_minor=1 where id='${payment.paymentId}'`), "PAYMENT_FINANCIAL_FIELDS_IMMUTABLE");

  const actorScopes = await db.query(`select count(*)::integer as total,count(actor_scope)::integer as scoped,
    count(*) filter (where actor_scope='user:'||actor_user_id::text)::integer as user_scoped
    from private.idempotency_records where actor_user_id is not null`);
  assert(actorScopes.rows[0].total === actorScopes.rows[0].scoped && actorScopes.rows[0].total === actorScopes.rows[0].user_scoped, "Idempotency actor scopes were not server-derived for existing and new commands.");
  await db.exec(`insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at) values (null,null,'SystemCorrectionTest','system-correction-key','hash-a',now()+interval '1 hour')`);
  await expectDatabaseError(() => db.query(`insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at) values (null,null,'SystemCorrectionTest','system-correction-key','hash-b',now()+interval '1 hour')`), "duplicate key");

  const refundId = "c7000000-0000-4000-8000-000000000007";
  await db.exec(`insert into public.payment_refunds(id,organization_id,payment_id,amount_minor,currency_code,reason,status,created_by)
    values ('${refundId}','${organization.organizationId}','${payment.paymentId}',50000,'USD','Resident refund requested','requested','${admin}')`);
  await expectDatabaseError(() => db.query(`insert into public.payment_refunds(organization_id,payment_id,amount_minor,currency_code,reason,status,created_by)
    values ('${organization.organizationId}','${payment.paymentId}',40000,'USD','Would exceed payment','pending','${admin}')`), "PAYMENT_OVERREFUNDED");
  await expectDatabaseError(() => db.query(`insert into public.payment_refunds(organization_id,payment_id,amount_minor,currency_code,reason,status,failure_code,created_by)
    values ('${organization.organizationId}','${payment.paymentId}',1000,'CAD','Wrong currency','failed','provider_declined','${admin}')`), "REFUND_CURRENCY_MISMATCH");
  await db.exec(`insert into public.payment_refunds(organization_id,payment_id,amount_minor,currency_code,reason,status,failure_code,created_by)
    values ('${organization.organizationId}','${payment.paymentId}',90000,'USD','Failed attempt does not consume refundable amount','failed','provider_declined','${admin}')`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const operatorRefunds = (await db.query(`select count(*)::integer as count from public.payment_refunds where payment_id='${payment.paymentId}'`)).rows[0].count;
  assert(operatorRefunds === 2, "Authorized finance operator cannot read persisted refunds.");
  await expectDatabaseError(() => db.query(`insert into public.payment_refunds(organization_id,payment_id,amount_minor,currency_code,reason) values ('${organization.organizationId}','${payment.paymentId}',1,'USD','Forged refund')`), "permission denied");
  await db.exec("reset role");

  const person = (await db.query(`select hm.person_id from public.household_members hm where hm.household_id='${activation.householdId}' and hm.is_primary_contact`)).rows[0].person_id;
  await db.exec(`insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status) values ('${resident}','${organization.organizationId}','resident_person','${person}','active')`);
  const maintenanceEvidenceId = "ca000000-0000-4000-8000-000000000010";
  await db.exec(`
    insert into public.documents(id,organization_id,property_id,unit_id,tenancy_id,document_type,title,source,status,operator_supplied_unverified,created_by)
    values ('${maintenanceEvidenceId}','${organization.organizationId}','${property.propertyId}','${unit.unitId}','${activation.tenancyId}','maintenance_evidence','Leaking sink','operator_supplied','active',true,'${resident}');
    insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
    values ('${organization.organizationId}','${maintenanceEvidenceId}',1,'private-documents','maintenance/sink.jpg','image/jpeg',100,'${"e".repeat(64)}','sink.jpg','${resident}','quarantined');
    set role authenticated; set request.jwt.claim.sub='${resident}';
  `);
  const residentUploadGrant = (await db.query(`select public.create_document_upload_grant(
    '${organization.organizationId}','tenancy','${activation.tenancyId}','maintenance_evidence','Bathroom leak','leak.jpg','image/jpeg',100,'maintenance-upload-grant-0001'
  ) as result`)).rows[0].result;
  assert(residentUploadGrant.grantId && residentUploadGrant.storagePath.includes(`/tenancy/${activation.tenancyId}/`), "Resident maintenance evidence did not receive a tenancy-scoped upload grant.");
  await expectDatabaseError(() => db.query(`select public.create_document_upload_grant(
    '${organization.organizationId}','tenancy','${activation.tenancyId}','signed_lease','Forged lease','lease.pdf','application/pdf',100,'maintenance-upload-grant-forged'
  )`), "upload_grants_tenancy_evidence_only");
  const preferredWindow = JSON.stringify([{ start: "2026-07-24T13:00:00-04:00", end: "2026-07-24T16:00:00-04:00" }]);
  const maintenance = (await db.query(`select public.submit_maintenance_request(
    '${activation.tenancyId}','plumbing','Kitchen sink is leaking','Water is dripping from the pipe beneath the kitchen sink.','high',
    'Call before entering.','${preferredWindow}'::jsonb,array['${maintenanceEvidenceId}'::uuid],'maintenance-request-0001'
  ) as result`)).rows[0].result;
  assert(maintenance.status === "new" && maintenance.publicReference.startsWith("MR-"), "Resident maintenance intake did not return its canonical reference.");
  const maintenanceReplay = (await db.query(`select public.submit_maintenance_request(
    '${activation.tenancyId}','plumbing','Kitchen sink is leaking','Water is dripping from the pipe beneath the kitchen sink.','high',
    'Call before entering.','${preferredWindow}'::jsonb,array['${maintenanceEvidenceId}'::uuid],'maintenance-request-0001'
  ) as result`)).rows[0].result;
  assert(maintenanceReplay.maintenanceRequestId === maintenance.maintenanceRequestId, "Maintenance request replay did not return the canonical request.");
  const residentMaintenance = (await db.query("select public.get_resident_maintenance_workspace() as result")).rows[0].result;
  const residentMaintenanceRow = (await db.query(`select priority,priority_requested from public.maintenance_requests where id='${maintenance.maintenanceRequestId}'`)).rows[0];
  assert(residentMaintenance.items.length === 1 && residentMaintenance.items[0].residentVisibleStatus === "submitted" && residentMaintenance.items[0].evidenceCount === 1, "Resident maintenance projection is incomplete.");
  assert(residentMaintenanceRow.priority === "medium" && residentMaintenanceRow.priority_requested === "high", "Requested urgency incorrectly became official priority.");
  await expectDatabaseError(() => db.query(`insert into public.maintenance_requests(organization_id,property_id,unit_id,tenancy_id,public_reference,category,title,description) values ('${organization.organizationId}','${property.propertyId}','${unit.unitId}','${activation.tenancyId}','FORGED','other','Forged row','This write must be denied.')`), "permission denied");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${outsider}'`);
  await expectDatabaseError(() => db.query(`select public.submit_maintenance_request(
    '${activation.tenancyId}','plumbing','Unauthorized request','This request crosses the tenancy boundary.',null,null,'[]'::jsonb,array[]::uuid[],'outsider-maintenance-0001'
  )`), "TENANCY_SCOPE_DENIED");
  const outsiderMaintenance = (await db.query("select public.get_resident_maintenance_workspace() as result")).rows[0].result;
  assert(outsiderMaintenance.items.length === 0 && outsiderMaintenance.tenancies.length === 0, "Maintenance data leaked to an unrelated user.");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const operatorMaintenance = (await db.query(`select public.get_operator_maintenance_workspace('${organization.organizationId}') as result`)).rows[0].result;
  assert(operatorMaintenance.summary.open === 1 && operatorMaintenance.summary.untriaged === 1 && operatorMaintenance.items[0].officialPriority === "medium", "Operator maintenance intake queue is incomplete.");

  const ownerEntityA = "cb000000-0000-4000-8000-000000000011";
  const ownerEntityB = "cc000000-0000-4000-8000-000000000012";
  await db.exec(`reset role;
    update public.organizations set settings=settings || '{"work_order_owner_approval_threshold_minor":"100000"}'::jsonb where id='${organization.organizationId}';
    insert into public.owner_entities(id,organization_id,display_name,entity_type) values
      ('${ownerEntityA}','${organization.organizationId}','Finance Atlas Owner A','company'),
      ('${ownerEntityB}','${organization.organizationId}','Finance Atlas Owner B','company');
    insert into public.ownership_interests(id,organization_id,property_id,owner_entity_id,ownership_fraction,effective_from,effective_to) values
      ('cd000000-0000-4000-8000-000000000013','${organization.organizationId}','${property.propertyId}','${ownerEntityA}',0.5,'2026-01-01','2030-12-31'),
      ('ce000000-0000-4000-8000-000000000014','${organization.organizationId}','${property.propertyId}','${ownerEntityB}',0.5,'2026-01-01','2030-12-31');
    insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status) values
      ('${ownerA}','${organization.organizationId}','owner_entity','${ownerEntityA}','active'),
      ('${ownerB}','${organization.organizationId}','owner_entity','${ownerEntityB}','active');
    set role authenticated; set request.jwt.claim.sub='${admin}';
  `);
  const operatorConversations = (await db.query(`select public.get_conversation_workspace('${organization.organizationId}') as result`)).rows[0].result;
  assert(operatorConversations.items.length === 3, "The operator messaging workspace did not provision the resident and exact owner conversations.");
  const residentConversation = operatorConversations.items.find((item) => item.conversationType === "operator_resident");
  const ownerAConversation = operatorConversations.items.find((item) => item.ownerEntityId === ownerEntityA);
  const ownerBConversation = operatorConversations.items.find((item) => item.ownerEntityId === ownerEntityB);
  assert(residentConversation && ownerAConversation && ownerBConversation, "A required relationship conversation was not provisioned.");
  await expectDatabaseError(() => db.query("select count(*) from public.conversations"), "permission denied");
  await expectDatabaseError(() => db.query("select count(*) from public.conversation_participants"), "permission denied");
  await expectDatabaseError(() => db.query("select count(*) from public.messages"), "permission denied");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${resident}'`);
  const residentConversations = (await db.query("select public.get_relationship_conversation_workspace() as result")).rows[0].result;
  assert(
    residentConversations.items.length === 1
      && residentConversations.items[0].conversationId === residentConversation.conversationId
      && residentConversations.items[0].audienceLabel === "Property management",
    "The resident messaging workspace crossed its exact tenancy boundary.",
  );
  const residentMessage = (await db.query(`select public.send_conversation_message(
    '${residentConversation.conversationId}','The kitchen repair is complete. Thank you.','resident-message-0001'
  ) as result`)).rows[0].result;
  const residentMessageReplay = (await db.query(`select public.send_conversation_message(
    '${residentConversation.conversationId}','The kitchen repair is complete. Thank you.','resident-message-0001'
  ) as result`)).rows[0].result;
  assert(residentMessageReplay.messageId === residentMessage.messageId, "Message replay created a duplicate message.");
  await expectDatabaseError(() => db.query(`select public.send_conversation_message(
    '${residentConversation.conversationId}','A conflicting body.','resident-message-0001'
  )`), "IDEMPOTENCY_CONFLICT");
  await expectDatabaseError(
    () => db.query(`select public.get_conversation_detail('${ownerAConversation.conversationId}')`),
    "CONVERSATION_NOT_FOUND",
  );

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${ownerA}'`);
  const ownerAConversations = (await db.query("select public.get_relationship_conversation_workspace() as result")).rows[0].result;
  assert(
    ownerAConversations.items.length === 1
      && ownerAConversations.items[0].conversationId === ownerAConversation.conversationId
      && !JSON.stringify(ownerAConversations).includes(ownerEntityB),
    "Co-owner A crossed the exact owner-entity messaging boundary.",
  );
  const ownerMessage = (await db.query(`select public.send_conversation_message(
    '${ownerAConversation.conversationId}','Please include the final invoice in my statement.','owner-message-0001'
  ) as result`)).rows[0].result;
  assert(ownerMessage.senderType === "owner", "An owner message was not attributed to its relationship type.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${ownerB}'`);
  const ownerBConversations = (await db.query("select public.get_relationship_conversation_workspace() as result")).rows[0].result;
  assert(
    ownerBConversations.items.length === 1
      && ownerBConversations.items[0].conversationId === ownerBConversation.conversationId
      && !JSON.stringify(ownerBConversations).includes(ownerEntityA),
    "Co-owner B crossed the exact owner-entity messaging boundary.",
  );
  await expectDatabaseError(
    () => db.query(`select public.send_conversation_message(
      '${ownerAConversation.conversationId}','Cross-owner message.','owner-cross-message-0001'
    )`),
    "CONVERSATION_NOT_FOUND",
  );

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${outsider}'`);
  const outsiderConversations = (await db.query("select public.get_relationship_conversation_workspace() as result")).rows[0].result;
  assert(outsiderConversations.items.length === 0, "Conversation metadata leaked to an unrelated user.");
  await expectDatabaseError(
    () => db.query(`select public.get_conversation_detail('${residentConversation.conversationId}')`),
    "CONVERSATION_NOT_FOUND",
  );
  await expectDatabaseError(
    () => db.query(`select public.send_conversation_message(
      '${residentConversation.conversationId}','Unauthorized message.','outsider-message-0001'
    )`),
    "CONVERSATION_NOT_FOUND",
  );

  const scopedMessenger = "cf000000-0000-4000-8000-000000000015";
  const scopedMessengerMembership = "cf000000-0000-4000-8000-000000000016";
  await db.exec(`reset role;
    insert into auth.users(id) values ('${scopedMessenger}');
    insert into public.organization_memberships(id,organization_id,user_id,role_code,status,starts_at)
    values (
      '${scopedMessengerMembership}','${organization.organizationId}','${scopedMessenger}',
      'leasing_agent','active',now()-interval '1 day'
    );
    insert into public.membership_property_scopes(organization_id,membership_id,property_id)
    values ('${organization.organizationId}','${scopedMessengerMembership}','${property.propertyId}');
    set role authenticated; set request.jwt.claim.sub='${scopedMessenger}';
  `);
  const scopedConversations = (await db.query(`select public.get_conversation_workspace('${organization.organizationId}') as result`)).rows[0].result;
  assert(
    scopedConversations.items.length === 1
      && scopedConversations.items[0].conversationId === residentConversation.conversationId,
    "A property-scoped operator did not receive only the in-scope resident conversation.",
  );
  await db.exec(`reset role;
    update public.organization_memberships
    set ends_at=now()-interval '1 hour'
    where id='${scopedMessengerMembership}';
    set role authenticated; set request.jwt.claim.sub='${scopedMessenger}';
  `);
  // An expired membership is now refused at the context gate rather than handed a convincingly empty
  // workspace — earlier, and for the right reason. The relationship projection is empty for them too,
  // because an operator whose membership lapsed is not a conversation participant.
  await expectDatabaseError(
    () => db.query(`select public.get_conversation_workspace('${organization.organizationId}')`),
    "ORGANIZATION_SCOPE_DENIED",
  );
  const expiredScopedConversations = (await db.query("select public.get_relationship_conversation_workspace() as result")).rows[0].result;
  assert(expiredScopedConversations.items.length === 0, "An expired property membership retained messaging access.");
  await expectDatabaseError(
    () => db.query(`select public.send_conversation_message(
      '${residentConversation.conversationId}','Expired operator message.','expired-message-0001'
    )`),
    "CONVERSATION_NOT_FOUND",
  );

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const operatorReply = (await db.query(`select public.send_conversation_message(
    '${residentConversation.conversationId}','Glad to hear it. We have closed the repair.','operator-message-0001'
  ) as result`)).rows[0].result;
  assert(operatorReply.senderType === "member", "An authorized operator message was not attributed as a member message.");
  const operatorConversationDetail = (await db.query(
    `select public.get_conversation_detail('${residentConversation.conversationId}') as result`,
  )).rows[0].result;
  assert(
    operatorConversationDetail.messages.length === 2
      && operatorConversationDetail.messages[0].bodyText === "The kitchen repair is complete. Thank you."
      && operatorConversationDetail.messages[1].bodyText === "Glad to hear it. We have closed the repair.",
    "The sanitized conversation detail did not preserve the canonical message timeline.",
  );

  await db.exec(`reset role;
    update public.conversations set status='closed' where id='${residentConversation.conversationId}';
  `);
  await expectDatabaseError(
    () => db.query(`update public.messages set body_text='Mutated' where id='${residentMessage.messageId}'`),
    "MESSAGE_APPEND_ONLY",
  );
  await expectDatabaseError(
    () => db.query(`delete from public.messages where id='${residentMessage.messageId}'`),
    "MESSAGE_APPEND_ONLY",
  );
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${resident}'`);
  const closedReplay = (await db.query(`select public.send_conversation_message(
    '${residentConversation.conversationId}','The kitchen repair is complete. Thank you.','resident-message-0001'
  ) as result`)).rows[0].result;
  assert(closedReplay.messageId === residentMessage.messageId, "A closed conversation did not replay its prior canonical response.");
  await expectDatabaseError(
    () => db.query(`select public.send_conversation_message(
      '${residentConversation.conversationId}','A new message after closing.','resident-message-0002'
    )`),
    "CONVERSATION_NOT_OPEN",
  );

  await db.exec("reset role");
  const messageTraces = (await db.query(`select
    (select count(*)::integer from public.messages) as messages,
    (select count(*)::integer from audit.audit_events where action_code='message.sent') as audits,
    (select count(*)::integer from private.outbox_events where event_type='message.sent') as events,
    (select count(*)::integer from private.notification_jobs where template_code='conversation_message_received') as notifications,
    (select coalesce(string_agg(after_data::text,' '),'') from audit.audit_events where action_code='message.sent') as audit_payloads,
    (select coalesce(string_agg(payload::text,' '),'') from private.outbox_events where event_type='message.sent') as event_payloads,
    (select coalesce(string_agg(payload::text,' '),'') from private.notification_jobs where template_code='conversation_message_received') as notification_payloads
  `)).rows[0];
  assert(messageTraces.messages === 3 && messageTraces.audits === 3 && messageTraces.events === 3 && messageTraces.notifications === 3, "Message persistence, audit, outbox, or notification traces are incomplete.");
  assert(
    !messageTraces.audit_payloads.includes("kitchen repair")
      && !messageTraces.event_payloads.includes("kitchen repair")
      && !messageTraces.notification_payloads.includes("kitchen repair"),
    "A message body leaked into audit, event, or notification metadata.",
  );

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const selectedAnnouncement = (await db.query(`select public.create_announcement(
    '${organization.organizationId}','${property.propertyId}',
    'Water service notice',
    'Water service will be paused Tuesday from 10 AM until noon.',
    'en-US','selected_tenancies','announcement-create-selected-0001'
  ) as result`)).rows[0].result;
  const selectedAnnouncementReplay = (await db.query(`select public.create_announcement(
    '${organization.organizationId}','${property.propertyId}',
    'Water service notice',
    'Water service will be paused Tuesday from 10 AM until noon.',
    'en-US','selected_tenancies','announcement-create-selected-0001'
  ) as result`)).rows[0].result;
  assert(selectedAnnouncementReplay.announcementId === selectedAnnouncement.announcementId, "Announcement creation replay produced a duplicate draft.");
  await expectDatabaseError(() => db.query(`select public.create_announcement(
    '${organization.organizationId}','${property.propertyId}',
    'Conflicting title',
    'Water service will be paused Tuesday from 10 AM until noon.',
    'en-US','selected_tenancies','announcement-create-selected-0001'
  )`), "IDEMPOTENCY_CONFLICT");
  await expectDatabaseError(() => db.query(`select public.publish_announcement(
    '${selectedAnnouncement.announcementId}',
    array['cf000000-0000-4000-8000-000000000099'::uuid],
    1,'announcement-publish-invalid-0001'
  )`), "TENANCY_AUDIENCE_SCOPE_DENIED");
  const selectedPublished = (await db.query(`select public.publish_announcement(
    '${selectedAnnouncement.announcementId}',
    array['${activation.tenancyId}'::uuid],
    1,'announcement-publish-selected-0001'
  ) as result`)).rows[0].result;
  const selectedPublishedReplay = (await db.query(`select public.publish_announcement(
    '${selectedAnnouncement.announcementId}',
    array['${activation.tenancyId}'::uuid],
    1,'announcement-publish-selected-0001'
  ) as result`)).rows[0].result;
  assert(selectedPublished.deliveryCount === 1 && selectedPublishedReplay.version === selectedPublished.version, "Selected-tenancy publication was not delivery-row backed and idempotent.");
  await expectDatabaseError(() => db.query(`select public.publish_announcement(
    '${selectedAnnouncement.announcementId}',array[]::uuid[],
    1,'announcement-publish-selected-0001'
  )`), "IDEMPOTENCY_CONFLICT");
  await expectDatabaseError(() => db.query("select count(*) from public.announcements"), "permission denied");
  await expectDatabaseError(() => db.query("select count(*) from public.announcement_deliveries"), "permission denied");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${resident}'`);
  const residentAnnouncements = (await db.query("select public.get_recipient_announcement_workspace() as result")).rows[0].result;
  assert(
    residentAnnouncements.items.length === 1
      && residentAnnouncements.items[0].announcementId === selectedAnnouncement.announcementId
      && residentAnnouncements.items[0].title === "Water service notice",
    "The selected resident did not receive the sanitized announcement delivery.",
  );

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${ownerA}'`);
  const ownerBeforeAnnouncement = (await db.query("select public.get_recipient_announcement_workspace() as result")).rows[0].result;
  assert(ownerBeforeAnnouncement.items.length === 0, "A same-property owner read a resident announcement without an explicit delivery.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const ownerAnnouncement = (await db.query(`select public.create_announcement(
    '${organization.organizationId}','${property.propertyId}',
    'Quarterly owner update',
    'The finalized property statement is now available for review.',
    'en-US','owners','announcement-create-owners-0001'
  ) as result`)).rows[0].result;
  const ownersPublished = (await db.query(`select public.publish_announcement(
    '${ownerAnnouncement.announcementId}',array[]::uuid[],
    1,'announcement-publish-owners-0001'
  ) as result`)).rows[0].result;
  assert(ownersPublished.deliveryCount === 2, "The owner announcement did not expand to both exact active owner relationships.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${ownerA}'`);
  const ownerAAnnouncements = (await db.query("select public.get_recipient_announcement_workspace() as result")).rows[0].result;
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${ownerB}'`);
  const ownerBAnnouncements = (await db.query("select public.get_recipient_announcement_workspace() as result")).rows[0].result;
  assert(
    ownerAAnnouncements.items.length === 1
      && ownerBAnnouncements.items.length === 1
      && ownerAAnnouncements.items[0].announcementId === ownerAnnouncement.announcementId
      && ownerBAnnouncements.items[0].announcementId === ownerAnnouncement.announcementId,
    "An exact owner relationship did not receive its persisted delivery.",
  );

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${resident}'`);
  const residentAfterOwnerAnnouncement = (await db.query("select public.get_recipient_announcement_workspace() as result")).rows[0].result;
  assert(
    residentAfterOwnerAnnouncement.items.length === 1
      && !JSON.stringify(residentAfterOwnerAnnouncement).includes("Quarterly owner update"),
    "A same-property resident read an owner announcement without an explicit delivery.",
  );
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${outsider}'`);
  const outsiderAnnouncements = (await db.query("select public.get_recipient_announcement_workspace() as result")).rows[0].result;
  assert(outsiderAnnouncements.items.length === 0, "Announcement content leaked to an unrelated user.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${scopedMessenger}'`);
  await expectDatabaseError(() => db.query(`select public.create_announcement(
    '${organization.organizationId}','${property.propertyId}',
    'Expired staff notice','This must not be persisted.',
    'en-US','property_residents','announcement-expired-staff-0001'
  )`), "PROPERTY_SCOPE_DENIED");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const canceledAnnouncement = (await db.query(`select public.create_announcement(
    '${organization.organizationId}','${property.propertyId}',
    'Draft notice','This draft should be canceled before delivery.',
    'en-US','property_residents','announcement-create-cancel-0001'
  ) as result`)).rows[0].result;
  await expectDatabaseError(() => db.query(`select public.cancel_announcement(
    '${canceledAnnouncement.announcementId}',2,'announcement-cancel-stale-0001'
  )`), "ANNOUNCEMENT_VERSION_CONFLICT");
  const canceledResult = (await db.query(`select public.cancel_announcement(
    '${canceledAnnouncement.announcementId}',1,'announcement-cancel-0001'
  ) as result`)).rows[0].result;
  const canceledReplay = (await db.query(`select public.cancel_announcement(
    '${canceledAnnouncement.announcementId}',1,'announcement-cancel-0001'
  ) as result`)).rows[0].result;
  assert(canceledResult.status === "canceled" && canceledReplay.version === canceledResult.version, "Draft cancellation was not state-checked and idempotent.");
  const operatorAnnouncements = (await db.query(`select public.get_operator_announcement_workspace('${organization.organizationId}') as result`)).rows[0].result;
  assert(
    operatorAnnouncements.items.length === 3
      && operatorAnnouncements.properties.length === 1
      && operatorAnnouncements.tenancies.length === 1,
    `The property-scoped operator announcement workspace is incomplete: ${JSON.stringify({
      items: operatorAnnouncements.items.length,
      properties: operatorAnnouncements.properties.length,
      tenancies: operatorAnnouncements.tenancies.length,
    })}`,
  );

  await db.exec("reset role");
  const announcementTraces = (await db.query(`select
    (select count(*)::integer from public.announcements) as announcements,
    (select count(*)::integer from public.announcement_deliveries) as deliveries,
    (select count(*)::integer from audit.audit_events where action_code='announcement.created') as created_audits,
    (select count(*)::integer from audit.audit_events where action_code='announcement.published') as published_audits,
    (select count(*)::integer from audit.audit_events where action_code='announcement.canceled') as canceled_audits,
    (select count(*)::integer from private.outbox_events where event_type='announcement.published') as events,
    (select count(*)::integer from private.notification_jobs where template_code='announcement_published') as notifications,
    (select coalesce(string_agg(after_data::text,' '),'') from audit.audit_events where action_code like 'announcement.%') as audit_payloads,
    (select coalesce(string_agg(payload::text,' '),'') from private.outbox_events where event_type='announcement.published') as event_payloads,
    (select coalesce(string_agg(payload::text,' '),'') from private.notification_jobs where template_code='announcement_published') as notification_payloads
  `)).rows[0];
  assert(
    announcementTraces.announcements === 3
      && announcementTraces.deliveries === 3
      && announcementTraces.created_audits === 3
      && announcementTraces.published_audits === 2
      && announcementTraces.canceled_audits === 1
      && announcementTraces.events === 2
      && announcementTraces.notifications === 3,
    "Announcement persistence, delivery, audit, outbox, or notification traces are incomplete.",
  );
  assert(
    !announcementTraces.audit_payloads.includes("Water service will")
      && !announcementTraces.event_payloads.includes("Water service will")
      && !announcementTraces.notification_payloads.includes("Water service will")
      && !announcementTraces.audit_payloads.includes("finalized property statement"),
    "Announcement content leaked into audit, event, or notification metadata.",
  );

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${resident}'; set request.jwt.claim.aal='aal1'`);
  const residentPrivacyRequest = (await db.query(`select public.submit_privacy_request(
    '${organization.organizationId}','deletion',null,'privacy-resident-delete-0001'
  ) as result`)).rows[0].result;
  const residentPrivacyReplay = (await db.query(`select public.submit_privacy_request(
    '${organization.organizationId}','deletion',null,'privacy-resident-delete-0001'
  ) as result`)).rows[0].result;
  assert(
    residentPrivacyRequest.status === "identity_verification"
      && residentPrivacyRequest.identityVerificationStatus === "pending"
      && residentPrivacyRequest.controllerRole === "operator"
      && residentPrivacyRequest.jurisdictionCode === "US"
      && residentPrivacyReplay.privacyRequestId === residentPrivacyRequest.privacyRequestId,
    "The resident privacy request was not routed, identity-gated, and replay-safe.",
  );
  await expectDatabaseError(() => db.query(`select public.submit_privacy_request(
    '${organization.organizationId}','access',null,'privacy-resident-delete-0001'
  )`), "IDEMPOTENCY_CONFLICT");
  await expectDatabaseError(() => db.query("select count(*) from public.privacy_requests"), "permission denied");
  await expectDatabaseError(() => db.query("select count(*) from private.privacy_request_jobs"), "permission denied");
  await expectDatabaseError(() => db.query(`select public.verify_privacy_request(
    '${residentPrivacyRequest.privacyRequestId}',1,'privacy-resident-verify-0001'
  )`), "MFA_STEP_UP_REQUIRED");

  await db.exec("set request.jwt.claim.aal='aal2'");
  const residentPrivacyVerified = (await db.query(`select public.verify_privacy_request(
    '${residentPrivacyRequest.privacyRequestId}',1,'privacy-resident-verify-0001'
  ) as result`)).rows[0].result;
  const residentPrivacyVerifiedReplay = (await db.query(`select public.verify_privacy_request(
    '${residentPrivacyRequest.privacyRequestId}',1,'privacy-resident-verify-0001'
  ) as result`)).rows[0].result;
  assert(
    residentPrivacyVerified.status === "operator_action_required"
      && residentPrivacyVerified.identityVerificationStatus === "verified"
      && residentPrivacyVerified.version === 2
      && residentPrivacyVerifiedReplay.version === 2,
    "Privacy identity verification did not unblock the operator-routed workflow idempotently.",
  );
  await expectDatabaseError(() => db.query(`select public.verify_privacy_request(
    '${residentPrivacyRequest.privacyRequestId}',2,'privacy-resident-verify-again-0001'
  )`), "PRIVACY_REQUEST_NOT_VERIFIABLE");
  const residentPrivacyWorkspace = (await db.query("select public.get_relationship_privacy_request_workspace() as result")).rows[0].result;
  assert(
    residentPrivacyWorkspace.items.length === 1
      && residentPrivacyWorkspace.organizations.length === 1
      && residentPrivacyWorkspace.items[0].jobCount === 4
      && residentPrivacyWorkspace.items[0].queuedJobCount === 4
      && !residentPrivacyWorkspace.items[0].canVerify,
    "The requester privacy workspace did not expose the sanitized verified request and job status.",
  );

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${ownerA}'; set request.jwt.claim.aal='aal2'`);
  const ownerPrivacyWorkspace = (await db.query("select public.get_relationship_privacy_request_workspace() as result")).rows[0].result;
  assert(
    ownerPrivacyWorkspace.organizations.length === 1
      && ownerPrivacyWorkspace.items.length === 0,
    "A same-organization owner read another relationship user's privacy request.",
  );

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${outsider}'; set request.jwt.claim.aal='aal1'`);
  await expectDatabaseError(() => db.query(`select public.submit_privacy_request(
    '${organization.organizationId}','access','US','privacy-outsider-org-0001'
  )`), "ORGANIZATION_SCOPE_DENIED");
  const platformPrivacyRequest = (await db.query(`select public.submit_privacy_request(
    null,'export','CA-ON','privacy-platform-export-0001'
  ) as result`)).rows[0].result;
  assert(
    platformPrivacyRequest.controllerRole === "platform"
      && platformPrivacyRequest.status === "identity_verification"
      && platformPrivacyRequest.jurisdictionCode === "CA-ON",
    "The platform privacy request was not jurisdiction-routed or identity-gated.",
  );
  await db.exec("set request.jwt.claim.aal='aal2'");
  const platformPrivacyVerified = (await db.query(`select public.verify_privacy_request(
    '${platformPrivacyRequest.privacyRequestId}',1,'privacy-platform-verify-0001'
  ) as result`)).rows[0].result;
  assert(
    platformPrivacyVerified.status === "processing" && platformPrivacyVerified.version === 2,
    "The verified platform privacy request did not enter processing.",
  );
  await expectDatabaseError(() => db.query(`select public.cancel_privacy_request(
    '${platformPrivacyRequest.privacyRequestId}',1,null,'privacy-platform-cancel-stale-0001'
  )`), "VERSION_CONFLICT");
  const platformPrivacyCanceled = (await db.query(`select public.cancel_privacy_request(
    '${platformPrivacyRequest.privacyRequestId}',2,null,'privacy-platform-cancel-0001'
  ) as result`)).rows[0].result;
  const platformPrivacyCanceledReplay = (await db.query(`select public.cancel_privacy_request(
    '${platformPrivacyRequest.privacyRequestId}',2,null,'privacy-platform-cancel-0001'
  ) as result`)).rows[0].result;
  assert(
    platformPrivacyCanceled.status === "canceled"
      && platformPrivacyCanceled.version === 3
      && platformPrivacyCanceledReplay.version === 3,
    "Platform privacy cancellation was not versioned and idempotent.",
  );
  const outsiderPrivacyWorkspace = (await db.query("select public.get_relationship_privacy_request_workspace() as result")).rows[0].result;
  assert(
    outsiderPrivacyWorkspace.organizations.length === 0
      && outsiderPrivacyWorkspace.items.length === 1
      && outsiderPrivacyWorkspace.items[0].status === "canceled",
    "The platform requester did not receive only their own sanitized request.",
  );

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'; set request.jwt.claim.aal='aal2'`);
  const adminPrivacyWorkspace = (await db.query(`select public.get_privacy_request_workspace('${organization.organizationId}') as result`)).rows[0].result;
  assert(
    adminPrivacyWorkspace.items.length === 1
      && adminPrivacyWorkspace.items[0].privacyRequestId === residentPrivacyRequest.privacyRequestId,
    "The organization administrator could not see the routed organization privacy request.",
  );
  const residentPrivacyCanceled = (await db.query(`select public.cancel_privacy_request(
    '${residentPrivacyRequest.privacyRequestId}',2,'Requester confirmed cancellation.','privacy-admin-cancel-0001'
  ) as result`)).rows[0].result;
  assert(residentPrivacyCanceled.status === "canceled" && residentPrivacyCanceled.version === 3, "The routed privacy request was not safely cancelable by its organization administrator.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${scopedMessenger}'; set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query(`select public.submit_privacy_request(
    '${organization.organizationId}','correction','US','privacy-expired-member-0001'
  )`), "ORGANIZATION_SCOPE_DENIED");

  await db.exec("reset role");
  const privacyTraces = (await db.query(`select
    (select count(*)::integer from public.privacy_requests) as requests,
    (select count(*)::integer from private.privacy_request_jobs) as jobs,
    (select count(*)::integer from private.privacy_request_jobs where status='canceled') as canceled_jobs,
    (select count(*)::integer from private.privacy_request_jobs where blocked_until_verified) as blocked_jobs,
    (select count(*)::integer from audit.audit_events where action_code='privacy_request.submitted') as submitted_audits,
    (select count(*)::integer from audit.audit_events where action_code='privacy_request.identity_verified') as verified_audits,
    (select count(*)::integer from audit.audit_events where action_code='privacy_request.canceled') as canceled_audits,
    (select count(*)::integer from private.outbox_events where event_type='privacy_request.submitted') as submitted_events,
    (select count(*)::integer from private.outbox_events where event_type='privacy_request.verified') as verified_events,
    (select count(*)::integer from private.outbox_events where event_type='privacy_request.canceled') as canceled_events
  `)).rows[0];
  assert(
    privacyTraces.requests === 2
      && privacyTraces.jobs === 6
      && privacyTraces.canceled_jobs === 6
      && privacyTraces.blocked_jobs === 0
      && privacyTraces.submitted_audits === 2
      && privacyTraces.verified_audits === 2
      && privacyTraces.canceled_audits === 2
      && privacyTraces.submitted_events === 2
      && privacyTraces.verified_events === 2
      && privacyTraces.canceled_events === 2,
    "Privacy request persistence, jobs, audit, or event traces are incomplete.",
  );

  const invitedLeasingAgent = "ca000000-0000-4000-8000-000000000001";
  const invitedAdmin = "ca000000-0000-4000-8000-000000000002";
  const invitedAuditorA = "ca000000-0000-4000-8000-000000000003";
  const invitedAuditorB = "ca000000-0000-4000-8000-000000000004";
  const invitedAuditorC = "ca000000-0000-4000-8000-000000000005";
  const invitedOverLimit = "ca000000-0000-4000-8000-000000000006";
  await db.exec(`reset role;
    update auth.users set email='admin@finance-atlas.example' where id='${admin}';
    insert into auth.users(id,email) values
      ('${invitedLeasingAgent}','leasing@finance-atlas.example'),
      ('${invitedAdmin}','ops-admin@finance-atlas.example'),
      ('${invitedAuditorA}','audit-a@finance-atlas.example'),
      ('${invitedAuditorB}','audit-b@finance-atlas.example'),
      ('${invitedAuditorC}','audit-c@finance-atlas.example'),
      ('${invitedOverLimit}','audit-over-limit@finance-atlas.example');
    set role authenticated; set request.jwt.claim.sub='${admin}'; set request.jwt.claim.aal='aal1';
  `);
  await expectDatabaseError(() => db.query(`select public.invite_staff_member(
    '${organization.organizationId}','${invitedAdmin}','ops-admin@finance-atlas.example','org_admin',
    '{}'::uuid[],'2026-07-24T12:00:00Z',null,true,'en-US','${"b".repeat(64)}','bbbbbbbbbb',
    'Operational administrator access.','staff-invite-admin-aal1-0001'
  )`), "MFA_STEP_UP_REQUIRED");
  const workspaceBeforeStaff = (await db.query(`select public.get_staff_management_workspace(
    '${organization.organizationId}'
  ) as result`)).rows[0].result;
  assert(
    workspaceBeforeStaff.organization.organizationId === organization.organizationId
      && workspaceBeforeStaff.staffSeatCount === 1
      && workspaceBeforeStaff.staffSeatLimit === 5
      && workspaceBeforeStaff.members.length === 2,
    "The staff workspace did not exclude an expired membership from seat usage or return its sanitized roster.",
  );

  await db.exec("set request.jwt.claim.aal='aal2'");
  const leasingInvite = (await db.query(`select public.invite_staff_member(
    '${organization.organizationId}','${invitedLeasingAgent}','leasing@finance-atlas.example','leasing_agent',
    array['${property.propertyId}'::uuid],'2026-07-24T12:00:00Z',null,false,'en-US','${"a".repeat(64)}','aaaaaaaaaa',
    null,'staff-invite-leasing-0001'
  ) as result`)).rows[0].result;
  const leasingInviteReplay = (await db.query(`select public.invite_staff_member(
    '${organization.organizationId}','${invitedLeasingAgent}','leasing@finance-atlas.example','leasing_agent',
    array['${property.propertyId}'::uuid],'2026-07-24T12:00:00Z',null,false,'en-US','${"a".repeat(64)}','aaaaaaaaaa',
    null,'staff-invite-leasing-0001'
  ) as result`)).rows[0].result;
  assert(
    leasingInvite.membershipId === leasingInviteReplay.membershipId
      && leasingInvite.status === "invited"
      && leasingInviteReplay.idempotentReplay
      && leasingInvite.propertyIds.length === 1,
    "Staff invitation was not property-scoped and idempotent.",
  );
  await expectDatabaseError(() => db.query(`select public.invite_staff_member(
    '${organization.organizationId}','${invitedLeasingAgent}','leasing@finance-atlas.example','leasing_agent',
    '{}'::uuid[],'2026-07-24T12:00:00Z',null,false,'en-US','${"a".repeat(64)}','aaaaaaaaaa',
    null,'staff-invite-leasing-conflict-0001'
  )`), "PROPERTY_SCOPE_REQUIRED");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${invitedLeasingAgent}'; set request.jwt.claim.aal='aal1'`);
  const acceptedStaff = (await db.query(`select public.accept_staff_invitation(
    '${"a".repeat(64)}'
  ) as result`)).rows[0].result;
  const acceptedStaffReplay = (await db.query(`select public.accept_staff_invitation(
    '${"a".repeat(64)}'
  ) as result`)).rows[0].result;
  const staffRecipientWorkspace = (await db.query("select public.get_staff_management_workspace() as result")).rows[0].result;
  assert(
    acceptedStaff.status === "active"
      && acceptedStaff.version === 2
      && acceptedStaffReplay.version === 2
      && staffRecipientWorkspace.organization === null,
    "Staff acceptance was not recipient-bound and idempotent, or exposed the admin workspace.",
  );
  await expectDatabaseError(() => db.query("select count(*) from public.invitations"), "permission denied");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${outsider}'; set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query(`select public.accept_staff_invitation('${"a".repeat(64)}')`), "INVITATION_RECIPIENT_MISMATCH");
  await expectDatabaseError(() => db.query(`select public.invite_staff_member(
    '${organization.organizationId}','${invitedAdmin}','ops-admin@finance-atlas.example','org_admin',
    '{}'::uuid[],'2026-07-24T12:00:00Z',null,true,'en-US','${"b".repeat(64)}','bbbbbbbbbb',
    'Forged access.','staff-invite-outsider-0001'
  )`), "ORGANIZATION_SCOPE_DENIED");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'; set request.jwt.claim.aal='aal1'`);
  await expectDatabaseError(() => db.query(`select public.update_staff_membership(
    '${leasingInvite.membershipId}','property_manager','suspended',now(),null,false,2,
    'Temporary access review.','staff-update-leasing-aal1-0001'
  )`), "MFA_STEP_UP_REQUIRED");
  await db.exec("set request.jwt.claim.aal='aal2'");
  const changedStaff = (await db.query(`select public.update_staff_membership(
    '${leasingInvite.membershipId}','property_manager','active',now(),null,false,2,
    'Expanded operating responsibility.','staff-update-leasing-0001'
  ) as result`)).rows[0].result;
  await expectDatabaseError(() => db.query(`select public.update_staff_membership(
    '${leasingInvite.membershipId}','property_manager','active',now(),null,false,2,
    'Stale update.','staff-update-leasing-stale-0001'
  )`), "MEMBERSHIP_VERSION_CONFLICT");
  const unscopedStaff = (await db.query(`select public.replace_staff_property_scopes(
    '${leasingInvite.membershipId}','{}'::uuid[],3,
    'Portfolio-wide property management.','staff-scope-leasing-0001'
  ) as result`)).rows[0].result;
  const revokedStaff = (await db.query(`select public.revoke_staff_membership(
    '${leasingInvite.membershipId}',4,'Employment access ended.','staff-revoke-leasing-0001'
  ) as result`)).rows[0].result;
  const revokedStaffReplay = (await db.query(`select public.revoke_staff_membership(
    '${leasingInvite.membershipId}',4,'Employment access ended.','staff-revoke-leasing-0001'
  ) as result`)).rows[0].result;
  assert(
    changedStaff.version === 3
      && unscopedStaff.propertyIds.length === 0
      && unscopedStaff.version === 4
      && revokedStaff.status === "revoked"
      && revokedStaff.version === 5
      && revokedStaffReplay.version === 5,
    "Staff role, scope, revocation, versioning, or replay behavior is incomplete.",
  );
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${invitedLeasingAgent}'; set request.jwt.claim.aal='aal2'`);
  const revokedPropertyVisibility = (await db.query("select count(*)::integer as count from public.properties")).rows[0].count;
  assert(revokedPropertyVisibility === 0, "Revoked staff access was not removed immediately.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'; set request.jwt.claim.aal='aal2'`);
  const inviteSeat = async (userId, email, tokenCharacter, idempotencyKey) =>
    (await db.query(`select public.invite_staff_member(
      '${organization.organizationId}','${userId}','${email}','read_only_auditor',
      '{}'::uuid[],'2026-07-24T12:00:00Z',null,false,'en-US','${tokenCharacter.repeat(64)}','${tokenCharacter.repeat(10)}',
      null,'${idempotencyKey}'
    ) as result`)).rows[0].result;
  const invitedSeats = [
    await inviteSeat(invitedAdmin, "ops-admin@finance-atlas.example", "b", "staff-seat-00000001"),
    await inviteSeat(invitedAuditorA, "audit-a@finance-atlas.example", "c", "staff-seat-00000002"),
    await inviteSeat(invitedAuditorB, "audit-b@finance-atlas.example", "d", "staff-seat-00000003"),
    await inviteSeat(invitedAuditorC, "audit-c@finance-atlas.example", "e", "staff-seat-00000004"),
  ];
  await expectDatabaseError(() => inviteSeat(
    invitedOverLimit,
    "audit-over-limit@finance-atlas.example",
    "f",
    "staff-seat-over-limit-0001",
  ), "PLAN_LIMIT_EXCEEDED");
  const staffWorkspace = (await db.query(`select public.get_staff_management_workspace(
    '${organization.organizationId}'
  ) as result`)).rows[0].result;
  assert(
    invitedSeats.length === 4
      && staffWorkspace.staffSeatCount === 5
      && staffWorkspace.members.length === 7
      && staffWorkspace.invitations.length === 5
      && staffWorkspace.roles.length === 7
      && staffWorkspace.properties.length === 1,
    "Staff seat enforcement or the sanitized team workspace is incomplete.",
  );

  await db.exec("reset role; set role service_role");
  const resolvedStaffUser = (await db.query(`select public.resolve_auth_user_by_email(
    'OPS-ADMIN@finance-atlas.example'
  ) as user_id`)).rows[0].user_id;
  const queuedStaffInvitation = (await db.query(`select public.get_staff_invitation_delivery_status(
    '${leasingInvite.invitationId}'
  ) as status`)).rows[0].status;
  // `mark_staff_invitation_email_sent` used to be driven here. It is retired by the contract release
  // (20260918130000) because its only function was to write `sent` on a job no transport had touched.
  // The status now changes the one legitimate way — the job itself moves — and the read reports it.
  await db.exec("reset role");
  await db.query(`update private.notification_jobs set status='sent'
    where idempotency_key='staff-invitation:${leasingInvite.invitationId}'`);
  await db.exec("set role service_role");
  const sentStaffInvitation = (await db.query(`select public.get_staff_invitation_delivery_status(
    '${leasingInvite.invitationId}'
  ) as status`)).rows[0].status;
  assert(
    resolvedStaffUser === invitedAdmin
      && queuedStaffInvitation === "queued"
      && sentStaffInvitation === "sent",
    "The service-only staff identity or invitation-delivery read is incomplete.",
  );
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'; set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query(`select public.resolve_auth_user_by_email(
    'ops-admin@finance-atlas.example'
  )`), "permission denied");
  await expectDatabaseError(() => db.query(`select public.get_staff_invitation_delivery_status(
    '${leasingInvite.invitationId}'
  )`), "permission denied");
  await db.exec("reset role");
  const staffTraces = (await db.query(`select
    (select count(*)::integer from public.invitations where invitation_type='organization_member') as invitations,
    (select count(*)::integer from private.notification_jobs where template_code='staff_invitation') as notification_jobs,
    (select count(*)::integer from audit.audit_events where action_code='membership.invited') as invited_audits,
    (select count(*)::integer from audit.audit_events where action_code='membership.activated') as activated_audits,
    (select count(*)::integer from audit.audit_events where action_code='membership.changed') as changed_audits,
    (select count(*)::integer from audit.audit_events where action_code='membership.scopes_changed') as scope_audits,
    (select count(*)::integer from audit.audit_events where action_code='membership.revoked') as revoked_audits,
    (select count(*)::integer from private.outbox_events where event_type='membership.invited') as invited_events,
    (select count(*)::integer from private.outbox_events where event_type='membership.activated') as activated_events,
    (select count(*)::integer from private.outbox_events where event_type='membership.revoked') as revoked_events
  `)).rows[0];
  assert(
    staffTraces.invitations === 5
      && staffTraces.notification_jobs === 5
      && staffTraces.invited_audits === 5
      && staffTraces.activated_audits === 1
      && staffTraces.changed_audits === 1
      && staffTraces.scope_audits === 1
      && staffTraces.revoked_audits === 1
      && staffTraces.invited_events === 5
      && staffTraces.activated_events === 1
      && staffTraces.revoked_events === 1,
    "Staff invitation, access change, notification, audit, or event traces are incomplete.",
  );

  const defaultPreferenceChannels = {
    email: { payments: true, maintenance: true, messages: true, documents: true, announcements: true },
    sms: { payments: false, maintenance: false, messages: false, documents: false, announcements: false },
    whatsapp: { payments: false, maintenance: false, messages: false, documents: false, announcements: false },
    push: { payments: false, maintenance: false, messages: false, documents: false, announcements: false },
  };
  const phonePreferenceChannels = structuredClone(defaultPreferenceChannels);
  phonePreferenceChannels.sms.maintenance = true;
  phonePreferenceChannels.whatsapp.messages = true;
  phonePreferenceChannels.push.announcements = true;
  const diagnosticNotificationJob = "cb000000-0000-4000-8000-000000000001";
  await db.exec(`reset role;
    insert into private.notification_jobs(
      id,organization_id,template_code,locale,channel,recipient_user_id,recipient_address,
      payload,status,attempts,idempotency_key,created_at
    ) values (
      '${diagnosticNotificationJob}','${organization.organizationId}','payment_receipt_ready','en-US','email','${admin}',
      'admin-secret@finance-atlas.example','{"paymentId":"secret-payment-id"}'::jsonb,'sent',1,
      'diagnostic-notification-0001',now()
    );
    insert into private.notification_deliveries(
      notification_job_id,provider_code,provider_message_id,status,provider_payload
    ) values (
      '${diagnosticNotificationJob}','mail-provider','provider-secret-123','delivered',
      '{"raw":"provider-secret-payload"}'::jsonb
    );
    set role authenticated; set request.jwt.claim.sub='${admin}'; set request.jwt.claim.aal='aal2';
  `);
  const defaultPreferences = (await db.query("select public.get_notification_preferences_workspace() as result")).rows[0].result;
  assert(
    defaultPreferences.profile.version === 1
      && defaultPreferences.channels.email.payments
      && !defaultPreferences.channels.sms.payments
      && !defaultPreferences.marketing.email
      && !defaultPreferences.marketing.sms,
    "Notification preference defaults or the marketing-off invariant are incorrect.",
  );
  await expectDatabaseError(() => db.query(`insert into public.notification_preferences(
    user_id,category,channel,enabled
  ) values ('${admin}','payments','sms',true)`), "permission denied");
  await expectDatabaseError(() => db.query(`select public.update_notification_preferences(
    'en-US',false,false,'standard','${JSON.stringify(phonePreferenceChannels)}'::jsonb,1,
    'preferences-phone-required-0001'
  )`), "PHONE_REQUIRED");
  await expectDatabaseError(() => db.query(`select public.update_notification_preferences(
    'en-US',false,false,'standard','{"email":{"payments":true}}'::jsonb,1,
    'preferences-invalid-matrix-0001'
  )`), "INVALID_CHANNEL_PREFERENCES");

  const updatedPreferences = (await db.query(`select public.update_notification_preferences(
    'es-MX',true,true,'large','${JSON.stringify(defaultPreferenceChannels)}'::jsonb,1,
    'preferences-update-00000001'
  ) as result`)).rows[0].result;
  const replayedPreferences = (await db.query(`select public.update_notification_preferences(
    'es-MX',true,true,'large','${JSON.stringify(defaultPreferenceChannels)}'::jsonb,1,
    'preferences-update-00000001'
  ) as result`)).rows[0].result;
  assert(
    updatedPreferences.version === 2
      && !updatedPreferences.idempotentReplay
      && replayedPreferences.version === 2
      && replayedPreferences.idempotentReplay,
    "Notification preference update replay did not return the canonical response.",
  );
  await expectDatabaseError(() => db.query(`select public.update_notification_preferences(
    'fr-CA',true,true,'large','${JSON.stringify(defaultPreferenceChannels)}'::jsonb,1,
    'preferences-update-00000001'
  )`), "IDEMPOTENCY_CONFLICT");
  await expectDatabaseError(() => db.query(`select public.update_notification_preferences(
    'fr-CA',true,true,'large','${JSON.stringify(defaultPreferenceChannels)}'::jsonb,1,
    'preferences-stale-version-0001'
  )`), "PREFERENCES_VERSION_CONFLICT");
  const ownPreferenceRows = (await db.query("select count(*)::integer as count from public.notification_preferences")).rows[0].count;
  assert(ownPreferenceRows === 20, "The complete notification preference matrix was not persisted.");

  await db.exec(`reset role;
    update public.profiles set primary_phone_e164='+18045550199' where user_id='${admin}';
    set role authenticated; set request.jwt.claim.sub='${admin}'; set request.jwt.claim.aal='aal2';
  `);
  const phonePreferences = (await db.query(`select public.update_notification_preferences(
    'fr-CA',true,false,'large','${JSON.stringify(phonePreferenceChannels)}'::jsonb,2,
    'preferences-update-00000002'
  ) as result`)).rows[0].result;
  const preferenceWorkspace = (await db.query("select public.get_notification_preferences_workspace() as result")).rows[0].result;
  const diagnosticItem = preferenceWorkspace.recentDeliveries.find((item) => item.notificationJobId === diagnosticNotificationJob);
  const serializedPreferenceWorkspace = JSON.stringify(preferenceWorkspace);
  assert(
    phonePreferences.version === 3
      && preferenceWorkspace.profile.hasPhone
      && preferenceWorkspace.profile.locale === "fr-CA"
      && preferenceWorkspace.channels.sms.maintenance
      && preferenceWorkspace.channels.whatsapp.messages
      && diagnosticItem?.latestDeliveryStatus === "delivered"
      && !serializedPreferenceWorkspace.includes("admin-secret@finance-atlas.example")
      && !serializedPreferenceWorkspace.includes("provider-secret-123")
      && !serializedPreferenceWorkspace.includes("secret-payment-id")
      && !serializedPreferenceWorkspace.includes("provider-secret-payload"),
    "Notification preferences, phone-gated channels, or masked delivery diagnostics are incomplete.",
  );

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${outsider}'; set request.jwt.claim.aal='aal2'`);
  const outsiderPreferenceRows = (await db.query("select count(*)::integer as count from public.notification_preferences")).rows[0].count;
  const outsiderPreferenceWorkspace = (await db.query("select public.get_notification_preferences_workspace() as result")).rows[0].result;
  assert(
    outsiderPreferenceRows === 0
      && outsiderPreferenceWorkspace.profile.version === 1
      && outsiderPreferenceWorkspace.recentDeliveries.length === 0,
    "Another user's preference rows or delivery diagnostics leaked through RLS.",
  );
  await expectDatabaseError(() => db.query(`update public.notification_preferences
    set enabled=true where user_id='${admin}'`), "permission denied");
  await db.exec("reset role");
  const preferenceTraces = (await db.query(`select
    (select count(*)::integer from audit.audit_events
      where actor_user_id='${admin}' and action_code='notification_preferences.updated') as audits,
    (select count(*)::integer from private.outbox_events
      where aggregate_id='${admin}' and event_type='notification_preferences.updated') as events,
    (select count(*)::integer from private.idempotency_records
      where actor_scope='user:${admin}' and route='UpdateNotificationPreferences' and state='completed') as idempotency_records
  `)).rows[0];
  assert(
    preferenceTraces.audits === 2
      && preferenceTraces.events === 2
      && preferenceTraces.idempotency_records === 2,
    "Notification preference audit, outbox, or idempotency traces were duplicated or omitted.",
  );

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const vendor = (await db.query(`select public.create_vendor(
    '${organization.organizationId}','Ready Fix Plumbing','dispatch@readyfix.example','+14045551234','vendor-create-0001'
  ) as result`)).rows[0].result;
  assert(vendor.vendorId && vendor.status === "active", "Vendor creation did not return a canonical active vendor.");
  const vendorReplay = (await db.query(`select public.create_vendor(
    '${organization.organizationId}','Ready Fix Plumbing','dispatch@readyfix.example','+14045551234','vendor-create-0001'
  ) as result`)).rows[0].result;
  assert(vendorReplay.vendorId === vendor.vendorId, "Vendor creation replay did not return the canonical vendor.");

  const scopedCoordinator = "c7000000-0000-4000-8000-000000000007";
  await db.exec(`reset role;
    insert into auth.users(id) values ('${scopedCoordinator}');
    insert into public.organization_memberships(id,organization_id,user_id,role_code,status)
    values ('c8000000-0000-4000-8000-000000000008','${organization.organizationId}','${scopedCoordinator}','maintenance_coordinator','active');
    insert into public.membership_property_scopes(organization_id,membership_id,property_id)
    values ('${organization.organizationId}','c8000000-0000-4000-8000-000000000008','${property.propertyId}');
    set role authenticated; set request.jwt.claim.sub='${scopedCoordinator}';
  `);
  await expectDatabaseError(() => db.query(`select public.create_vendor('${organization.organizationId}','Rogue Vendor',null,null,'vendor-scoped-0001')`), "ORGANIZATION_SCOPE_DENIED");
  const scopedDirectory = (await db.query(`select public.get_operator_vendor_directory('${organization.organizationId}') as result`)).rows[0].result;
  assert(scopedDirectory.length === 0, "A property-scoped coordinator unexpectedly saw the unscoped vendor directory.");

  const workOrder = (await db.query(`select public.create_and_assign_work_order(
    '${organization.organizationId}','${maintenance.maintenanceRequestId}','${vendor.vendorId}','Diagnose and repair the kitchen sink leak.',
    null,null,45000,'USD',false,'high','work-order-create-0001'
  ) as result`)).rows[0].result;
  assert(workOrder.workOrderId && workOrder.status === "assigned" && workOrder.ownerApprovalStatus === null, "Property-scoped coordinator could not create and assign a work order within scope.");
  const workOrderReplay = (await db.query(`select public.create_and_assign_work_order(
    '${organization.organizationId}','${maintenance.maintenanceRequestId}','${vendor.vendorId}','Diagnose and repair the kitchen sink leak.',
    null,null,45000,'USD',false,'high','work-order-create-0001'
  ) as result`)).rows[0].result;
  assert(workOrderReplay.workOrderId === workOrder.workOrderId, "Work order creation replay did not return the canonical work order.");
  await expectDatabaseError(() => db.query(`select public.create_and_assign_work_order(
    '${organization.organizationId}','${maintenance.maintenanceRequestId}',null,'Duplicate attempt.',null,null,null,null,false,null,'work-order-duplicate-0001'
  )`), "WORK_ORDER_ALREADY_EXISTS");
  const operatorAfterTriage = (await db.query(`select public.get_operator_maintenance_workspace('${organization.organizationId}') as result`)).rows[0].result;
  assert(operatorAfterTriage.items[0].officialPriority === "high" && operatorAfterTriage.items[0].workOrder.workOrderId === workOrder.workOrderId && operatorAfterTriage.items[0].workOrder.vendorName === "Ready Fix Plumbing", "Operator workspace did not project the assigned work order.");
  const scopedVendorRead = (await db.query("select count(*)::integer as count from public.vendors")).rows[0].count;
  assert(scopedVendorRead === 1, "Property-scoped coordinator could not read the vendor already tied to their own work order.");

  // ---- Vendor management ------------------------------------------------------------------------
  // A vendor that can be created but never corrected is half a workflow. These assertions cover the
  // mutation boundary and, more importantly, what must survive a vendor leaving: the work order that
  // already names them.

  // Still the property-scoped coordinator here. They can create a work order inside their scope, and
  // that is exactly why the directory must not be theirs to rewrite.
  await expectDatabaseError(() => db.query(`select public.update_vendor(
    '${organization.organizationId}','${vendor.vendorId}','Renamed By Scoped Staff',null,null,'active','vendor-scoped-update-0001'
  )`), "ORGANIZATION_SCOPE_DENIED");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);

  // A vendor id that is not in this organization is simply not found, and an organization the caller
  // has no permission on is refused before the vendor is ever looked up. Between them there is no
  // ordering of ids that reaches another organization's vendor.
  await expectDatabaseError(() => db.query(`select public.update_vendor(
    '${organization.organizationId}','00000000-0000-4000-8000-0000000000ff','Foreign Vendor',null,null,'active','vendor-foreign-id-0001'
  )`), "VENDOR_NOT_FOUND");
  await expectDatabaseError(() => db.query(`select public.update_vendor(
    '00000000-0000-4000-8000-0000000000fe','${vendor.vendorId}','Foreign Org',null,null,'active','vendor-foreign-org-0001'
  )`), "ORGANIZATION_SCOPE_DENIED");

  await expectDatabaseError(() => db.query(`select public.update_vendor(
    '${organization.organizationId}','${vendor.vendorId}','Ready Fix Plumbing',null,null,'retired','vendor-bad-status-0001'
  )`), "INVALID_VENDOR_STATUS");
  await expectDatabaseError(() => db.query(`select public.update_vendor(
    '${organization.organizationId}','${vendor.vendorId}','Ready Fix Plumbing','not-an-email',null,'active','vendor-bad-email-0001'
  )`), "INVALID_VENDOR_EMAIL");
  await expectDatabaseError(() => db.query(`select public.update_vendor(
    '${organization.organizationId}','${vendor.vendorId}','Ready Fix Plumbing',null,'5551234','active','vendor-bad-phone-0001'
  )`), "INVALID_VENDOR_PHONE");

  const vendorUpdate = (await db.query(`select public.update_vendor(
    '${organization.organizationId}','${vendor.vendorId}','Ready Fix Plumbing','ops@readyfix.example','+14045559999','active','vendor-update-0001'
  ) as result`)).rows[0].result;
  assert(
    vendorUpdate.email === "ops@readyfix.example" && vendorUpdate.phoneE164 === "+14045559999" && vendorUpdate.status === "active",
    "Vendor update did not return the corrected contact record.",
  );
  const vendorUpdateReplay = (await db.query(`select public.update_vendor(
    '${organization.organizationId}','${vendor.vendorId}','Ready Fix Plumbing','ops@readyfix.example','+14045559999','active','vendor-update-0001'
  ) as result`)).rows[0].result;
  assert(vendorUpdateReplay.phoneE164 === vendorUpdate.phoneE164, "Vendor update replay did not return the canonical record.");

  // Inactive: gone from what can be assigned, still visible to whoever has to manage it.
  await db.query(`select public.update_vendor(
    '${organization.organizationId}','${vendor.vendorId}','Ready Fix Plumbing','ops@readyfix.example','+14045559999','inactive','vendor-deactivate-0001'
  )`);
  const assignableAfterDeactivate = (await db.query(`select public.get_operator_vendor_directory('${organization.organizationId}') as result`)).rows[0].result;
  assert(assignableAfterDeactivate.length === 0, "An inactive vendor was still offered as an assignable choice.");
  const managedAfterDeactivate = (await db.query(`select public.get_operator_vendor_management_workspace('${organization.organizationId}') as result`)).rows[0].result;
  assert(
    managedAfterDeactivate.length === 1 && managedAfterDeactivate[0].status === "inactive" && managedAfterDeactivate[0].workOrderCount === 1 && managedAfterDeactivate[0].canManage === true,
    "The management workspace lost the inactive vendor or its usage context.",
  );
  await expectDatabaseError(() => db.query(`select public.create_and_assign_work_order(
    '${organization.organizationId}','${maintenance.maintenanceRequestId}','${vendor.vendorId}','Second attempt with an inactive vendor.',
    null,null,null,null,false,null,'work-order-inactive-vendor-0001'
  )`), "VENDOR_NOT_FOUND");

  // Archived: the same, and the work order created before any of this still names them.
  await db.query(`select public.update_vendor(
    '${organization.organizationId}','${vendor.vendorId}','Ready Fix Plumbing','ops@readyfix.example','+14045559999','archived','vendor-archive-0001'
  )`);
  const assignableAfterArchive = (await db.query(`select public.get_operator_vendor_directory('${organization.organizationId}') as result`)).rows[0].result;
  assert(assignableAfterArchive.length === 0, "An archived vendor was still offered as an assignable choice.");
  const historyAfterArchive = (await db.query(`select public.get_operator_maintenance_workspace('${organization.organizationId}') as result`)).rows[0].result;
  assert(
    historyAfterArchive.items[0].workOrder.vendorId === vendor.vendorId && historyAfterArchive.items[0].workOrder.vendorName === "Ready Fix Plumbing",
    "The historical work order lost its vendor relationship once the vendor was archived.",
  );
  // Raw audit/private tables are not readable by a browser role; superuser is how this harness reads
  // the trace it just asked a definer command to write.
  await db.exec("reset role");
  const vendorAudits = (await db.query(`select
    (select count(*)::integer from audit.audit_events where resource_id='${vendor.vendorId}' and action_code='vendor.updated') as audits,
    (select count(*)::integer from private.idempotency_records where route='UpdateVendor' and state='completed') as idempotency_records,
    (select count(*)::integer from public.work_orders where vendor_id='${vendor.vendorId}') as retained_work_orders
  `)).rows[0];
  assert(
    vendorAudits.audits === 3 && vendorAudits.idempotency_records === 3 && vendorAudits.retained_work_orders === 1,
    "Vendor update audit, idempotency, or historical work-order retention was wrong.",
  );

  // The management workspace is organization-scoped or it is nothing: the unscoped collection form
  // exists only for the wrapper to call, and a fetcher that forgets the organization gets a permission
  // error rather than a silent read across every organization the caller belongs to.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  await expectDatabaseError(
    () => db.query("select public.get_operator_vendor_management_workspace()"),
    "permission denied for function get_operator_vendor_management_workspace",
  );

  // Grants and revokes, asserted rather than read off the migration. `anon` reaches neither the
  // command nor the scoped read, and the only two signatures on this name are the collection form and
  // its organization-scoped wrapper — a third would mean a stale overload left behind by an edit.
  await db.exec("reset role; set role anon");
  await expectDatabaseError(() => db.query(`select public.update_vendor(
    '${organization.organizationId}','${vendor.vendorId}','Anon Rename',null,null,'active','vendor-anon-0001'
  )`), "permission denied for function update_vendor");
  await expectDatabaseError(
    () => db.query(`select public.get_operator_vendor_management_workspace('${organization.organizationId}')`),
    "permission denied for function get_operator_vendor_management_workspace",
  );
  await db.exec("reset role");
  const vendorSignatures = (await db.query(`select p.proname, count(*)::integer as overloads
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in ('update_vendor','get_operator_vendor_management_workspace')
    group by p.proname order by p.proname`)).rows;
  assert(
    vendorSignatures.length === 2
      && vendorSignatures[0].proname === "get_operator_vendor_management_workspace" && vendorSignatures[0].overloads === 2
      && vendorSignatures[1].proname === "update_vendor" && vendorSignatures[1].overloads === 1,
    "The vendor functions do not have exactly the signatures they are meant to — a stale overload may remain.",
  );

  // Back to active so the rest of the chain keeps working against an assignable vendor.
  await db.query(`select public.update_vendor(
    '${organization.organizationId}','${vendor.vendorId}','Ready Fix Plumbing','dispatch@readyfix.example','+14045551234','active','vendor-reactivate-0001'
  )`);
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${scopedCoordinator}'`);

  const accepted = (await db.query(`select public.transition_work_order('${workOrder.workOrderId}',1,'accept',null,null,null,null,null,null,'work-order-accept-0001') as result`)).rows[0].result;
  assert(accepted.status === "accepted" && accepted.version === 2, "Accept transition did not advance the work order.");
  await expectDatabaseError(() => db.query(`select public.transition_work_order('${workOrder.workOrderId}',1,'accept',null,null,null,null,null,null,'work-order-accept-stale-0001')`), "WORK_ORDER_VERSION_CONFLICT");
  await expectDatabaseError(() => db.query(`select public.transition_work_order('${workOrder.workOrderId}',2,'start',null,null,null,null,null,null,'work-order-skip-0001')`), "INVALID_TRANSITION");
  const scheduledStart = "2026-07-27T13:00:00-04:00";
  const scheduledEnd = "2026-07-27T15:00:00-04:00";
  const scheduled = (await db.query(`select public.transition_work_order('${workOrder.workOrderId}',2,'schedule',null,'${scheduledStart}','${scheduledEnd}',null,null,null,'work-order-schedule-0001') as result`)).rows[0].result;
  assert(scheduled.status === "scheduled" && scheduled.version === 3, "Schedule transition did not advance the work order.");
  const started = (await db.query(`select public.transition_work_order('${workOrder.workOrderId}',3,'start',null,null,null,null,null,null,'work-order-start-0001') as result`)).rows[0].result;
  assert(started.status === "in_progress" && started.version === 4, "Start transition did not advance the work order.");

  await expectDatabaseError(() => db.query(`select public.transition_work_order('${workOrder.workOrderId}',4,'complete',null,null,null,42500,'Replaced the trap and tightened the supply line.',array[]::uuid[],'work-order-complete-no-evidence-0001')`), "COMPLETION_EVIDENCE_REQUIRED");
  const evidenceGrant = (await db.query(`select public.create_document_upload_grant(
    '${organization.organizationId}','work_order','${workOrder.workOrderId}','work_order_evidence','Completed repair','after.jpg','image/jpeg',100,'work-order-evidence-grant-0001'
  ) as result`)).rows[0].result;
  assert(evidenceGrant.storagePath.includes(`/work_order/${workOrder.workOrderId}/`), "Work order evidence did not receive a work-order-scoped upload grant.");
  await db.exec("reset role; set role service_role");
  const evidenceDocument = (await db.query(`select public.finalize_document('${scopedCoordinator}','${evidenceGrant.grantId}','${"e".repeat(64)}','work-order-evidence-finalize-0001') as result`)).rows[0].result;
  await db.exec(`reset role; update public.document_versions set upload_status='clean' where document_id='${evidenceDocument.documentId}'`);
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${scopedCoordinator}'`);
  const completed = (await db.query(`select public.transition_work_order('${workOrder.workOrderId}',4,'complete',null,null,null,42500,'Replaced the trap and tightened the supply line.',array['${evidenceDocument.documentId}'::uuid],'work-order-complete-0001') as result`)).rows[0].result;
  assert(completed.status === "completed" && completed.version === 5, "Complete transition did not finalize the work order.");
  const closed = (await db.query(`select public.transition_work_order('${workOrder.workOrderId}',5,'close',null,null,null,null,null,null,'work-order-close-0001') as result`)).rows[0].result;
  assert(closed.status === "closed" && closed.version === 6, "Close transition did not finalize the work order.");
  const closedRequest = (await db.query(`select status,closed_at from public.maintenance_requests where id='${maintenance.maintenanceRequestId}'`)).rows[0];
  assert(closedRequest.status === "closed" && closedRequest.closed_at !== null, "Closing the work order did not sync the parent maintenance request.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${resident}'`);
  const secondMaintenance = (await db.query(`select public.submit_maintenance_request(
    '${activation.tenancyId}','hvac','Furnace is not heating','The furnace stopped producing heat overnight.',null,null,'[]'::jsonb,array[]::uuid[],'maintenance-request-0002'
  ) as result`)).rows[0].result;
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${scopedCoordinator}'`);
  const highCostWorkOrder = (await db.query(`select public.create_and_assign_work_order(
    '${organization.organizationId}','${secondMaintenance.maintenanceRequestId}','${vendor.vendorId}','Diagnose and repair the furnace.',
    null,null,150000,'USD',false,null,'work-order-highcost-0001'
  ) as result`)).rows[0].result;
  assert(highCostWorkOrder.status === "assigned" && highCostWorkOrder.ownerApprovalStatus === "pending", "A high-estimate work order did not require owner approval by default.");
  await db.query(`select public.transition_work_order('${highCostWorkOrder.workOrderId}',1,'accept',null,null,null,null,null,null,'work-order-highcost-accept-0001')`);
  await db.query(`select public.transition_work_order('${highCostWorkOrder.workOrderId}',2,'schedule',null,'${scheduledStart}','${scheduledEnd}',null,null,null,'work-order-highcost-schedule-0001')`);
  await db.query(`select public.transition_work_order('${highCostWorkOrder.workOrderId}',3,'start',null,null,null,null,null,null,'work-order-highcost-start-0001')`);
  const pendingApproval = (await db.query(`select public.transition_work_order('${highCostWorkOrder.workOrderId}',4,'complete',null,null,null,150000,'Replaced the igniter; awaiting owner sign-off on cost.',array['${evidenceDocument.documentId}'::uuid],'work-order-highcost-complete-0001') as result`)).rows[0].result;
  assert(pendingApproval.status === "awaiting_approval" && pendingApproval.version === 5, "A high-cost work order bypassed the owner-approval gate.");
  await expectDatabaseError(() => db.query(`select public.transition_work_order('${highCostWorkOrder.workOrderId}',5,'close',null,null,null,null,null,null,'work-order-highcost-close-0001')`), "INVALID_TRANSITION");

  await db.exec("reset role");
  const approvalRows = (await db.query(`select id,owner_entity_id from public.owner_approval_requests where work_order_id='${highCostWorkOrder.workOrderId}' order by owner_entity_id`)).rows;
  assert(approvalRows.length === 2, "The work order did not create one approval request for each active owner interest.");
  const approvalA = approvalRows.find((row) => row.owner_entity_id === ownerEntityA);
  const approvalB = approvalRows.find((row) => row.owner_entity_id === ownerEntityB);
  assert(approvalA && approvalB, "Owner approval requests were not tied to the expected owner entities.");

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${ownerA}'; set request.jwt.claim.aal='aal1'`);
  const ownerAWorkspace = (await db.query("select public.get_owner_approval_workspace() as result")).rows[0].result;
  assert(ownerAWorkspace.items.length === 1 && ownerAWorkspace.items[0].approvalRequestId === approvalA.id && ownerAWorkspace.items[0].ownerEntityId === ownerEntityA, "Co-owner A could not read their exact sanitized approval projection.");
  await expectDatabaseError(() => db.query(`select public.respond_to_owner_approval('${approvalA.id}','approved',null,1,'owner-a-approval-0001')`), "MFA_STEP_UP_REQUIRED");
  await db.exec("set request.jwt.claim.aal='aal2'");
  const ownerADecision = (await db.query(`select public.respond_to_owner_approval('${approvalA.id}','approved',null,1,'owner-a-approval-0001') as result`)).rows[0].result;
  assert(ownerADecision.approvalRequestStatus === "approved" && ownerADecision.workOrderApprovalStatus === "pending" && ownerADecision.workOrderStatus === "awaiting_approval", "The first co-owner decision incorrectly completed the work order.");
  const ownerAReplay = (await db.query(`select public.respond_to_owner_approval('${approvalA.id}','approved',null,1,'owner-a-approval-0001') as result`)).rows[0].result;
  assert(ownerAReplay.approvalRequestVersion === ownerADecision.approvalRequestVersion, "Owner approval replay did not return the canonical result.");
  await expectDatabaseError(() => db.query(`select public.respond_to_owner_approval('${approvalA.id}','rejected','Changed decision.',1,'owner-a-approval-0001')`), "IDEMPOTENCY_CONFLICT");
  await expectDatabaseError(() => db.query(`select public.respond_to_owner_approval('${approvalA.id}','approved',null,1,'owner-a-stale-0002')`), "VERSION_CONFLICT");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${ownerB}'; set request.jwt.claim.aal='aal2'`);
  const ownerBWorkspace = (await db.query("select public.get_owner_approval_workspace() as result")).rows[0].result;
  assert(ownerBWorkspace.items.length === 1 && ownerBWorkspace.items[0].approvalRequestId === approvalB.id && ownerBWorkspace.items[0].ownerEntityId === ownerEntityB, "Co-owner B crossed the exact owner-entity projection boundary.");
  await expectDatabaseError(() => db.query(`select public.respond_to_owner_approval('${approvalA.id}','approved',null,2,'owner-b-cross-owner-0001')`), "OWNER_APPROVAL_SCOPE_DENIED");
  const ownerBDecision = (await db.query(`select public.respond_to_owner_approval('${approvalB.id}','approved','Estimate and completion evidence reviewed.',1,'owner-b-approval-0001') as result`)).rows[0].result;
  assert(ownerBDecision.workOrderApprovalStatus === "approved" && ownerBDecision.workOrderStatus === "completed" && ownerBDecision.workOrderVersion === 6, "Final co-owner approval did not release the awaiting work order.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${scopedCoordinator}'`);
  const approvedClosed = (await db.query(`select public.transition_work_order('${highCostWorkOrder.workOrderId}',6,'close',null,null,null,null,null,null,'work-order-highcost-close-approved-0001') as result`)).rows[0].result;
  assert(approvedClosed.status === "closed" && approvedClosed.version === 7, "The fully approved work order could not be closed.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const adminVendorDirectory = (await db.query(`select public.get_operator_vendor_directory('${organization.organizationId}') as result`)).rows[0].result;
  assert(adminVendorDirectory.length === 1 && adminVendorDirectory[0].vendorId === vendor.vendorId, "Org-wide admin did not see the vendor directory.");
  const operatorApprovals = (await db.query(`select public.get_operator_owner_approval_workspace('${organization.organizationId}') as result`)).rows[0].result;
  assert(operatorApprovals.items.length === 2 && operatorApprovals.items.every((item) => item.status === "approved"), "The operator approval projection omitted an owner decision.");

  await db.exec(`reset role;
    insert into public.ledger_accounts(organization_id,accounting_book_id,account_code,account_name,account_class,normal_balance) values
      ('${organization.organizationId}','${entity.accountingBookId}','1000','Operating cash clearing','asset','debit'),
      ('${organization.organizationId}','${entity.accountingBookId}','4100','Management fee income','revenue','credit'),
      ('${organization.organizationId}','${entity.accountingBookId}','5000','Maintenance expense','expense','debit')
    on conflict (accounting_book_id,account_code) do nothing;

    with accounts as (
      select
        (array_agg(id) filter (where account_code='1000'))[1] as cash_id,
        (array_agg(id) filter (where account_code='4100'))[1] as management_fee_id,
        (array_agg(id) filter (where account_code='5000'))[1] as maintenance_id
      from public.ledger_accounts
      where accounting_book_id='${entity.accountingBookId}'
    ), expense_transaction as (
      insert into public.journal_transactions(
        organization_id,operating_entity_id,accounting_book_id,transaction_type,effective_date,
        source_type,idempotency_key,currency_code,created_by
      ) values (
        '${organization.organizationId}','${entity.operatingEntityId}','${entity.accountingBookId}',
        'maintenance_cost','2026-08-15','work_order','statement-expense-0001','USD','${admin}'
      ) returning id
    )
    insert into public.journal_entries(
      journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,
      debit_minor,credit_minor,property_id,memo
    )
    select et.id,'${organization.organizationId}'::uuid,'${entity.accountingBookId}'::uuid,a.maintenance_id,2501,0,'${property.propertyId}'::uuid,'Maintenance expense'
    from expense_transaction et cross join accounts a
    union all
    select et.id,'${organization.organizationId}'::uuid,'${entity.accountingBookId}'::uuid,a.cash_id,0,2501,'${property.propertyId}'::uuid,'Maintenance payment'
    from expense_transaction et cross join accounts a;

    with accounts as (
      select
        (array_agg(id) filter (where account_code='1000'))[1] as cash_id,
        (array_agg(id) filter (where account_code='4100'))[1] as management_fee_id
      from public.ledger_accounts
      where accounting_book_id='${entity.accountingBookId}'
    ), fee_transaction as (
      insert into public.journal_transactions(
        organization_id,operating_entity_id,accounting_book_id,transaction_type,effective_date,
        source_type,idempotency_key,currency_code,created_by
      ) values (
        '${organization.organizationId}','${entity.operatingEntityId}','${entity.accountingBookId}',
        'management_fee','2026-08-31','management_agreement','statement-fee-0001','USD','${admin}'
      ) returning id
    )
    insert into public.journal_entries(
      journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,
      debit_minor,credit_minor,property_id,memo
    )
    select ft.id,'${organization.organizationId}'::uuid,'${entity.accountingBookId}'::uuid,a.cash_id,1001,0,'${property.propertyId}'::uuid,'Management fee receivable'
    from fee_transaction ft cross join accounts a
    union all
    select ft.id,'${organization.organizationId}'::uuid,'${entity.accountingBookId}'::uuid,a.management_fee_id,0,1001,'${property.propertyId}'::uuid,'Management fee income'
    from fee_transaction ft cross join accounts a;
    set role authenticated; set request.jwt.claim.sub='${admin}';
  `);
  await db.exec(`reset role;
    update public.ownership_interests set ownership_fraction=0.4 where owner_entity_id='${ownerEntityB}';
    set role authenticated; set request.jwt.claim.sub='${admin}';
  `);
  await expectDatabaseError(() => db.query(`select public.get_owner_statement_draft(
    '${organization.organizationId}','${entity.accountingBookId}','${ownerEntityA}','${property.propertyId}',
    '2026-08-01','2026-08-31'
  )`), "OWNERSHIP_ALLOCATION_INCOMPLETE");
  await db.exec(`reset role;
    update public.ownership_interests set ownership_fraction=0.5 where owner_entity_id='${ownerEntityB}';
    set role authenticated; set request.jwt.claim.sub='${admin}';
  `);
  const ownerADraft = (await db.query(`select public.get_owner_statement_draft(
    '${organization.organizationId}','${entity.accountingBookId}','${ownerEntityA}','${property.propertyId}',
    '2026-08-01','2026-08-31'
  ) as result`)).rows[0].result;
  const ownerBDraft = (await db.query(`select public.get_owner_statement_draft(
    '${organization.organizationId}','${entity.accountingBookId}','${ownerEntityB}','${property.propertyId}',
    '2026-08-01','2026-08-31'
  ) as result`)).rows[0].result;
  assert(ownerADraft.incomeMinor === 92500 && ownerADraft.expenseMinor === 1251 && ownerADraft.managementFeeMinor === 501 && ownerADraft.netOwnerPositionMinor === 90748, "Owner A statement allocation did not use deterministic largest-remainder rounding.");
  assert(ownerBDraft.incomeMinor === 92500 && ownerBDraft.expenseMinor === 1250 && ownerBDraft.managementFeeMinor === 500 && ownerBDraft.netOwnerPositionMinor === 90750, "Owner B statement allocation did not reconcile to the property ledger.");
  assert(ownerADraft.sourceEntryCount === 3 && ownerADraft.sourceTransactionCount === 3 && ownerADraft.lines.length === 3, "The statement draft did not use only posted revenue and expense ledger lines.");

  await expectDatabaseError(() => db.query(`select public.finalize_owner_statement(
    '${organization.organizationId}','${entity.accountingBookId}','${ownerEntityA}','${property.propertyId}',
    '2026-08-01','2026-08-31','${"0".repeat(64)}','owner-statement-a-stale-0001',null
  )`), "OWNER_STATEMENT_CALCULATION_CHANGED");
  const ownerAStatement = (await db.query(`select public.finalize_owner_statement(
    '${organization.organizationId}','${entity.accountingBookId}','${ownerEntityA}','${property.propertyId}',
    '2026-08-01','2026-08-31','${ownerADraft.sha256Hex}','owner-statement-a-0001',null
  ) as result`)).rows[0].result;
  const ownerAStatementReplay = (await db.query(`select public.finalize_owner_statement(
    '${organization.organizationId}','${entity.accountingBookId}','${ownerEntityA}','${property.propertyId}',
    '2026-08-01','2026-08-31','${ownerADraft.sha256Hex}','owner-statement-a-0001',null
  ) as result`)).rows[0].result;
  assert(ownerAStatement.versionNumber === 1 && ownerAStatement.netOwnerPositionMinor === 90748 && ownerAStatementReplay.statementSnapshotId === ownerAStatement.statementSnapshotId, "Owner statement finalization or idempotent replay failed.");
  await expectDatabaseError(() => db.query(`select public.finalize_owner_statement(
    '${organization.organizationId}','${entity.accountingBookId}','${ownerEntityA}','${property.propertyId}',
    '2026-08-01','2026-08-31','${ownerADraft.sha256Hex}','owner-statement-a-duplicate-0001',null
  )`), "OWNER_STATEMENT_ALREADY_FINALIZED");
  const ownerBStatement = (await db.query(`select public.finalize_owner_statement(
    '${organization.organizationId}','${entity.accountingBookId}','${ownerEntityB}','${property.propertyId}',
    '2026-08-01','2026-08-31','${ownerBDraft.sha256Hex}','owner-statement-b-0001',null
  ) as result`)).rows[0].result;
  assert(ownerAStatement.netOwnerPositionMinor+ownerBStatement.netOwnerPositionMinor === 181498, "Co-owner statements do not reconcile to property income less expenses and fees.");

  await db.exec(`reset role;
    with accounts as (
      select
        (array_agg(id) filter (where account_code='1000'))[1] as cash_id,
        (array_agg(id) filter (where account_code='5000'))[1] as maintenance_id
      from public.ledger_accounts
      where accounting_book_id='${entity.accountingBookId}'
    ), correction_transaction as (
      insert into public.journal_transactions(
        organization_id,operating_entity_id,accounting_book_id,transaction_type,effective_date,
        source_type,idempotency_key,currency_code,created_by
      ) values (
        '${organization.organizationId}','${entity.operatingEntityId}','${entity.accountingBookId}',
        'maintenance_cost_correction','2026-08-20','work_order','statement-expense-correction-0001','USD','${admin}'
      ) returning id
    )
    insert into public.journal_entries(
      journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,
      debit_minor,credit_minor,property_id,memo
    )
    select ct.id,'${organization.organizationId}'::uuid,'${entity.accountingBookId}'::uuid,a.maintenance_id,99,0,'${property.propertyId}'::uuid,'Late maintenance expense'
    from correction_transaction ct cross join accounts a
    union all
    select ct.id,'${organization.organizationId}'::uuid,'${entity.accountingBookId}'::uuid,a.cash_id,0,99,'${property.propertyId}'::uuid,'Late maintenance payment'
    from correction_transaction ct cross join accounts a;
    set role authenticated; set request.jwt.claim.sub='${admin}';
  `);
  const correctedOwnerADraft = (await db.query(`select public.get_owner_statement_draft(
    '${organization.organizationId}','${entity.accountingBookId}','${ownerEntityA}','${property.propertyId}',
    '2026-08-01','2026-08-31'
  ) as result`)).rows[0].result;
  await expectDatabaseError(() => db.query(`select public.finalize_owner_statement(
    '${organization.organizationId}','${entity.accountingBookId}','${ownerEntityA}','${property.propertyId}',
    '2026-08-01','2026-08-31','${correctedOwnerADraft.sha256Hex}','owner-statement-a-correction-no-reason',null
  )`), "OWNER_STATEMENT_CORRECTION_REASON_REQUIRED");
  const correctedOwnerAStatement = (await db.query(`select public.finalize_owner_statement(
    '${organization.organizationId}','${entity.accountingBookId}','${ownerEntityA}','${property.propertyId}',
    '2026-08-01','2026-08-31','${correctedOwnerADraft.sha256Hex}','owner-statement-a-correction-0001','Late maintenance invoice posted'
  ) as result`)).rows[0].result;
  assert(correctedOwnerAStatement.versionNumber === 2 && correctedOwnerAStatement.statementSeriesId === ownerAStatement.statementSeriesId && correctedOwnerAStatement.netOwnerPositionMinor === 90698, "Owner statement correction did not create the next immutable version.");

  const remittanceEvidenceDocumentId = "fa000000-0000-4000-8000-000000000001";
  const remittanceEvidenceVersionId = "fa000000-0000-4000-8000-000000000002";
  await db.exec(`reset role;
    insert into public.documents(
      id,organization_id,property_id,document_type,title,source,status,
      operator_supplied_unverified,created_by
    ) values (
      '${remittanceEvidenceDocumentId}','${organization.organizationId}','${property.propertyId}',
      'owner_remittance_evidence','Owner A ACH confirmation','operator_supplied','active',false,'${admin}'
    );
    insert into public.document_versions(
      id,organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status
    ) values (
      '${remittanceEvidenceVersionId}','${organization.organizationId}','${remittanceEvidenceDocumentId}',1,
      'private-documents','${organization.organizationId}/${remittanceEvidenceDocumentId}/ach-confirmation.pdf',
      'application/pdf',1200,'${"e".repeat(64)}','ach-confirmation.pdf','${admin}','clean'
    );
    set role authenticated; set request.jwt.claim.sub='${admin}';
  `);
  const remittance = (await db.query(`select public.record_owner_remittance(
    '${organization.organizationId}','${ownerEntityA}','${property.propertyId}',
    '${correctedOwnerAStatement.statementSnapshotId}',50000,'USD',current_date,
    'ACH-OWNER-A-0001','${remittanceEvidenceDocumentId}','owner-remittance-a-0001'
  ) as result`)).rows[0].result;
  const remittanceReplay = (await db.query(`select public.record_owner_remittance(
    '${organization.organizationId}','${ownerEntityA}','${property.propertyId}',
    '${correctedOwnerAStatement.statementSnapshotId}',50000,'USD',current_date,
    'ACH-OWNER-A-0001','${remittanceEvidenceDocumentId}','owner-remittance-a-0001'
  ) as result`)).rows[0].result;
  assert(remittance.remittanceId === remittanceReplay.remittanceId && remittance.availableOwnerPayableMinor === 40698, "Owner remittance replay did not return the canonical result or payable balance.");
  await expectDatabaseError(() => db.query(`select public.record_owner_remittance(
    '${organization.organizationId}','${ownerEntityA}','${property.propertyId}',
    '${correctedOwnerAStatement.statementSnapshotId}',40000,'USD',current_date,
    'ACH-OWNER-A-0001','${remittanceEvidenceDocumentId}','owner-remittance-a-0001'
  )`), "IDEMPOTENCY_CONFLICT");
  await expectDatabaseError(() => db.query(`select public.record_owner_remittance(
    '${organization.organizationId}','${ownerEntityA}','${property.propertyId}',
    '${correctedOwnerAStatement.statementSnapshotId}',50000,'USD',current_date,
    'ACH-OWNER-A-0002','${remittanceEvidenceDocumentId}','owner-remittance-overpay-0001'
  )`), "STATEMENT_REMITTANCE_EXCEEDS_AVAILABLE");
  await expectDatabaseError(() => db.query(`select public.record_owner_remittance(
    '${organization.organizationId}','${ownerEntityA}','${property.propertyId}',
    '${correctedOwnerAStatement.statementSnapshotId}',1000,'CAD',current_date,
    'ACH-OWNER-A-CAD','${remittanceEvidenceDocumentId}','owner-remittance-currency-0001'
  )`), "CURRENCY_MISMATCH");
  await expectDatabaseError(() => db.query(`select public.record_owner_remittance(
    '${organization.organizationId}','${ownerEntityA}','${property.propertyId}',
    '${correctedOwnerAStatement.statementSnapshotId}',1000,'USD',current_date,
    'ACH-OWNER-A-0001','${remittanceEvidenceDocumentId}','owner-remittance-duplicate-ref-0001'
  )`), "DUPLICATE_EXTERNAL_REFERENCE");
  await expectDatabaseError(() => db.query(`select public.record_owner_remittance(
    '${organization.organizationId}','${ownerEntityA}','${property.propertyId}',
    '${correctedOwnerAStatement.statementSnapshotId}',1000,'USD',current_date,
    'ACH-OWNER-A-NO-EVIDENCE',null,'owner-remittance-no-evidence-0001'
  )`), "REMITTANCE_EVIDENCE_REQUIRED");

  await db.exec("reset role");
  const ownerAccounting = (await db.query(`select
    (select count(*)::integer from public.journal_transactions
      where source_type='owner_statement_snapshot') as accrual_transactions,
    (select count(*)::integer from public.journal_transactions
      where source_type='owner_remittance_record') as remittance_transactions,
    (select sum(je.credit_minor-je.debit_minor)::integer
      from public.journal_entries je
      join public.ledger_accounts la on la.id=je.ledger_account_id
      where la.accounting_book_id='${entity.accountingBookId}'
        and la.account_code='2100'
        and je.owner_entity_id='${ownerEntityA}'
        and je.property_id='${property.propertyId}') as owner_a_payable,
    (select sum(je.debit_minor)::integer from public.journal_entries je
      where je.journal_transaction_id='${remittance.journalTransactionId}') as remittance_debits,
    (select sum(je.credit_minor)::integer from public.journal_entries je
      where je.journal_transaction_id='${remittance.journalTransactionId}') as remittance_credits
  `)).rows[0];
  assert(ownerAccounting.accrual_transactions === 3 && ownerAccounting.remittance_transactions === 1, "Statement accrual or remittance journals were not posted exactly once.");
  assert(ownerAccounting.owner_a_payable === 40698 && ownerAccounting.remittance_debits === 50000 && ownerAccounting.remittance_credits === 50000, "Owner payable did not reconcile to the balanced remittance journal.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${ownerA}'`);
  const ownerAStatementRows = (await db.query("select count(*)::integer as count from reporting.owner_statement_snapshots")).rows[0].count;
  await expectDatabaseError(() => db.query("select count(*) from public.owner_remittance_records"), "permission denied");
  const ownerAStatements = (await db.query("select public.get_owner_statement_workspace() as result")).rows[0].result;
  const ownerAStatementDetail = (await db.query(`select public.get_owner_statement_detail('${correctedOwnerAStatement.statementSnapshotId}') as result`)).rows[0].result;
  assert(ownerAStatementRows === 2 && ownerAStatements.items.length === 2 && ownerAStatements.remittances.length === 1 && ownerAStatementDetail.versionNumber === 2 && ownerAStatementDetail.snapshot.lines.length === 3 && ownerAStatementDetail.remittances.length === 1 && ownerAStatementDetail.ownerPayableMinor === 40698, "Owner A could not read their exact sanitized statement and remittance history.");
  await expectDatabaseError(() => db.query(`select public.get_owner_statement_detail('${ownerBStatement.statementSnapshotId}')`), "OWNER_STATEMENT_NOT_FOUND");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${ownerB}'`);
  const ownerBStatementRows = (await db.query("select count(*)::integer as count from reporting.owner_statement_snapshots")).rows[0].count;
  await expectDatabaseError(() => db.query("select count(*) from public.owner_remittance_records"), "permission denied");
  const ownerBStatementWorkspace = (await db.query("select public.get_owner_statement_workspace() as result")).rows[0].result;
  assert(ownerBStatementRows === 1 && ownerBStatementWorkspace.remittances.length === 0, "Co-owner B crossed the exact owner-entity statement or remittance DTO boundary.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const operatorStatements = (await db.query(`select public.get_operator_owner_statement_workspace('${organization.organizationId}') as result`)).rows[0].result;
  const operatorOwnerA = operatorStatements.owners.find((item) => item.ownerEntityId === ownerEntityA);
  assert(operatorStatements.owners.length === 2 && operatorOwnerA?.latestStatement.versionNumber === 2 && operatorOwnerA.latestStatement.availableToRemitMinor === 40698 && operatorOwnerA.ownerPayableMinor === 40698 && operatorOwnerA.remittances.length === 1 && operatorOwnerA.evidenceDocuments.length === 1, "The operator statement workspace omitted the latest correction, payable, evidence, or remittance.");

  // ── Owner setup commands (phase 8) ──────────────────────────────────────────────────────────────
  // The operator can now build the owner/property structure that statements assume, through commands,
  // with no direct insert. A far-future 2031 window keeps these interests clear of every statement
  // period asserted above. admin is org_owner (grants '*'), the org is still on growth (which carries
  // portal.owner.standard), so both authorization and entitlement are satisfied.
  await db.exec(`reset role`);
  const ownerEntitiesBefore = Number((await db.query(`select count(*)::int as count from public.owner_entities where organization_id='${organization.organizationId}'`)).rows[0].count);
  const interestsBefore = Number((await db.query(`select count(*)::int as count from public.ownership_interests where organization_id='${organization.organizationId}'`)).rows[0].count);
  const entityCreatedBefore = Number((await db.query(`select count(*)::int as count from audit.audit_events where action_code='owner.entityCreated' and organization_id='${organization.organizationId}'`)).rows[0].count);
  const interestCreatedBefore = Number((await db.query(`select count(*)::int as count from audit.audit_events where action_code='owner.interestCreated' and organization_id='${organization.organizationId}'`)).rows[0].count);
  const outboxBefore = Number((await db.query(`select count(*)::int as count from private.outbox_events where event_type in ('owner.entityCreated','owner.interestCreated') and organization_id='${organization.organizationId}'`)).rows[0].count);

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const ownerX = (await db.query(`select public.create_owner_entity('${organization.organizationId}','Rivera Family Trust','trust','rivera@example.com','+14045550111','owner-x-key-0001') as result`)).rows[0].result;
  const ownerY = (await db.query(`select public.create_owner_entity('${organization.organizationId}','Cardinal Holdings LLC','company',null,null,'owner-y-key-0002') as result`)).rows[0].result;
  assert(ownerX.ownerEntityId && ownerX.entityType === "trust" && ownerX.status === "active" && ownerY.ownerEntityId && ownerY.ownerEntityId !== ownerX.ownerEntityId, "create_owner_entity did not return two distinct active owners.");

  // Idempotent replay: same key and inputs returns the same owner rather than creating a second.
  const ownerXReplay = (await db.query(`select public.create_owner_entity('${organization.organizationId}','Rivera Family Trust','trust','rivera@example.com','+14045550111','owner-x-key-0001') as result`)).rows[0].result;
  assert(ownerXReplay.ownerEntityId === ownerX.ownerEntityId, "create_owner_entity idempotent replay minted a second owner.");

  const interestX = (await db.query(`select public.create_ownership_interest('${organization.organizationId}','${property.propertyId}','${ownerX.ownerEntityId}',0.7,'2031-01-01',null,'interest-x-key-001') as result`)).rows[0].result;
  const interestY = (await db.query(`select public.create_ownership_interest('${organization.organizationId}','${property.propertyId}','${ownerY.ownerEntityId}',0.3,'2031-05-01','2031-12-31','interest-y-key-001') as result`)).rows[0].result;
  assert(Number(interestX.ownershipFraction) === 0.7 && Number(interestY.ownershipFraction) === 0.3 && interestX.ownershipInterestId !== interestY.ownershipInterestId, "create_ownership_interest did not persist the two fractions.");
  const interestReplay = (await db.query(`select public.create_ownership_interest('${organization.organizationId}','${property.propertyId}','${ownerY.ownerEntityId}',0.3,'2031-05-01','2031-12-31','interest-y-key-001') as result`)).rows[0].result;
  assert(interestReplay.ownershipInterestId === interestY.ownershipInterestId, "Interest replay created a new row or rechecked an already committed interval.");

  // The same owner cannot hold two overlapping interests on one property.
  await expectDatabaseError(() => db.query(`select public.create_ownership_interest('${organization.organizationId}','${property.propertyId}','${ownerX.ownerEntityId}',0.2,'2031-06-01',null,'interest-x-overlap-1')`), "OWNERSHIP_INTEREST_OVERLAP");
  // The proposed start fits, but Y starts later within the same interval and raises the total above 100%.
  await expectDatabaseError(() => db.query(`select public.create_ownership_interest('${organization.organizationId}','${property.propertyId}','${ownerEntityA}',0.01,'2031-04-01','2031-05-01','interest-exceeds-total')`), "OWNERSHIP_ALLOCATION_EXCEEDED");
  await expectDatabaseError(() => db.query("select private.lock_authority_write('property_ownership',gen_random_uuid())"), "permission denied");
  // A fraction outside (0,1] is refused before anything is written.
  await expectDatabaseError(() => db.query(`select public.create_ownership_interest('${organization.organizationId}','${property.propertyId}','${ownerY.ownerEntityId}',1.5,'2032-01-01',null,'interest-bad-fraction')`), "INVALID_OWNERSHIP_FRACTION");
  // An interest for an owner in another organization is not found, not silently cross-linked.
  await expectDatabaseError(() => db.query(`select public.create_ownership_interest('${organization.organizationId}','${property.propertyId}','${ownerEntityA === undefined ? "00000000-0000-4000-8000-0000000000ff" : "00000000-0000-4000-8000-0000000000ff"}',0.1,'2033-01-01',null,'interest-missing-owner')`), "OWNER_ENTITY_NOT_FOUND");

  // An operator with no access to the organization cannot create owners in it.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${outsider}'`);
  await expectDatabaseError(() => db.query(`select public.create_owner_entity('${organization.organizationId}','Intruder Co','company',null,null,'outsider-owner-key-1')`), "OWNER_SCOPE_DENIED");

  await db.exec(`reset role`);
  const ownerEntitiesAfter = Number((await db.query(`select count(*)::int as count from public.owner_entities where organization_id='${organization.organizationId}'`)).rows[0].count);
  const interestsAfter = Number((await db.query(`select count(*)::int as count from public.ownership_interests where organization_id='${organization.organizationId}'`)).rows[0].count);
  const entityCreatedAfter = Number((await db.query(`select count(*)::int as count from audit.audit_events where action_code='owner.entityCreated' and organization_id='${organization.organizationId}'`)).rows[0].count);
  const interestCreatedAfter = Number((await db.query(`select count(*)::int as count from audit.audit_events where action_code='owner.interestCreated' and organization_id='${organization.organizationId}'`)).rows[0].count);
  const outboxAfter = Number((await db.query(`select count(*)::int as count from private.outbox_events where event_type in ('owner.entityCreated','owner.interestCreated') and organization_id='${organization.organizationId}'`)).rows[0].count);
  assert(ownerEntitiesAfter - ownerEntitiesBefore === 2, "Exactly two owner entities should have been created (replay and denials created none).");
  assert(interestsAfter - interestsBefore === 2, "Exactly two ownership interests should have been created (overlap, bad fraction and missing owner created none).");
  assert(entityCreatedAfter - entityCreatedBefore === 2 && interestCreatedAfter - interestCreatedBefore === 2 && outboxAfter - outboxBefore === 4, "Owner-setup audit and outbox traces were not written exactly once per creation.");

  await db.exec(`reset role;
    update public.organization_subscriptions set plan_code='starter' where organization_id='${organization.organizationId}';
    set role authenticated; set request.jwt.claim.sub='${admin}';
  `);
  await expectDatabaseError(() => db.query(`select public.get_owner_statement_draft(
    '${organization.organizationId}','${entity.accountingBookId}','${ownerEntityA}','${property.propertyId}',
    '2026-08-01','2026-08-31'
  )`), "OWNER_STATEMENT_PLAN_UNAVAILABLE");
  await expectDatabaseError(() => db.query(`select public.record_owner_remittance(
    '${organization.organizationId}','${ownerEntityA}','${property.propertyId}',
    '${correctedOwnerAStatement.statementSnapshotId}',1000,'USD',current_date,
    'ACH-OWNER-A-PLAN','${remittanceEvidenceDocumentId}','owner-remittance-plan-0001'
  )`), "OWNER_REMITTANCE_PLAN_UNAVAILABLE");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${ownerA}'`);
  const unentitledOwnerStatements = (await db.query("select count(*)::integer as count from reporting.owner_statement_snapshots")).rows[0].count;
  const unentitledOwnerWorkspace = (await db.query("select public.get_owner_statement_workspace() as result")).rows[0].result;
  assert(unentitledOwnerStatements === 0 && unentitledOwnerWorkspace.remittances.length === 0, "A plan without the owner portal entitlement exposed statement or remittance data.");
  await db.exec(`reset role;
    update public.organization_subscriptions set plan_code='growth' where organization_id='${organization.organizationId}';
  `);

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${outsider}'`);
  const outsiderWorkOrders = (await db.query("select count(*)::integer as count from public.work_orders")).rows[0].count;
  const outsiderVendors = (await db.query("select count(*)::integer as count from public.vendors")).rows[0].count;
  const outsiderStatements = (await db.query("select count(*)::integer as count from reporting.owner_statement_snapshots")).rows[0].count;
  const outsiderStatementWorkspace = (await db.query("select public.get_owner_statement_workspace() as result")).rows[0].result;
  assert(outsiderWorkOrders === 0 && outsiderVendors === 0 && outsiderStatements === 0 && outsiderStatementWorkspace.items.length === 0, "Work order, vendor, or owner statement data leaked to an unrelated user.");
  await expectDatabaseError(() => db.query(`select public.transition_work_order('${workOrder.workOrderId}',6,'cancel','Unauthorized cancel.',null,null,null,null,null,'outsider-work-order-cancel-0001')`), "PROPERTY_SCOPE_DENIED");
  await expectDatabaseError(() => db.query(`select public.record_owner_remittance(
    '${organization.organizationId}','${ownerEntityA}','${property.propertyId}',
    '${correctedOwnerAStatement.statementSnapshotId}',1000,'USD',current_date,
    'ACH-OWNER-A-OUTSIDER','${remittanceEvidenceDocumentId}','owner-remittance-outsider-0001'
  )`), "OWNER_REMITTANCE_SCOPE_DENIED");
  await expectDatabaseError(() => db.query(`insert into public.owner_remittance_records(
    organization_id,accounting_book_id,owner_entity_id,property_id,journal_transaction_id,
    evidence_document_id,public_reference,amount_minor,currency_code,paid_on,recorded_by
  ) values (
    '${organization.organizationId}','${entity.accountingBookId}','${ownerEntityA}','${property.propertyId}',
    '${remittance.journalTransactionId}','${remittanceEvidenceDocumentId}','REM-FORGED',1,'USD',current_date,'${outsider}'
  )`), "permission denied");

  await db.exec("reset role");
  const workOrderTraces = (await db.query(`select
    (select count(*)::integer from private.outbox_events where event_type='work_order.created') as created,
    (select count(*)::integer from private.outbox_events where event_type='work_order.assigned') as assigned,
    (select count(*)::integer from private.outbox_events where event_type='owner_approval.requested') as approvals,
    (select count(*)::integer from private.outbox_events where event_type='owner_approval.responded') as approvalresponses,
    (select count(*)::integer from private.outbox_events where event_type='work_order.status_changed') as statuschanges,
      (select count(*)::integer from private.outbox_events where event_type='work_order.completed') as completions,
      (select count(*)::integer from public.owner_approval_decisions) as approvaldecisions,
      (select count(*)::integer from private.outbox_events where event_type='owner_statement.finalized') as statementevents,
      (select count(*)::integer from private.outbox_events where event_type='notification.requested' and aggregate_type='owner_statement_snapshot') as statementnotifications,
      (select count(*)::integer from audit.audit_events where action_code='owner_statement.finalized') as statementaudits,
      (select count(*)::integer from private.outbox_events where event_type='owner_remittance.recorded') as remittanceevents,
      (select count(*)::integer from private.outbox_events where event_type='notification.requested' and aggregate_type='owner_remittance_record') as remittancenotifications,
      (select count(*)::integer from audit.audit_events where action_code='owner_remittance.recorded') as remittanceaudits
  `)).rows[0];
  assert(workOrderTraces.created === 2 && workOrderTraces.assigned === 2 && workOrderTraces.approvals === 1 && workOrderTraces.approvalresponses === 2 && workOrderTraces.statuschanges === 11 && workOrderTraces.completions === 2 && workOrderTraces.approvaldecisions === 2, "Work order audit/outbox trace is incomplete.");
  assert(workOrderTraces.statementevents === 3 && workOrderTraces.statementnotifications === 3 && workOrderTraces.statementaudits === 3, "Owner statement audit, domain-event, or notification trace is incomplete.");
  assert(workOrderTraces.remittanceevents === 1 && workOrderTraces.remittancenotifications === 1 && workOrderTraces.remittanceaudits === 1, "Owner remittance audit, domain-event, or notification trace is incomplete.");
  await expectDatabaseError(() => db.query(`update public.owner_approval_decisions set reason='Changed' where approval_request_id='${approvalA.id}'`), "OWNER_APPROVAL_DECISION_APPEND_ONLY");
  await expectDatabaseError(() => db.query(`update reporting.owner_statement_snapshots set income_minor=1 where id='${ownerAStatement.statementSnapshotId}'`), "OWNER_STATEMENT_APPEND_ONLY");
  await expectDatabaseError(() => db.query(`update public.owner_remittance_records set amount_minor=1 where id='${remittance.remittanceId}'`), "APPEND_ONLY_RECORD");
  await db.exec("reset role");
  await db.exec(`update public.provider_connections set
    status='enabled',capabilities='{"card_payments":"active","us_bank_account_ach_payments":"active"}'::jsonb,
    charges_enabled=true,payouts_enabled=true where id='${providerConnection.providerConnectionId}'`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${resident}'`);
  const residentSummary = (await db.query("select public.get_resident_balance_summary() as result")).rows[0].result;
  assert(residentSummary.items.length === 1 && residentSummary.items[0].balanceMinor === 227500 && residentSummary.items[0].nextDueAmountMinor === 185000, "Resident balance projection did not reflect the reopened receivable.");
  const residentCharges = (await db.query("select count(*)::integer as count from public.charges")).rows[0].count;
  assert(residentCharges === 1, "Resident could not read their own canonical charge.");
  const paymentOptions = (await db.query("select public.get_resident_payment_session_options() as result")).rows[0].result;
  assert(paymentOptions.tenancies.length === 1 && paymentOptions.tenancies[0].availableMethods.includes("card") && paymentOptions.tenancies[0].charges[0].remainingMinor === 185000, "Resident payment options did not expose the payable connected tenancy.");
  const paymentReturnUrl = "https://app.crecy.example/payments/new?payment=return";
  const sessionAllocations = JSON.stringify([{ chargeId: generated.chargeIds[0], amountMinor: 50000 }]);
  await expectDatabaseError(() => db.query(`select public.prepare_resident_payment_session(
    '${activation.tenancyId}',50000,'CAD','${sessionAllocations}'::jsonb,'card','${paymentReturnUrl}','resident-payment-currency-0001'
  )`), "CURRENCY_MISMATCH");
  await expectDatabaseError(() => db.query(`select public.prepare_resident_payment_session(
    '${activation.tenancyId}',50000,'USD','[{"chargeId":"${generated.chargeIds[0]}","amountMinor":25000},{"chargeId":"${generated.chargeIds[0]}","amountMinor":25000}]'::jsonb,'card','${paymentReturnUrl}','resident-payment-duplicate-0001'
  )`), "DUPLICATE_ALLOCATION_CHARGE");
  const paymentPreparation = (await db.query(`select public.prepare_resident_payment_session(
    '${activation.tenancyId}',50000,'USD','${sessionAllocations}'::jsonb,'card','${paymentReturnUrl}','resident-payment-session-0001'
  ) as result`)).rows[0].result;
  assert(paymentPreparation.paymentId && paymentPreparation.paymentAttemptId && paymentPreparation.providerAccountId === "acct_testFinance" && paymentPreparation.providerMethodCode === "card", "Payment session preparation did not return stable connected-account context.");
  const preparedResidentHistory = (await db.query("select public.get_resident_payment_history() as result")).rows[0].result;
  assert(preparedResidentHistory.items.length === 1 && preparedResidentHistory.items[0].paymentId === payment.paymentId, "An uninitiated provider preparation leaked into resident payment history.");
  await expectDatabaseError(() => db.query(`insert into public.payment_attempts(
    organization_id,payment_id,provider_connection_id,method_code,provider_event_account_id,provider_status,allocation_preference,idempotency_key,expires_at
  ) values ('${organization.organizationId}','${paymentPreparation.paymentId}','${providerConnection.providerConnectionId}','card','acct_forged','creating','[]'::jsonb,'forged-attempt',now()+interval '30 minutes')`), "permission denied");
  await db.exec("reset role; set role service_role");
  const paymentSession = (await db.query(`select public.complete_resident_payment_session(
    '${resident}','${organization.organizationId}','${paymentPreparation.paymentId}','${paymentPreparation.paymentAttemptId}',
    '${activation.tenancyId}',50000,'USD','${sessionAllocations}'::jsonb,'card','${paymentReturnUrl}',
    '${providerConnection.providerConnectionId}','acct_testFinance','cs_test_resident0001',null,'open',
    'https://checkout.stripe.com/c/pay/cs_test_resident0001',now()+interval '30 minutes','resident-payment-session-0001'
  ) as result`)).rows[0].result;
  assert(paymentSession.status === "pending" && paymentSession.checkoutUrl.includes("checkout.stripe.com") && paymentSession.paymentId === paymentPreparation.paymentId, "Provider Checkout completion did not persist the pending session.");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${resident}'`);
  const paymentSessionReplay = (await db.query(`select public.prepare_resident_payment_session(
    '${activation.tenancyId}',50000,'USD','${sessionAllocations}'::jsonb,'card','${paymentReturnUrl}','resident-payment-session-0001'
  ) as result`)).rows[0].result;
  assert(paymentSessionReplay.replayResponse.paymentId === paymentSession.paymentId && paymentSessionReplay.replayResponse.status === "pending", "Payment session replay did not return the canonical response.");
  await expectDatabaseError(() => db.query(`select public.prepare_resident_payment_session(
    '${activation.tenancyId}',51000,'USD','[{"chargeId":"${generated.chargeIds[0]}","amountMinor":51000}]'::jsonb,'card','${paymentReturnUrl}','resident-payment-session-0001'
  )`), "IDEMPOTENCY_CONFLICT");
  await expectDatabaseError(() => db.query(`select public.prepare_resident_payment_session(
    '${activation.tenancyId}',185000,'USD','[{"chargeId":"${generated.chargeIds[0]}","amountMinor":185000}]'::jsonb,'card','${paymentReturnUrl}','resident-payment-session-0002'
  )`), "ALLOCATION_EXCEEDS_AVAILABLE");
  const residentAttempts = (await db.query("select count(*)::integer as count from public.payment_attempts")).rows[0].count;
  assert(residentAttempts === 1, "Resident could not read their own provider payment attempt.");

  const providerEventCreatedAt = (await db.query("select now()::text as created_at")).rows[0].created_at;
  const providerMetadata = JSON.stringify({
    organizationId: organization.organizationId,
    paymentId: paymentSession.paymentId,
    paymentAttemptId: paymentPreparation.paymentAttemptId,
    paymentIntentId: "pi_resident0001",
  });
  await db.exec("reset role; set role service_role");
  const processingEvent = (await db.query(`select public.process_stripe_webhook(
    'evt_Processing001','acct_testFinance','${"1".repeat(64)}','payment_intent.processing','${providerEventCreatedAt}',false,
    '${JSON.stringify({ ...JSON.parse(providerMetadata), providerStatus: "processing" })}'::jsonb
  ) as result`)).rows[0].result;
  assert(processingEvent.outcome === "processed" && processingEvent.paymentStatus === "pending", "A delayed Stripe payment did not remain pending while processing.");
  const processingReplay = (await db.query(`select public.process_stripe_webhook(
    'evt_Processing001','acct_testFinance','${"1".repeat(64)}','payment_intent.processing','${providerEventCreatedAt}',false,
    '${JSON.stringify({ ...JSON.parse(providerMetadata), providerStatus: "processing" })}'::jsonb
  ) as result`)).rows[0].result;
  assert(processingReplay.outcome === "duplicate", "A Stripe event replay was not deduplicated.");

  const retryableFailure = (await db.query(`select public.process_stripe_webhook(
    'evt_AttemptFailed001','acct_testFinance','${"2".repeat(64)}','payment_intent.payment_failed','${providerEventCreatedAt}',false,
    '${JSON.stringify({ ...JSON.parse(providerMetadata), providerStatus: "requires_payment_method", failureCode: "card_declined" })}'::jsonb
  ) as result`)).rows[0].result;
  assert(retryableFailure.paymentStatus === "pending" && retryableFailure.attemptStatus === "open", "A retryable Checkout failure closed the canonical payment or released its receivable reservation.");

  const successData = JSON.stringify({
    ...JSON.parse(providerMetadata),
    chargeId: "ch_resident0001",
    amountMinor: 50000,
    currencyCode: "USD",
    providerStatus: "succeeded",
  });
  const successEvent = (await db.query(`select public.process_stripe_webhook(
    'evt_Succeeded001','acct_testFinance','${"3".repeat(64)}','payment_intent.succeeded','${providerEventCreatedAt}',false,
    '${successData}'::jsonb
  ) as result`)).rows[0].result;
  assert(successEvent.outcome === "processed" && successEvent.paymentStatus === "succeeded" && successEvent.journalTransactionId && successEvent.receiptDocumentId, "Authoritative Stripe success did not post the payment atomically.");
  const successReplay = (await db.query(`select public.process_stripe_webhook(
    'evt_Succeeded001','acct_testFinance','${"3".repeat(64)}','payment_intent.succeeded','${providerEventCreatedAt}',false,
    '${successData}'::jsonb
  ) as result`)).rows[0].result;
  assert(successReplay.outcome === "duplicate", "A replayed Stripe success was not idempotent.");

  const lateProcessing = (await db.query(`select public.process_stripe_webhook(
    'evt_LateProcessing001','acct_testFinance','${"4".repeat(64)}','payment_intent.processing','${providerEventCreatedAt}',false,
    '${JSON.stringify({ ...JSON.parse(providerMetadata), providerStatus: "processing" })}'::jsonb
  ) as result`)).rows[0].result;
  const lateFailure = (await db.query(`select public.process_stripe_webhook(
    'evt_LateFailure001','acct_testFinance','${"5".repeat(64)}','payment_intent.payment_failed','${providerEventCreatedAt}',false,
    '${JSON.stringify({ ...JSON.parse(providerMetadata), providerStatus: "requires_payment_method", failureCode: "late_failure" })}'::jsonb
  ) as result`)).rows[0].result;
  assert(lateProcessing.outcome === "ignored" && lateFailure.outcome === "ignored", "Out-of-order Stripe events regressed a succeeded payment.");

  const spoofedAccount = (await db.query(`select public.process_stripe_webhook(
    'evt_SpoofedAccount001','acct_forged','${"6".repeat(64)}','payment_intent.succeeded','${providerEventCreatedAt}',false,
    '${successData}'::jsonb
  ) as result`)).rows[0].result;
  assert(spoofedAccount.errorCode === "PROVIDER_ACCOUNT_MISMATCH", "A signed event for an unknown connected account was not rejected.");

  await db.exec("reset role");
  const providerPosting = (await db.query(`select
    p.status,p.received_at,p.journal_transaction_id,p.receipt_document_id,p.version,
    a.provider_status,a.provider_payment_intent_id,a.provider_charge_id,
    c.status as charge_status,
    (select count(*)::integer from public.payment_allocations pa where pa.payment_id=p.id and pa.reversed_at is null) as allocations,
    (select sum(e.debit_minor)::integer from public.journal_entries e where e.journal_transaction_id=p.journal_transaction_id) as debits,
    (select sum(e.credit_minor)::integer from public.journal_entries e where e.journal_transaction_id=p.journal_transaction_id) as credits,
    (select count(*)::integer from private.provider_webhook_events e where e.provider_account_id='acct_testFinance' and e.provider_event_id in ('evt_Processing001','evt_AttemptFailed001','evt_Succeeded001','evt_LateProcessing001','evt_LateFailure001')) as webhook_events,
    (select count(*)::integer from audit.audit_events ae where ae.resource_id=p.id and ae.action_code='payment.succeeded') as success_audits,
    (select count(*)::integer from private.outbox_events oe where oe.aggregate_id=p.id and oe.event_type='payment.succeeded') as success_events
    from public.payments p
    join public.payment_attempts a on a.payment_id=p.id
    join public.charges c on c.id='${generated.chargeIds[0]}'
    where p.id='${paymentSession.paymentId}'`)).rows[0];
  assert(providerPosting.status === "succeeded" && providerPosting.provider_status === "succeeded" && providerPosting.provider_payment_intent_id === "pi_resident0001" && providerPosting.provider_charge_id === "ch_resident0001" && providerPosting.received_at && providerPosting.journal_transaction_id && providerPosting.receipt_document_id, "Provider success did not bind and finalize all canonical payment references.");
  assert(providerPosting.charge_status === "partially_paid" && providerPosting.allocations === 1, "Provider success did not allocate and update the receivable.");
  assert(providerPosting.debits === 50000 && providerPosting.credits === 50000, "Provider success journal is not balanced.");
  assert(providerPosting.webhook_events === 5 && providerPosting.success_audits === 1 && providerPosting.success_events === 1, "Provider webhook dedupe or success trace is incomplete.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${resident}'`);
  const failedSessionAllocations = JSON.stringify([{ chargeId: generated.chargeIds[0], amountMinor: 10000 }]);
  const failedPreparation = (await db.query(`select public.prepare_resident_payment_session(
    '${activation.tenancyId}',10000,'USD','${failedSessionAllocations}'::jsonb,'card','${paymentReturnUrl}','resident-payment-session-0002'
  ) as result`)).rows[0].result;
  await db.exec("reset role; set role service_role");
  await db.query(`select public.complete_resident_payment_session(
    '${resident}','${organization.organizationId}','${failedPreparation.paymentId}','${failedPreparation.paymentAttemptId}',
    '${activation.tenancyId}',10000,'USD','${failedSessionAllocations}'::jsonb,'card','${paymentReturnUrl}',
    '${providerConnection.providerConnectionId}','acct_testFinance','cs_test_resident0002','pi_resident0002','open',
    'https://checkout.stripe.com/c/pay/cs_test_resident0002',now()+interval '30 minutes','resident-payment-session-0002'
  )`);
  const expiredData = JSON.stringify({
    organizationId: organization.organizationId,
    paymentId: failedPreparation.paymentId,
    paymentAttemptId: failedPreparation.paymentAttemptId,
    paymentIntentId: "pi_resident0002",
    checkoutSessionId: "cs_test_resident0002",
    providerStatus: "expired",
  });
  const expiredEvent = (await db.query(`select public.process_stripe_webhook(
    'evt_CheckoutExpired001','acct_testFinance','${"7".repeat(64)}','checkout.session.expired','${providerEventCreatedAt}',false,
    '${expiredData}'::jsonb
  ) as result`)).rows[0].result;
  assert(expiredEvent.paymentStatus === "failed", "Checkout expiry did not terminally fail and release the pending payment.");
  const lateExpiredProcessing = (await db.query(`select public.process_stripe_webhook(
    'evt_ExpiredLateProcessing001','acct_testFinance','${"9".repeat(64)}','payment_intent.processing','${providerEventCreatedAt}',false,
    '${expiredData}'::jsonb
  ) as result`)).rows[0].result;
  assert(lateExpiredProcessing.outcome === "ignored" && lateExpiredProcessing.paymentStatus === "failed", "An out-of-order processing event resurrected an expired payment.");
  await db.exec("reset role");
  const expiredPosting = (await db.query(`select p.status,p.journal_transaction_id,p.receipt_document_id,a.provider_status,
    (select count(*)::integer from public.payment_allocations pa where pa.payment_id=p.id) as allocations
    from public.payments p join public.payment_attempts a on a.payment_id=p.id where p.id='${failedPreparation.paymentId}'`)).rows[0];
  assert(expiredPosting.status === "failed" && expiredPosting.provider_status === "expired" && !expiredPosting.journal_transaction_id && !expiredPosting.receipt_document_id && expiredPosting.allocations === 0, "A failed provider payment created financial records.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${resident}'`);
  await expectDatabaseError(() => db.query(`select public.process_stripe_webhook(
    'evt_Unauthorized001','acct_testFinance','${"8".repeat(64)}','payment_intent.processing','${providerEventCreatedAt}',false,'{}'::jsonb
  )`), "permission denied");
  await expectDatabaseError(() => db.query("select count(*) from private.provider_webhook_events"), "permission denied");
  await db.exec("reset role");
  const sessionTraces = (await db.query(`select
    (select status from public.payments where id='${paymentSession.paymentId}') as payment_status,
    (select provider_status from public.payment_attempts where id='${paymentPreparation.paymentAttemptId}') as attempt_status,
    (select count(*)::integer from audit.audit_events where resource_id in ('${paymentSession.paymentId}','${paymentPreparation.paymentAttemptId}')) as audits,
    (select count(*)::integer from private.outbox_events where aggregate_id in ('${paymentSession.paymentId}','${paymentPreparation.paymentAttemptId}')) as events
  `)).rows[0];
  assert(sessionTraces.payment_status === "succeeded" && sessionTraces.attempt_status === "succeeded" && sessionTraces.audits === 6 && sessionTraces.events === 7, "Payment session state or audit/outbox trace is incomplete.");

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const initialRefundEligibility = (await db.query(`select public.get_payment_refund_eligibility('${paymentSession.paymentId}') as result`)).rows[0].result;
  assert(initialRefundEligibility.canRefund && initialRefundEligibility.refundableMinor === 50000, "The confirmed provider payment did not expose its refundable balance to finance.");
  const refundRequest = (await db.query(`select public.request_provider_refund(
    '${paymentSession.paymentId}',20000,'Return the resident overpayment','succeeded',2,'provider-refund-request-0001'
  ) as result`)).rows[0].result;
  assert(refundRequest.refundStatus === "requested" && refundRequest.paymentStatus === "succeeded", "The provider refund was not durably reserved before execution.");
  const refundRequestReplay = (await db.query(`select public.request_provider_refund(
    '${paymentSession.paymentId}',20000,'Return the resident overpayment','succeeded',2,'provider-refund-request-0001'
  ) as result`)).rows[0].result;
  assert(refundRequestReplay.refundId === refundRequest.refundId, "Refund request replay created another refund row.");
  await expectDatabaseError(() => db.query(`select public.request_provider_refund(
    '${paymentSession.paymentId}',21000,'Changed retry amount','succeeded',2,'provider-refund-request-0001'
  )`), "IDEMPOTENCY_CONFLICT");
  await expectDatabaseError(() => db.query(`select public.request_provider_refund(
    '${paymentSession.paymentId}',31000,'Would exceed the refundable amount','succeeded',2,'provider-refund-over-0001'
  )`), "PAYMENT_OVERREFUNDED");
  await expectDatabaseError(() => db.query(`select public.request_provider_refund(
    '${payment.paymentId}',1000,'Manual payments use corrections','reversed',4,'manual-provider-refund-0001'
  )`), "MANUAL_PAYMENT_REQUIRES_CORRECTION");
  await expectDatabaseError(() => db.query(`select public.get_provider_refund_context('${refundRequest.refundId}','${admin}')`), "permission denied");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${outsider}'`);
  await expectDatabaseError(() => db.query(`select public.request_provider_refund(
    '${paymentSession.paymentId}',1000,'Unauthorized refund attempt','succeeded',2,'outsider-provider-refund-0001'
  )`), "PROPERTY_SCOPE_DENIED");

  await db.exec("reset role; set role service_role");
  const refundContext = (await db.query(`select public.get_provider_refund_context('${refundRequest.refundId}','${admin}') as result`)).rows[0].result;
  assert(refundContext.providerAccountId === "acct_testFinance" && refundContext.providerChargeId === "ch_resident0001" && refundContext.amountMinor === 20000, "The service-only refund context lost its connected-account scope.");
  const refundProviderCreatedAt = (await db.query("select now()::text as created_at")).rows[0].created_at;
  const pendingRefund = (await db.query(`select public.complete_provider_refund(
    '${refundRequest.refundId}','re_RefundPending001','pending',null,null,'${refundProviderCreatedAt}'
  ) as result`)).rows[0].result;
  assert(pendingRefund.refundStatus === "pending" && pendingRefund.paymentStatus === "succeeded" && !pendingRefund.correctiveJournalTransactionId, "A pending Stripe refund changed financial state prematurely.");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const pendingEligibility = (await db.query(`select public.get_payment_refund_eligibility('${paymentSession.paymentId}') as result`)).rows[0].result;
  assert(pendingEligibility.refundableMinor === 30000, "A pending refund did not reserve its amount against concurrent refunds.");
  await db.exec("reset role; set role service_role");
  const pendingRefundDispute = (await db.query(`select public.process_stripe_dispute_webhook(
    'evt_PendingRefundDispute001','acct_testFinance','${"6".repeat(64)}','charge.dispute.created','${refundProviderCreatedAt}',false,
    '${JSON.stringify({ providerDisputeId: "du_PendingRefund001", paymentIntentId: "pi_resident0001", chargeId: "ch_resident0001", amountMinor: 10000, currencyCode: "USD", providerStatus: "needs_response", reasonCode: "fraudulent" })}'::jsonb
  ) as result`)).rows[0].result;
  assert(pendingRefundDispute.errorCode === "PAYMENT_REFUND_PENDING", "A dispute raced a non-definitive provider refund instead of remaining retryable.");

  const refundWebhookData = JSON.stringify({
    organizationId: organization.organizationId,
    paymentId: paymentSession.paymentId,
    refundId: refundRequest.refundId,
    providerRefundId: "re_RefundPending001",
    chargeId: "ch_resident0001",
    amountMinor: 20000,
    currencyCode: "USD",
    providerStatus: "succeeded",
  });
  await db.exec("reset role; set role service_role");
  const refundWebhook = (await db.query(`select public.process_stripe_refund_webhook(
    'evt_RefundSucceeded001','acct_testFinance','${"a".repeat(64)}','refund.updated','${refundProviderCreatedAt}',false,
    '${refundWebhookData}'::jsonb
  ) as result`)).rows[0].result;
  assert(refundWebhook.outcome === "processed" && refundWebhook.refundStatus === "succeeded" && refundWebhook.paymentStatus === "partially_refunded", "A signed refund webhook did not post the partial refund.");
  const refundWebhookReplay = (await db.query(`select public.process_stripe_refund_webhook(
    'evt_RefundSucceeded001','acct_testFinance','${"a".repeat(64)}','refund.updated','${refundProviderCreatedAt}',false,
    '${refundWebhookData}'::jsonb
  ) as result`)).rows[0].result;
  assert(refundWebhookReplay.outcome === "duplicate", "A replayed refund webhook was not deduplicated.");
  const lateRefundFailure = (await db.query(`select public.process_stripe_refund_webhook(
    'evt_RefundLateFailure001','acct_testFinance','${"b".repeat(64)}','refund.failed','${refundProviderCreatedAt}',false,
    '${JSON.stringify({ ...JSON.parse(refundWebhookData), providerStatus: "failed", failureCode: "late_failure" })}'::jsonb
  ) as result`)).rows[0].result;
  assert(lateRefundFailure.outcome === "ignored" && lateRefundFailure.refundStatus === "succeeded", "An out-of-order refund failure regressed a succeeded refund.");

  await db.exec("reset role");
  const partialRefundPosting = (await db.query(`select p.status,p.version,r.status as refund_status,r.corrective_journal_transaction_id,c.status as charge_status,
    (select coalesce(sum(pa.amount_minor),0)::integer from public.payment_allocations pa where pa.payment_id=p.id and pa.reversed_at is null) as active_allocations,
    (select count(*)::integer from public.payment_allocations pa where pa.payment_id=p.id and pa.reversed_at is not null) as reversed_allocations,
    (select sum(e.debit_minor)::integer from public.journal_entries e where e.journal_transaction_id=r.corrective_journal_transaction_id) as debits,
    (select sum(e.credit_minor)::integer from public.journal_entries e where e.journal_transaction_id=r.corrective_journal_transaction_id) as credits,
    (select count(*)::integer from private.outbox_events o where o.event_type='payment.refunded' and o.payload->>'refundId'=r.id::text) as refund_events
    from public.payments p join public.payment_refunds r on r.payment_id=p.id
    join public.charges c on c.id='${generated.chargeIds[0]}'
    where p.id='${paymentSession.paymentId}' and r.id='${refundRequest.refundId}'`)).rows[0];
  assert(partialRefundPosting.status === "partially_refunded" && partialRefundPosting.version === 3 && partialRefundPosting.refund_status === "succeeded", "Partial refund state did not advance monotonically.");
  assert(partialRefundPosting.active_allocations === 30000 && partialRefundPosting.reversed_allocations === 1 && partialRefundPosting.charge_status === "partially_paid", "Partial refund did not retain allocation history and reopen the correct receivable amount.");
  assert(partialRefundPosting.debits === 20000 && partialRefundPosting.credits === 20000 && partialRefundPosting.refund_events === 1, "Partial refund journal or outbox trace is incomplete.");

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const failedRefundRequest = (await db.query(`select public.request_provider_refund(
    '${paymentSession.paymentId}',5000,'Test a definitive provider decline','partially_refunded',3,'provider-refund-failed-0001'
  ) as result`)).rows[0].result;
  await db.exec("reset role; set role service_role");
  const failedRefund = (await db.query(`select public.complete_provider_refund(
    '${failedRefundRequest.refundId}',null,'failed','declined','Stripe declined the refund',now()
  ) as result`)).rows[0].result;
  assert(failedRefund.refundStatus === "failed" && failedRefund.paymentStatus === "partially_refunded", "A definitive provider failure changed payment financial state.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const afterFailureEligibility = (await db.query(`select public.get_payment_refund_eligibility('${paymentSession.paymentId}') as result`)).rows[0].result;
  assert(afterFailureEligibility.refundableMinor === 30000, "A failed provider refund continued consuming refundable value.");
  const finalRefundRequest = (await db.query(`select public.request_provider_refund(
    '${paymentSession.paymentId}',30000,'Return the remaining provider payment','partially_refunded',3,'provider-refund-final-0001'
  ) as result`)).rows[0].result;
  await db.exec("reset role; set role service_role");
  const finalRefundCreatedAt = (await db.query("select now()::text as created_at")).rows[0].created_at;
  const finalRefund = (await db.query(`select public.complete_provider_refund(
    '${finalRefundRequest.refundId}','re_RefundFinal001','succeeded',null,null,'${finalRefundCreatedAt}'
  ) as result`)).rows[0].result;
  assert(finalRefund.refundStatus === "succeeded" && finalRefund.paymentStatus === "refunded" && finalRefund.correctiveJournalTransactionId, "The final provider refund did not close the payment.");
  const finalRefundReplay = (await db.query(`select public.complete_provider_refund(
    '${finalRefundRequest.refundId}','re_RefundFinal001','succeeded',null,null,'${finalRefundCreatedAt}'
  ) as result`)).rows[0].result;
  assert(finalRefundReplay.correctiveJournalTransactionId === finalRefund.correctiveJournalTransactionId, "Provider refund completion replay created another journal.");

  await db.exec("reset role");
  const finalRefundPosting = (await db.query(`select p.status,p.version,c.status as charge_status,
    (select coalesce(sum(pa.amount_minor),0)::integer from public.payment_allocations pa where pa.payment_id=p.id and pa.reversed_at is null) as active_allocations,
    (select count(*)::integer from public.payment_refunds r where r.payment_id=p.id and r.status='succeeded') as succeeded_refunds,
    (select count(*)::integer from public.payment_refunds r where r.payment_id=p.id and r.status='failed') as failed_refunds,
    (select sum(e.debit_minor)::integer from public.journal_entries e where e.journal_transaction_id='${finalRefund.correctiveJournalTransactionId}') as debits,
    (select sum(e.credit_minor)::integer from public.journal_entries e where e.journal_transaction_id='${finalRefund.correctiveJournalTransactionId}') as credits
    from public.payments p join public.charges c on c.id='${generated.chargeIds[0]}' where p.id='${paymentSession.paymentId}'`)).rows[0];
  assert(finalRefundPosting.status === "refunded" && finalRefundPosting.version === 4 && finalRefundPosting.charge_status === "open" && finalRefundPosting.active_allocations === 0, "Full refund did not reopen the full provider-funded receivable.");
  assert(finalRefundPosting.succeeded_refunds === 2 && finalRefundPosting.failed_refunds === 1 && finalRefundPosting.debits === 30000 && finalRefundPosting.credits === 30000, "Full refund history or corrective journal is incomplete.");

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${resident}'`);
  const disputedAllocations = JSON.stringify([{ chargeId: generated.chargeIds[0], amountMinor: 50000 }]);
  const disputedPreparation = (await db.query(`select public.prepare_resident_payment_session(
    '${activation.tenancyId}',50000,'USD','${disputedAllocations}'::jsonb,'card','${paymentReturnUrl}','resident-dispute-session-0001'
  ) as result`)).rows[0].result;
  await db.exec("reset role; set role service_role");
  await db.query(`select public.complete_resident_payment_session(
    '${resident}','${organization.organizationId}','${disputedPreparation.paymentId}','${disputedPreparation.paymentAttemptId}',
    '${activation.tenancyId}',50000,'USD','${disputedAllocations}'::jsonb,'card','${paymentReturnUrl}',
    '${providerConnection.providerConnectionId}','acct_testFinance','cs_test_dispute0001','pi_dispute0001','open',
    'https://checkout.stripe.com/c/pay/cs_test_dispute0001',now()+interval '30 minutes','resident-dispute-session-0001'
  )`);
  const disputedPaymentCreatedAt = (await db.query("select now()::text as created_at")).rows[0].created_at;
  const disputedPaymentData = JSON.stringify({
    organizationId: organization.organizationId,
    paymentId: disputedPreparation.paymentId,
    paymentAttemptId: disputedPreparation.paymentAttemptId,
    paymentIntentId: "pi_dispute0001",
    chargeId: "ch_dispute0001",
    amountMinor: 50000,
    currencyCode: "USD",
    providerStatus: "succeeded",
  });
  const disputedPaymentSuccess = (await db.query(`select public.process_stripe_webhook(
    'evt_DisputePaymentSuccess001','acct_testFinance','${"c".repeat(64)}','payment_intent.succeeded','${disputedPaymentCreatedAt}',false,
    '${disputedPaymentData}'::jsonb
  ) as result`)).rows[0].result;
  assert(disputedPaymentSuccess.paymentStatus === "succeeded", "The dispute fixture payment was not authoritatively confirmed.");

  const disputeOpenedAt = (await db.query("select now()::text as created_at")).rows[0].created_at;
  const disputeCreatedData = JSON.stringify({
    providerDisputeId: "du_CardDispute001",
    paymentIntentId: "pi_dispute0001",
    chargeId: "ch_dispute0001",
    amountMinor: 20000,
    currencyCode: "USD",
    providerStatus: "needs_response",
    reasonCode: "fraudulent",
    evidenceDueAt: "2026-08-15T00:00:00.000Z",
  });
  const disputeCreated = (await db.query(`select public.process_stripe_dispute_webhook(
    'evt_DisputeCreated001','acct_testFinance','${"d".repeat(64)}','charge.dispute.created','${disputeOpenedAt}',false,
    '${disputeCreatedData}'::jsonb
  ) as result`)).rows[0].result;
  assert(disputeCreated.outcome === "processed" && disputeCreated.disputeKind === "dispute" && disputeCreated.paymentStatus === "disputed" && disputeCreated.reversalJournalTransactionId, "A card dispute did not reopen the receivable exactly once.");
  const disputeReplay = (await db.query(`select public.process_stripe_dispute_webhook(
    'evt_DisputeCreated001','acct_testFinance','${"d".repeat(64)}','charge.dispute.created','${disputeOpenedAt}',false,
    '${disputeCreatedData}'::jsonb
  ) as result`)).rows[0].result;
  assert(disputeReplay.outcome === "duplicate", "A replayed card dispute was not deduplicated.");
  const staleDisputeAt = (await db.query(`select ('${disputeOpenedAt}'::timestamptz-interval '1 second')::text as created_at`)).rows[0].created_at;
  const staleDispute = (await db.query(`select public.process_stripe_dispute_webhook(
    'evt_DisputeStale001','acct_testFinance','${"e".repeat(64)}','charge.dispute.updated','${staleDisputeAt}',false,
    '${JSON.stringify({ ...JSON.parse(disputeCreatedData), providerStatus: "under_review" })}'::jsonb
  ) as result`)).rows[0].result;
  assert(staleDispute.outcome === "ignored" && staleDispute.disputeStatus === "needs_response", "An out-of-order dispute update regressed canonical state.");
  const disputeReviewAt = (await db.query(`select ('${disputeOpenedAt}'::timestamptz+interval '1 second')::text as created_at`)).rows[0].created_at;
  const disputeReview = (await db.query(`select public.process_stripe_dispute_webhook(
    'evt_DisputeReview001','acct_testFinance','${"f".repeat(64)}','charge.dispute.updated','${disputeReviewAt}',false,
    '${JSON.stringify({ ...JSON.parse(disputeCreatedData), providerStatus: "under_review" })}'::jsonb
  ) as result`)).rows[0].result;
  assert(disputeReview.outcome === "processed" && disputeReview.paymentStatus === "disputed" && disputeReview.reversalJournalTransactionId === disputeCreated.reversalJournalTransactionId, "A dispute status update duplicated financial reversal.");
  const disputeWonAt = (await db.query(`select ('${disputeOpenedAt}'::timestamptz+interval '2 seconds')::text as created_at`)).rows[0].created_at;
  const disputeWon = (await db.query(`select public.process_stripe_dispute_webhook(
    'evt_DisputeWon001','acct_testFinance','${"0".repeat(64)}','charge.dispute.closed','${disputeWonAt}',false,
    '${JSON.stringify({ ...JSON.parse(disputeCreatedData), providerStatus: "won" })}'::jsonb
  ) as result`)).rows[0].result;
  assert(disputeWon.outcome === "processed" && disputeWon.paymentStatus === "succeeded" && disputeWon.recoveryJournalTransactionId, "A won dispute did not restore the payment and receivable allocation.");

  await db.exec("reset role");
  const wonDisputePosting = (await db.query(`select p.status,c.status as charge_status,
    (select coalesce(sum(pa.amount_minor),0)::integer from public.payment_allocations pa where pa.payment_id=p.id and pa.reversed_at is null) as active_allocations,
    (select sum(e.debit_minor)::integer from public.journal_entries e where e.journal_transaction_id='${disputeCreated.reversalJournalTransactionId}') as reversal_debits,
    (select sum(e.credit_minor)::integer from public.journal_entries e where e.journal_transaction_id='${disputeCreated.reversalJournalTransactionId}') as reversal_credits,
    (select sum(e.debit_minor)::integer from public.journal_entries e where e.journal_transaction_id='${disputeWon.recoveryJournalTransactionId}') as recovery_debits,
    (select sum(e.credit_minor)::integer from public.journal_entries e where e.journal_transaction_id='${disputeWon.recoveryJournalTransactionId}') as recovery_credits,
    (select sum(da.restored_amount_minor)::integer from public.payment_dispute_allocations da where da.payment_dispute_id='${disputeCreated.disputeId}') as restored_allocations
    from public.payments p join public.charges c on c.id='${generated.chargeIds[0]}' where p.id='${disputedPreparation.paymentId}'`)).rows[0];
  assert(wonDisputePosting.status === "succeeded" && wonDisputePosting.charge_status === "partially_paid" && wonDisputePosting.active_allocations === 50000 && wonDisputePosting.restored_allocations === 20000, "A dispute win did not restore the exact allocation slice.");
  assert(wonDisputePosting.reversal_debits === 20000 && wonDisputePosting.reversal_credits === 20000 && wonDisputePosting.recovery_debits === 20000 && wonDisputePosting.recovery_credits === 20000, "Dispute reversal or recovery journal is not balanced.");

  await db.exec("set role service_role");
  const secondDisputeAt = (await db.query("select now()::text as created_at")).rows[0].created_at;
  const secondDisputeData = JSON.stringify({
    providerDisputeId: "du_CardDispute002",
    paymentIntentId: "pi_dispute0001",
    chargeId: "ch_dispute0001",
    amountMinor: 10000,
    currencyCode: "USD",
    providerStatus: "needs_response",
    reasonCode: "unrecognized",
  });
  const secondDispute = (await db.query(`select public.process_stripe_dispute_webhook(
    'evt_DisputeCreated002','acct_testFinance','${"1".repeat(64)}','charge.dispute.created','${secondDisputeAt}',false,
    '${secondDisputeData}'::jsonb
  ) as result`)).rows[0].result;
  const secondDisputeLostAt = (await db.query(`select ('${secondDisputeAt}'::timestamptz+interval '1 second')::text as created_at`)).rows[0].created_at;
  const secondDisputeLost = (await db.query(`select public.process_stripe_dispute_webhook(
    'evt_DisputeLost002','acct_testFinance','${"2".repeat(64)}','charge.dispute.closed','${secondDisputeLostAt}',false,
    '${JSON.stringify({ ...JSON.parse(secondDisputeData), providerStatus: "lost" })}'::jsonb
  ) as result`)).rows[0].result;
  assert(secondDispute.paymentStatus === "disputed" && secondDisputeLost.paymentStatus === "reversed" && !secondDisputeLost.recoveryJournalTransactionId, "A lost card dispute did not retain its reversal as terminal history.");
  await db.exec("reset role");
  const lostDisputeEvents = (await db.query(`select count(*)::integer as count from private.outbox_events
    where event_type='payment.dispute_resolved' and payload->>'disputeId'='${secondDispute.disputeId}' and payload->>'resolution'='lost'`)).rows[0].count;
  assert(lostDisputeEvents === 1, "A lost dispute did not publish its terminal resolution.");

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${resident}'`);
  const returnedAllocations = JSON.stringify([{ chargeId: generated.chargeIds[0], amountMinor: 25000 }]);
  const returnedPreparation = (await db.query(`select public.prepare_resident_payment_session(
    '${activation.tenancyId}',25000,'USD','${returnedAllocations}'::jsonb,'bank','${paymentReturnUrl}','resident-return-session-0001'
  ) as result`)).rows[0].result;
  assert(returnedPreparation.providerMethodCode === "us_bank_account", "The returned-payment fixture did not use the ACH method.");
  await db.exec("reset role; set role service_role");
  await db.query(`select public.complete_resident_payment_session(
    '${resident}','${organization.organizationId}','${returnedPreparation.paymentId}','${returnedPreparation.paymentAttemptId}',
    '${activation.tenancyId}',25000,'USD','${returnedAllocations}'::jsonb,'bank','${paymentReturnUrl}',
    '${providerConnection.providerConnectionId}','acct_testFinance','cs_test_return0001','pi_return0001','open',
    'https://checkout.stripe.com/c/pay/cs_test_return0001',now()+interval '30 minutes','resident-return-session-0001'
  )`);
  const returnedPaymentCreatedAt = (await db.query("select now()::text as created_at")).rows[0].created_at;
  const returnedPaymentData = JSON.stringify({
    organizationId: organization.organizationId,
    paymentId: returnedPreparation.paymentId,
    paymentAttemptId: returnedPreparation.paymentAttemptId,
    paymentIntentId: "pi_return0001",
    chargeId: "ch_return0001",
    amountMinor: 25000,
    currencyCode: "USD",
    providerStatus: "succeeded",
  });
  await db.query(`select public.process_stripe_webhook(
    'evt_ReturnPaymentSuccess001','acct_testFinance','${"3".repeat(64)}','payment_intent.succeeded','${returnedPaymentCreatedAt}',false,
    '${returnedPaymentData}'::jsonb
  )`);
  const returnEventAt = (await db.query("select now()::text as created_at")).rows[0].created_at;
  const returnData = JSON.stringify({
    providerDisputeId: "du_BankReturn001",
    paymentIntentId: "pi_return0001",
    chargeId: "ch_return0001",
    amountMinor: 25000,
    currencyCode: "USD",
    providerStatus: "lost",
    reasonCode: "insufficient_funds",
  });
  const returnedDebit = (await db.query(`select public.process_stripe_dispute_webhook(
    'evt_BankReturn001','acct_testFinance','${"4".repeat(64)}','charge.dispute.closed','${returnEventAt}',false,
    '${returnData}'::jsonb
  ) as result`)).rows[0].result;
  assert(returnedDebit.outcome === "processed" && returnedDebit.disputeKind === "return" && returnedDebit.paymentStatus === "returned" && returnedDebit.reversalJournalTransactionId, "A post-success ACH return was not classified and reversed as a returned payment.");
  await db.exec("reset role");
  const returnedDebitPosting = (await db.query(`select p.status,
    (select coalesce(sum(pa.amount_minor),0)::integer from public.payment_allocations pa where pa.payment_id=p.id and pa.reversed_at is null) as active_allocations,
    (select sum(e.debit_minor)::integer from public.journal_entries e where e.journal_transaction_id='${returnedDebit.reversalJournalTransactionId}') as debits,
    (select sum(e.credit_minor)::integer from public.journal_entries e where e.journal_transaction_id='${returnedDebit.reversalJournalTransactionId}') as credits,
    (select count(*)::integer from private.outbox_events o where o.event_type='payment.returned' and o.payload->>'disputeId'='${returnedDebit.disputeId}') as return_events
    from public.payments p where p.id='${returnedPreparation.paymentId}'`)).rows[0];
  assert(returnedDebitPosting.status === "returned" && returnedDebitPosting.active_allocations === 0 && returnedDebitPosting.debits === 25000 && returnedDebitPosting.credits === 25000 && returnedDebitPosting.return_events === 1, "Returned debit accounting or outbox trace is incomplete.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${resident}'`);
  const settlementAllocations = JSON.stringify([{ chargeId: generated.chargeIds[0], amountMinor: 5000 }]);
  const settlementPreparation = (await db.query(`select public.prepare_resident_payment_session(
    '${activation.tenancyId}',5000,'USD','${settlementAllocations}'::jsonb,'card','${paymentReturnUrl}','resident-settlement-session-0001'
  ) as result`)).rows[0].result;
  await db.exec("reset role; set role service_role");
  await db.query(`select public.complete_resident_payment_session(
    '${resident}','${organization.organizationId}','${settlementPreparation.paymentId}','${settlementPreparation.paymentAttemptId}',
    '${activation.tenancyId}',5000,'USD','${settlementAllocations}'::jsonb,'card','${paymentReturnUrl}',
    '${providerConnection.providerConnectionId}','acct_testFinance','cs_test_settlement0001','pi_settlement0001','open',
    'https://checkout.stripe.com/c/pay/cs_test_settlement0001',now()+interval '30 minutes','resident-settlement-session-0001'
  )`);
  const settlementPaymentCreatedAt = (await db.query("select now()::text as created_at")).rows[0].created_at;
  const settlementPaymentData = JSON.stringify({
    organizationId: organization.organizationId,
    paymentId: settlementPreparation.paymentId,
    paymentAttemptId: settlementPreparation.paymentAttemptId,
    paymentIntentId: "pi_settlement0001",
    chargeId: "ch_settlement0001",
    amountMinor: 5000,
    currencyCode: "USD",
    providerStatus: "succeeded",
  });
  const settlementPayment = (await db.query(`select public.process_stripe_webhook(
    'evt_SettlementPayment001','acct_testFinance','${"6".repeat(64)}','payment_intent.succeeded','${settlementPaymentCreatedAt}',false,
    '${settlementPaymentData}'::jsonb
  ) as result`)).rows[0].result;
  assert(settlementPayment.paymentStatus === "succeeded", "The settlement fixture payment was not authoritatively confirmed.");

  const settlementReceivedAt = (await db.query(`select ('${settlementPaymentCreatedAt}'::timestamptz+interval '1 second')::text as created_at`)).rows[0].created_at;
  const settlementData = JSON.stringify({
    providerSettlementId: "po_CrecySettlement001",
    providerStatus: "paid",
    amountMinor: 4825,
    currencyCode: "USD",
    automatic: true,
    expectedArrivalDate: "2026-08-04",
    items: [{
      providerBalanceTransactionId: "txn_CrecySettlement001",
      providerSourceId: "ch_settlement0001",
      transactionType: "charge",
      reportingCategory: "charge",
      grossMinor: 5000,
      feeMinor: 175,
      netMinor: 4825,
      currencyCode: "USD",
      providerStatus: "available",
      availableOn: "2026-08-03",
    }],
  });
  const settlement = (await db.query(`select public.process_stripe_settlement_webhook(
    'evt_SettlementPaid001','acct_testFinance','${"7".repeat(64)}','payout.paid','${settlementReceivedAt}',false,
    '${settlementData}'::jsonb
  ) as result`)).rows[0].result;
  assert(settlement.outcome === "processed" && settlement.reconciliationStatus === "reconciled" && settlement.itemCount === 1 && settlement.matchedCount === 1 && settlement.journalTransactionId, "A paid Stripe payout was not imported, matched, and posted exactly once.");
  const settlementReplay = (await db.query(`select public.process_stripe_settlement_webhook(
    'evt_SettlementPaid001','acct_testFinance','${"7".repeat(64)}','payout.paid','${settlementReceivedAt}',false,
    '${settlementData}'::jsonb
  ) as result`)).rows[0].result;
  assert(settlementReplay.outcome === "duplicate", "A replayed payout created another settlement.");

  const mismatchReceivedAt = (await db.query(`select ('${settlementReceivedAt}'::timestamptz+interval '1 second')::text as created_at`)).rows[0].created_at;
  const mismatchData = JSON.stringify({
    providerSettlementId: "po_CrecyMismatch001",
    providerStatus: "paid",
    amountMinor: 4000,
    currencyCode: "USD",
    automatic: true,
    expectedArrivalDate: "2026-08-05",
    items: [{
      providerBalanceTransactionId: "txn_CrecyMismatch001",
      providerSourceId: "ch_unknown0001",
      transactionType: "charge",
      reportingCategory: "charge",
      grossMinor: 5000,
      feeMinor: 500,
      netMinor: 4500,
      currencyCode: "USD",
      providerStatus: "available",
      availableOn: "2026-08-04",
    }],
  });
  const mismatch = (await db.query(`select public.process_stripe_settlement_webhook(
    'evt_SettlementMismatch001','acct_testFinance','${"8".repeat(64)}','payout.paid','${mismatchReceivedAt}',false,
    '${mismatchData}'::jsonb
  ) as result`)).rows[0].result;
  assert(mismatch.reconciliationStatus === "exception" && mismatch.exceptionCount === 2 && !mismatch.journalTransactionId, "A payout mismatch was silently posted or did not create its exception trail.");

  await db.exec("reset role");
  const settlementPosting = (await db.query(`select b.reconciliation_status,p.reconciliation_status as payment_reconciliation,
    (select sum(e.debit_minor)::integer from public.journal_entries e where e.journal_transaction_id=b.journal_transaction_id) as debits,
    (select sum(e.credit_minor)::integer from public.journal_entries e where e.journal_transaction_id=b.journal_transaction_id) as credits,
    (select count(*)::integer from public.reconciliation_matches m where m.settlement_batch_id=b.id) as matches,
    (select count(*)::integer from audit.audit_events a where a.resource_type='settlement_batch' and a.resource_id=b.id and a.action_code='settlement.received') as audits,
    (select count(*)::integer from private.outbox_events o where o.aggregate_type='settlement_batch' and o.aggregate_id=b.id and o.event_type='settlement.received') as events
    from public.settlement_batches b join public.settlement_items i on i.settlement_batch_id=b.id
    join public.payments p on p.id=i.payment_id where b.id='${settlement.settlementId}'`)).rows[0];
  assert(settlementPosting.reconciliation_status === "reconciled" && settlementPosting.payment_reconciliation === "reconciled" && settlementPosting.matches === 1, "Settlement reconciliation did not link the payout item to the payment.");
  assert(settlementPosting.debits === 5000 && settlementPosting.credits === 5000 && settlementPosting.audits === 1 && settlementPosting.events === 1, "Settlement accounting or durable trace is incomplete.");

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const settlementWorkspace = (await db.query(`select public.get_settlement_reconciliation_workspace('${organization.organizationId}') as result`)).rows[0].result;
  assert(settlementWorkspace.batches.length === 2 && settlementWorkspace.exceptions.length === 2 && settlementWorkspace.batches.find((batch) => batch.settlementId === settlement.settlementId)?.matchedCount === 1, "The operator reconciliation workspace is incomplete.");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${resident}'`);
  const residentSettlementRows = (await db.query("select count(*)::integer as count from public.settlement_batches")).rows[0].count;
  // A resident holds no operator membership, so the organization-scoped reconciliation workspace is
  // refused outright; their own payment's sanitized settlement history still works unscoped.
  await expectDatabaseError(
    () => db.query(`select public.get_settlement_reconciliation_workspace('${organization.organizationId}')`),
    "ORGANIZATION_SCOPE_DENIED",
  );
  const residentSettlementWorkspace = { batches: [] };
  const residentSettlementHistory = (await db.query(`select public.get_payment_settlement_history('${settlementPreparation.paymentId}') as result`)).rows[0].result;
  assert(residentSettlementRows === 0 && residentSettlementWorkspace.batches.length === 0 && residentSettlementHistory.settlements.length === 1, "Settlement data leaked to a resident or their sanitized payment history is missing.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${resident}'`);
  const residentDisputeHistory = (await db.query(`select public.get_payment_dispute_history('${disputedPreparation.paymentId}') as result`)).rows[0].result;
  const residentReturnHistory = (await db.query(`select public.get_payment_dispute_history('${returnedPreparation.paymentId}') as result`)).rows[0].result;
  assert(residentDisputeHistory.disputes.length === 2 && residentReturnHistory.disputes.length === 1 && residentReturnHistory.disputes[0].kind === "return", "Sanitized resident return/dispute history is incomplete.");
  await expectDatabaseError(() => db.query("select count(*) from public.payment_disputes"), "permission denied");
  await expectDatabaseError(() => db.query(`select public.process_stripe_dispute_webhook(
    'evt_UnauthorizedDispute001','acct_testFinance','${"5".repeat(64)}','charge.dispute.created','${returnEventAt}',false,'{}'::jsonb
  )`), "permission denied");

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${resident}'`);
  const residentPayments = (await db.query("select public.get_resident_payment_history() as result")).rows[0].result;
  const residentReceipt = (await db.query(`select public.get_payment_receipt('${payment.receiptDocumentId}') as result`)).rows[0].result;
  const residentPaymentDetail = (await db.query(`select public.get_payment_detail('${payment.paymentId}') as result`)).rows[0].result;
  const residentRefunds = (await db.query(`select count(*)::integer as count from public.payment_refunds where payment_id='${payment.paymentId}'`)).rows[0].count;
  const residentProviderRefunds = (await db.query(`select count(*)::integer as count from public.payment_refunds where payment_id='${paymentSession.paymentId}'`)).rows[0].count;
  assert(residentPayments.items.length === 6 && residentPayments.items.find((item) => item.paymentId === payment.paymentId)?.status === "reversed" && residentPayments.items.find((item) => item.paymentId === paymentSession.paymentId)?.status === "refunded" && residentPayments.items.find((item) => item.paymentId === failedPreparation.paymentId)?.status === "failed" && residentPayments.items.find((item) => item.paymentId === disputedPreparation.paymentId)?.status === "reversed" && residentPayments.items.find((item) => item.paymentId === returnedPreparation.paymentId)?.status === "returned" && residentPayments.items.find((item) => item.paymentId === settlementPreparation.paymentId)?.reconciliationStatus === "reconciled" && residentReceipt.paymentId === payment.paymentId && residentPaymentDetail.corrections.length === 3 && !residentPaymentDetail.canCorrect && residentRefunds === 2 && residentProviderRefunds === 3, "Resident payment session, correction history, refund, return, dispute, settlement, or corrected receipt state is unavailable.");
  const retryContext = (await db.query(`select public.get_resident_payment_retry_context('${failedPreparation.paymentId}') as result`)).rows[0].result;
  const failedAttemptHistory = (await db.query(`select public.get_payment_attempt_history('${failedPreparation.paymentId}') as result`)).rows[0].result;
  assert(retryContext.paymentId === failedPreparation.paymentId && retryContext.amountMinor === 10000 && retryContext.method === "card" && retryContext.failureCode === "checkout_session_expired" && retryContext.allocations.length === 1, "The resident retry context did not preserve the failed payment selection.");
  assert(failedAttemptHistory.attempts.length === 1 && failedAttemptHistory.attempts[0].providerStatus === "expired" && failedAttemptHistory.attempts[0].failureCode === "checkout_session_expired" && !JSON.stringify(failedAttemptHistory).includes("pi_resident") && !JSON.stringify(failedAttemptHistory).includes("cs_test"), "The sanitized attempt timeline is incomplete or exposes provider object IDs.");
  const retryPreparation = (await db.query(`select public.prepare_resident_payment_session(
    '${activation.tenancyId}',10000,'USD','${failedSessionAllocations}'::jsonb,'card','${paymentReturnUrl}','resident-payment-session-retry-0001'
  ) as result`)).rows[0].result;
  assert(retryPreparation.paymentId !== failedPreparation.paymentId && retryPreparation.paymentAttemptId !== failedPreparation.paymentAttemptId, "A terminal payment retry reused the failed canonical payment or attempt.");
  await db.exec("reset role");
  const retryTraces = (await db.query(`select
    (select count(*)::integer from audit.audit_events where resource_id='${retryPreparation.paymentId}' and action_code='payment.created') as audits,
    (select count(*)::integer from private.outbox_events where aggregate_id='${retryPreparation.paymentId}' and event_type='payment.created') as events
  `)).rows[0];
  assert(retryTraces.audits === 1 && retryTraces.events === 1, "The new retry attempt is missing its durable audit or outbox trace.");

  const cadEntityId = "f1000000-0000-4000-8000-000000000001";
  const cadBookId = "f2000000-0000-4000-8000-000000000002";
  const cadPropertyId = "f3000000-0000-4000-8000-000000000003";
  const cadUnitId = "f4000000-0000-4000-8000-000000000004";
  const cadMaintenanceId = "f5000000-0000-4000-8000-000000000005";
  const cadWorkOrderId = "f6000000-0000-4000-8000-000000000006";
  const expiredDashboardUser = "f7000000-0000-4000-8000-000000000007";
  await db.exec(`
    reset role;
    insert into auth.users(id) values ('${expiredDashboardUser}');
    insert into public.operating_entities(id,organization_id,legal_name,display_name,country_code,entity_type,status,created_by)
    values ('${cadEntityId}','${organization.organizationId}','Finance Atlas Canada Ltd.','Finance Atlas Canada','CA','company','active','${admin}');
    insert into public.accounting_books(id,organization_id,operating_entity_id,name,functional_currency_code,status,created_by)
    values ('${cadBookId}','${organization.organizationId}','${cadEntityId}','Canada operating book','CAD','open','${admin}');
    insert into public.properties(
      id,organization_id,operating_entity_id,accounting_book_id,country_profile_id,name,property_type,
      country_code,subdivision_code,locality,postal_code,address_line1,time_zone,status,created_by
    ) values (
      '${cadPropertyId}','${organization.organizationId}','${cadEntityId}','${cadBookId}',
      (select id from public.country_profiles where code='CA_NATIONAL'),
      'Harbour House','multifamily','CA','ON','Toronto','M5V 2T6','200 Harbour Street','America/Toronto','active','${admin}'
    );
    insert into public.units(id,organization_id,property_id,unit_code,unit_type)
    values ('${cadUnitId}','${organization.organizationId}','${cadPropertyId}','201','Apartment');
    insert into public.maintenance_requests(
      id,organization_id,property_id,unit_id,public_reference,category,title,description,priority,status
    ) values (
      '${cadMaintenanceId}','${organization.organizationId}','${cadPropertyId}','${cadUnitId}',
      'MR-DASH-CAD-001','electrical','Hallway light outage','The second-floor hallway light is out.','medium','triaged'
    );
    insert into public.work_orders(
      id,organization_id,maintenance_request_id,property_id,unit_id,public_reference,status,scope,created_by
    ) values (
      '${cadWorkOrderId}','${organization.organizationId}','${cadMaintenanceId}','${cadPropertyId}','${cadUnitId}',
      'WO-DASH-CAD-001','draft','Inspect and replace the hallway light fixture.','${admin}'
    );
    insert into public.organization_memberships(organization_id,user_id,role_code,status,starts_at,ends_at)
    values (
      '${organization.organizationId}','${expiredDashboardUser}','property_manager','active',
      now()-interval '2 days',now()-interval '1 day'
    );
    update public.leases
      set end_date=current_date+30
      where id='${activation.leaseId}';
    set role authenticated;
    set request.jwt.claim.sub='${admin}';
  `);

  const commandCenter = (await db.query(`
    select public.get_operator_command_center(
      '${organization.organizationId}',null,null,current_date-29,current_date
    ) as result
  `)).rows[0].result;
  const dashboardPayload = JSON.stringify(commandCenter);
  assert(
    commandCenter.scope.organizationId === organization.organizationId
      && commandCenter.scope.propertyCount === 2
      && commandCenter.filters.properties.length === 2
      && commandCenter.filters.books.length === 2
      && commandCenter.metrics.currency.map((item) => item.currencyCode).join(",") === "CAD,USD"
      && commandCenter.metrics.totalUnits === 2
      && commandCenter.metrics.occupiedUnits === 1
      && commandCenter.metrics.openWorkOrders >= 1
      && commandCenter.metrics.expiringLeases === 1
      && commandCenter.metrics.openReconciliationExceptions === 2
      && commandCenter.propertyPerformance.length === 2
      && commandCenter.attention.length <= 12
      && commandCenter.activity.length <= 20,
    "The operator command center omitted scoped metrics, filters, currency separation, or bounded queues.",
  );
  assert(
    !dashboardPayload.includes("avery@example.com")
      && !dashboardPayload.includes("Avery Morgan household")
      && !dashboardPayload.includes("Kitchen sink is leaking")
      && !dashboardPayload.includes("acct_testFinance")
      && !dashboardPayload.includes("Check received at the office"),
    "The operator command center exposed resident PII, maintenance detail, provider identifiers, or internal payment reasons.",
  );

  const cadCommandCenter = (await db.query(`
    select public.get_operator_command_center(
      '${organization.organizationId}','${cadPropertyId}','${cadBookId}',current_date-29,current_date
    ) as result
  `)).rows[0].result;
  assert(
    cadCommandCenter.scope.propertyCount === 1
      && cadCommandCenter.metrics.currency.length === 1
      && cadCommandCenter.metrics.currency[0].currencyCode === "CAD"
      && cadCommandCenter.metrics.totalUnits === 1
      && cadCommandCenter.metrics.occupiedUnits === 0
      && cadCommandCenter.propertyPerformance[0].propertyId === cadPropertyId,
    "Property/book filters mixed scopes or currencies in the command center.",
  );
  await expectDatabaseError(
    () => db.query(`select public.get_operator_command_center(
      '${organization.organizationId}','${property.propertyId}','${cadBookId}',current_date-29,current_date
    )`),
    "FILTER_COMBINATION_INVALID",
  );

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${scopedCoordinator}'`);
  const scopedCommandCenter = (await db.query(`
    select public.get_operator_command_center(
      '${organization.organizationId}',null,null,current_date-29,current_date
    ) as result
  `)).rows[0].result;
  assert(
    scopedCommandCenter.scope.propertyCount === 1
      && scopedCommandCenter.filters.properties.length === 1
      && scopedCommandCenter.filters.properties[0].propertyId === property.propertyId
      && scopedCommandCenter.domains.maintenance
      && !scopedCommandCenter.domains.finance
      && scopedCommandCenter.metrics.currency.length === 0
      && !JSON.stringify(scopedCommandCenter).includes("Harbour House"),
    "A property-scoped operator saw another property or an unauthorized finance aggregate.",
  );
  await expectDatabaseError(
    () => db.query(`select public.get_operator_command_center('${organization.organizationId}',null,'${cadBookId}',current_date-29,current_date)`),
    "BOOK_FILTER_SCOPE_DENIED",
  );
  await expectDatabaseError(
    () => db.query(`select public.get_operator_command_center('${organization.organizationId}',null,null,current_date,current_date-1)`),
    "INVALID_DATE_RANGE",
  );

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const propertySearch = (await db.query(
    `select public.get_operator_global_search('${organization.organizationId}','Map',24) as result`,
  )).rows[0].result;
  const unitSearch = (await db.query(
    `select public.get_operator_global_search('${organization.organizationId}','101',24) as result`,
  )).rows[0].result;
  const residentSearch = (await db.query(
    `select public.get_operator_global_search('${organization.organizationId}','Avery',24) as result`,
  )).rows[0].result;
  const leaseSearch = (await db.query(
    `select public.get_operator_global_search('${organization.organizationId}','FIN-',24) as result`,
  )).rows[0].result;
  const paymentSearch = (await db.query(
    `select public.get_operator_global_search('${organization.organizationId}','${payment.publicReference}',24) as result`,
  )).rows[0].result;
  const maintenanceSearch = (await db.query(
    `select public.get_operator_global_search('${organization.organizationId}','${maintenance.publicReference}',24) as result`,
  )).rows[0].result;
  const workOrderSearch = (await db.query(
    `select public.get_operator_global_search('${organization.organizationId}','${workOrder.publicReference}',24) as result`,
  )).rows[0].result;
  const documentSearch = (await db.query(
    `select public.get_operator_global_search('${organization.organizationId}','Unit 101',24) as result`,
  )).rows[0].result;
  const ownerSearch = (await db.query(
    `select public.get_operator_global_search('${organization.organizationId}','Finance Atlas Owner',24) as result`,
  )).rows[0].result;
  const emailSearch = (await db.query(
    `select public.get_operator_global_search('${organization.organizationId}','avery@example.com',24) as result`,
  )).rows[0].result;
  const limitedSearch = (await db.query(
    `select public.get_operator_global_search('${organization.organizationId}','Finance',1) as result`,
  )).rows[0].result;
  const searchPayload = JSON.stringify({
    propertySearch,
    unitSearch,
    residentSearch,
    leaseSearch,
    paymentSearch,
    maintenanceSearch,
    workOrderSearch,
    documentSearch,
    ownerSearch,
  });
  assert(
    propertySearch.items.some((item) => item.kind === "property" && item.resourceId === property.propertyId)
      && unitSearch.items.some((item) => item.kind === "unit" && item.resourceId === unit.unitId)
      && residentSearch.items.some((item) => item.kind === "resident" && item.resourceId === activation.tenancyId)
      && leaseSearch.items.some((item) => item.kind === "lease" && item.resourceId === activation.leaseId)
      && paymentSearch.items.some((item) => item.kind === "payment" && item.resourceId === payment.paymentId)
      && maintenanceSearch.items.some((item) => item.kind === "maintenance_request" && item.resourceId === maintenance.maintenanceRequestId)
      && workOrderSearch.items.some((item) => item.kind === "work_order" && item.resourceId === workOrder.workOrderId)
      && documentSearch.items.some((item) => item.kind === "document" && item.resourceId === documentId)
      && ownerSearch.items.filter((item) => item.kind === "owner_entity").length === 2
      && emailSearch.items.length === 0
      && limitedSearch.items.length === 1,
    "Operator global search omitted an authorized resource, searched resident contact data, or exceeded its requested bound.",
  );
  assert(
    !searchPayload.includes("avery@example.com")
      && !searchPayload.includes("Water is dripping")
      && !searchPayload.includes("Call before entering")
      && !searchPayload.includes("Check received at the office")
      && !searchPayload.includes("acct_testFinance"),
    "Operator global search exposed resident contact data, maintenance access/detail, payment reasons, or provider identifiers.",
  );
  await expectDatabaseError(
    () => db.query(`select public.get_operator_global_search('${organization.organizationId}','x',24)`),
    "SEARCH_QUERY_TOO_SHORT",
  );
  await expectDatabaseError(
    () => db.query(`select public.get_operator_global_search('${organization.organizationId}','${"x".repeat(81)}',24)`),
    "SEARCH_QUERY_TOO_LONG",
  );
  await expectDatabaseError(
    () => db.query(`select public.get_operator_global_search('${organization.organizationId}','Map',51)`),
    "SEARCH_LIMIT_OUT_OF_BOUNDS",
  );

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${scopedCoordinator}'`);
  const scopedMaintenanceSearch = (await db.query(
    `select public.get_operator_global_search('${organization.organizationId}','${maintenance.publicReference}',24) as result`,
  )).rows[0].result;
  const scopedPaymentSearch = (await db.query(
    `select public.get_operator_global_search('${organization.organizationId}','${payment.publicReference}',24) as result`,
  )).rows[0].result;
  const scopedOtherPropertySearch = (await db.query(
    `select public.get_operator_global_search('${organization.organizationId}','Harbour',24) as result`,
  )).rows[0].result;
  assert(
    scopedMaintenanceSearch.items.some((item) => item.kind === "maintenance_request")
      && scopedPaymentSearch.items.length === 0
      && scopedOtherPropertySearch.items.length === 0,
    "Property-scoped global search crossed a property or domain permission boundary.",
  );

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${expiredDashboardUser}'`);
  await expectDatabaseError(
    () => db.query(`select public.get_operator_command_center('${organization.organizationId}',null,null,current_date-29,current_date)`),
    "OPERATOR_ORGANIZATION_DENIED",
  );
  await expectDatabaseError(
    () => db.query(`select public.get_operator_global_search('${organization.organizationId}','Map',24)`),
    "ORGANIZATION_SCOPE_DENIED",
  );
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${outsider}'`);
  await expectDatabaseError(
    () => db.query(`select public.get_operator_command_center('${organization.organizationId}',null,null,current_date-29,current_date)`),
    "OPERATOR_ORGANIZATION_DENIED",
  );
  await expectDatabaseError(
    () => db.query(`select public.get_operator_global_search('${organization.organizationId}','Map',24)`),
    "ORGANIZATION_SCOPE_DENIED",
  );
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${resident}'`);
  await expectDatabaseError(
    () => db.query(`select public.get_operator_global_search('${organization.organizationId}','Map',24)`),
    "ORGANIZATION_SCOPE_DENIED",
  );

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${resident}'`);
  await expectDatabaseError(() => db.query(`select public.generate_recurring_charges('2026-08-31',null,'unauthorized-worker')`), "permission denied");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${outsider}'`);
  const outsiderSummary = (await db.query("select public.get_resident_balance_summary() as result")).rows[0].result;
  const outsiderCharges = (await db.query("select count(*)::integer as count from public.charges")).rows[0].count;
  const outsiderPayments = (await db.query("select count(*)::integer as count from public.payments")).rows[0].count;
  const outsiderAttempts = (await db.query("select count(*)::integer as count from public.payment_attempts")).rows[0].count;
  const outsiderRefunds = (await db.query("select count(*)::integer as count from public.payment_refunds")).rows[0].count;
  const outsiderSettlements = (await db.query("select count(*)::integer as count from public.settlement_batches")).rows[0].count;
  await expectDatabaseError(() => db.query(`select public.get_payment_dispute_history('${disputedPreparation.paymentId}')`), "PAYMENT_NOT_FOUND");
  await expectDatabaseError(() => db.query(`select public.get_payment_attempt_history('${failedPreparation.paymentId}')`), "PAYMENT_NOT_FOUND");
  await expectDatabaseError(() => db.query(`select public.get_resident_payment_retry_context('${failedPreparation.paymentId}')`), "PAYMENT_NOT_RETRYABLE");
  await expectDatabaseError(() => db.query(`select public.record_manual_payment('${organization.organizationId}','${activation.tenancyId}','cash',1000,'USD','${receivedAt}','Unauthorized cash','${evidenceDocumentId}','[{"chargeId":"${generated.chargeIds[0]}","amountMinor":1000}]'::jsonb,null,'outsider-manual-payment')`), "PROPERTY_SCOPE_DENIED");
  await expectDatabaseError(() => db.query(`select public.reverse_or_correct_payment('${payment.paymentId}','metadata_correction','Unauthorized correction','reversed',4,null,'{"manualReason":"Forged change"}'::jsonb,'outsider-payment-correction')`), "PROPERTY_SCOPE_DENIED");
  await expectDatabaseError(() => db.query(`select public.get_payment_receipt('${payment.receiptDocumentId}')`), "RECEIPT_NOT_FOUND");
  await expectDatabaseError(() => db.query(`select public.prepare_resident_payment_session(
    '${activation.tenancyId}',1000,'USD','[{"chargeId":"${generated.chargeIds[0]}","amountMinor":1000}]'::jsonb,'card','${paymentReturnUrl}','outsider-payment-session-0001'
  )`), "TENANCY_SCOPE_DENIED");
  assert(outsiderSummary.items.length === 0 && outsiderCharges === 0 && outsiderPayments === 0 && outsiderAttempts === 0 && outsiderRefunds === 0 && outsiderSettlements === 0, "Resident finance or settlement data leaked to an unrelated user.");

  // Maintenance cost posting to the ledger (phase_6_maintenance_cost). workOrder is closed,
  // highCostWorkOrder is canceled by this point.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${outsider}'`);
  await expectDatabaseError(() => db.query(`select public.record_work_order_cost('${organization.organizationId}','${workOrder.workOrderId}',32000,'USD','Sink parts and labor','work-order-cost-denied-0001')`), "PROPERTY_SCOPE_DENIED");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const costGuardRequest = (await db.query(`select public.submit_maintenance_request('${activation.tenancyId}','plumbing','Cost guard request','A maintenance request used to test cost-before-completion.',null,null,'[]'::jsonb,array[]::uuid[],'work-order-cost-guard-req-0001') as result`)).rows[0].result;
  const costGuardWorkOrder = (await db.query(`select public.create_and_assign_work_order('${organization.organizationId}','${costGuardRequest.maintenanceRequestId}','${vendor.vendorId}','Guard scope for a not-yet-completed work order.',null,null,null,null,false,null,'work-order-cost-guard-wo-0001') as result`)).rows[0].result;
  await expectDatabaseError(() => db.query(`select public.record_work_order_cost('${organization.organizationId}','${costGuardWorkOrder.workOrderId}',10000,'USD','Not done yet','work-order-cost-notdone-0001')`), "WORK_ORDER_NOT_COMPLETED");
  await expectDatabaseError(() => db.query(`select public.record_work_order_cost('${organization.organizationId}','${workOrder.workOrderId}',32000,'CAD','Wrong currency','work-order-cost-currency-0001')`), "WORK_ORDER_COST_CURRENCY_MISMATCH");
  const workOrderCost = (await db.query(`select public.record_work_order_cost('${organization.organizationId}','${workOrder.workOrderId}',32000,'USD','Sink parts and labor','work-order-cost-0001') as result`)).rows[0].result;
  assert(workOrderCost.journalTransactionId && workOrderCost.amountMinor === 32000 && workOrderCost.currencyCode === "USD", "Work-order cost posting did not return its canonical journal.");
  const workOrderCostReplay = (await db.query(`select public.record_work_order_cost('${organization.organizationId}','${workOrder.workOrderId}',32000,'USD','Sink parts and labor','work-order-cost-0001') as result`)).rows[0].result;
  assert(workOrderCostReplay.journalTransactionId === workOrderCost.journalTransactionId, "Work-order cost replay did not return the canonical journal.");
  await expectDatabaseError(() => db.query(`select public.record_work_order_cost('${organization.organizationId}','${workOrder.workOrderId}',32000,'USD','Sink parts and labor','work-order-cost-again-0002')`), "WORK_ORDER_COST_ALREADY_POSTED");
  await db.exec("reset role");
  const costPosting = (await db.query(`select
    sum(e.debit_minor)::integer as debits, sum(e.credit_minor)::integer as credits,
    count(*) filter (where la.account_class='expense' and la.account_code='6200' and e.debit_minor>0 and e.property_id='${property.propertyId}')::integer as expense_legs,
    count(*) filter (where la.account_class='liability' and la.account_code='2000' and e.credit_minor>0)::integer as payable_legs,
    t.transaction_type
    from public.journal_transactions t
    join public.journal_entries e on e.journal_transaction_id=t.id
    join public.ledger_accounts la on la.id=e.ledger_account_id
    where t.id='${workOrderCost.journalTransactionId}' group by t.transaction_type`)).rows[0];
  assert(costPosting.debits === 32000 && costPosting.credits === 32000 && costPosting.expense_legs === 1 && costPosting.payable_legs === 1 && costPosting.transaction_type === "maintenance_cost", "Work-order cost journal is not a balanced expense/payable posting carrying the property.");
  await expectDatabaseError(() => db.query(`update public.journal_transactions set metadata='{}'::jsonb where id='${workOrderCost.journalTransactionId}'`), "APPEND_ONLY_RECORD");
  const costTraces = (await db.query(`select
    (select count(*)::integer from private.outbox_events where event_type='work_order.cost_posted') as events,
    (select count(*)::integer from audit.audit_events where action_code='work_order.cost_posted') as audits
  `)).rows[0];
  assert(costTraces.events === 1 && costTraces.audits === 1, "Work-order cost audit/outbox trace is incomplete.");
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const maintenanceAfterCost = (await db.query(`select public.get_operator_maintenance_workspace('${organization.organizationId}') as result`)).rows[0].result;
  const costedItem = maintenanceAfterCost.items.find((item) => item.workOrder && item.workOrder.workOrderId === workOrder.workOrderId);
  assert(costedItem && costedItem.workOrder.cost && costedItem.workOrder.cost.amountMinor === 32000 && costedItem.workOrder.cost.currencyCode === "USD", "Operator workspace did not surface the posted work-order cost.");

  // Relationship-user invitation and activation (phase_8_relationship_invitations).
  const invitedResidentPerson = "e5000000-0000-4000-8000-000000000051";
  const invitedResidentUser = "e5000000-0000-4000-8000-000000000052";
  const invitedOwnerUser = "e5000000-0000-4000-8000-000000000053";
  const invitedOwnerEntity = "e5000000-0000-4000-8000-000000000054";
  const residentEmail = "invited.resident@example.com";
  const ownerEmail = "invited.owner@example.com";
  const residentTokenHash = "1".repeat(64);
  const residentTokenHashTwo = "2".repeat(64);
  const ownerTokenHash = "3".repeat(64);
  const ownerTokenHashTwo = "4".repeat(64);
  await db.exec(`reset role;
    insert into auth.users(id,email) values ('${invitedResidentUser}','${residentEmail}'),('${invitedOwnerUser}','${ownerEmail}');
    insert into public.people(id,organization_id,first_name,last_name,email)
    values ('${invitedResidentPerson}','${organization.organizationId}','Riley','Invited','${residentEmail}');
    insert into public.household_members(organization_id,household_id,person_id,is_primary_contact,is_financially_responsible)
    values ('${organization.organizationId}','${activation.householdId}','${invitedResidentPerson}',false,false);
    insert into public.owner_entities(id,organization_id,display_name,entity_type,email)
    values ('${invitedOwnerEntity}','${organization.organizationId}','Invited Owner LLC','company','${ownerEmail}');
    insert into public.ownership_interests(id,organization_id,property_id,owner_entity_id,ownership_fraction,effective_from)
    values ('e5000000-0000-4000-8000-000000000055','${organization.organizationId}','${property.propertyId}','${invitedOwnerEntity}',0.0001,'2026-01-01');
    set role authenticated; set request.jwt.claim.sub='${admin}';
  `);

  await expectDatabaseError(() => db.query(`select public.invite_relationship_user('${organization.organizationId}','${invitedResidentUser}','resident_person','${invitedResidentPerson}','${residentEmail}','en-US','crecy_owner','${residentTokenHash}','${residentTokenHash.slice(0, 10)}','relationship-invite-surface')`), "REDIRECT_SURFACE_MISMATCH");
  await expectDatabaseError(() => db.query(`select public.invite_relationship_user('${organization.organizationId}','${invitedResidentUser}','resident_person','${invitedResidentPerson}','wrong.email@example.com','en-US','crecy_living','${residentTokenHash}','${residentTokenHash.slice(0, 10)}','relationship-invite-email')`), "EMAIL_RELATIONSHIP_MISMATCH");
  await expectDatabaseError(() => db.query(`select public.invite_relationship_user('${organization.organizationId}','${invitedOwnerUser}','resident_person','${invitedResidentPerson}','${residentEmail}','en-US','crecy_living','${residentTokenHash}','${residentTokenHash.slice(0, 10)}','relationship-invite-usermismatch')`), "INVITED_USER_EMAIL_MISMATCH");

  const residentInvite = (await db.query(`select public.invite_relationship_user('${organization.organizationId}','${invitedResidentUser}','resident_person','${invitedResidentPerson}','${residentEmail}','en-US','crecy_living','${residentTokenHash}','${residentTokenHash.slice(0, 10)}','relationship-invite-resident-0001') as result`)).rows[0].result;
  assert(residentInvite.invitationId && residentInvite.status === "invited" && residentInvite.deliveryStatus === "queued" && residentInvite.relationshipType === "resident_person" && residentInvite.redirectSurface === "crecy_living", "Resident invitation did not return its canonical queued invitation.");
  const residentInviteReplay = (await db.query(`select public.invite_relationship_user('${organization.organizationId}','${invitedResidentUser}','resident_person','${invitedResidentPerson}','${residentEmail}','en-US','crecy_living','${residentTokenHash}','${residentTokenHash.slice(0, 10)}','relationship-invite-resident-0001') as result`)).rows[0].result;
  assert(residentInviteReplay.invitationId === residentInvite.invitationId && residentInviteReplay.idempotentReplay === true, "Resident invitation replay did not return the canonical invitation.");
  await db.exec("reset role");
  const invitedRelRow = (await db.query(`select status from public.user_relationships where user_id='${invitedResidentUser}' and relationship_type='resident_person' and relationship_id='${invitedResidentPerson}'`)).rows[0];
  assert(invitedRelRow.status === "invited", "The invited resident relationship row was not created in the invited state.");

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${outsider}'`);
  await expectDatabaseError(() => db.query(`select public.invite_relationship_user('${organization.organizationId}','${invitedResidentUser}','resident_person','${invitedResidentPerson}','${residentEmail}','en-US','crecy_living','${residentTokenHashTwo}','${residentTokenHashTwo.slice(0, 10)}','relationship-invite-denied')`), "PROPERTY_SCOPE_DENIED");
  await expectDatabaseError(() => db.query(`select public.accept_relationship_invitation('${residentTokenHash}')`), "INVITATION_RECIPIENT_MISMATCH");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const residentReinvite = (await db.query(`select public.invite_relationship_user('${organization.organizationId}','${invitedResidentUser}','resident_person','${invitedResidentPerson}','${residentEmail}','en-US','crecy_living','${residentTokenHashTwo}','${residentTokenHashTwo.slice(0, 10)}','relationship-invite-resident-0002') as result`)).rows[0].result;
  assert(residentReinvite.invitationId !== residentInvite.invitationId, "Re-invitation did not mint a fresh invitation.");
  await db.exec("reset role");
  const pendingResidentInvites = (await db.query(`select count(*)::integer as count from public.invitations where relationship_id='${invitedResidentPerson}' and status='pending'`)).rows[0].count;
  const supersededResidentInvites = (await db.query(`select count(*)::integer as count from public.invitations where id='${residentInvite.invitationId}' and status='superseded'`)).rows[0].count;
  assert(pendingResidentInvites === 1 && supersededResidentInvites === 1, "Re-invitation did not supersede the prior pending token.");

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${invitedResidentUser}'`);
  await expectDatabaseError(() => db.query(`select public.accept_relationship_invitation('${residentTokenHash}')`), "INVITATION_NOT_PENDING");
  const residentAccept = (await db.query(`select public.accept_relationship_invitation('${residentTokenHashTwo}') as result`)).rows[0].result;
  assert(residentAccept.status === "active" && residentAccept.relationshipType === "resident_person" && residentAccept.redirectSurface === "crecy_living", "Resident acceptance did not activate the relationship.");
  const residentAcceptReplay = (await db.query(`select public.accept_relationship_invitation('${residentTokenHashTwo}') as result`)).rows[0].result;
  assert(residentAcceptReplay.status === "active", "Resident acceptance replay was not idempotent.");
  await db.exec("reset role");
  const activeRelRow = (await db.query(`select status from public.user_relationships where user_id='${invitedResidentUser}' and relationship_type='resident_person' and relationship_id='${invitedResidentPerson}'`)).rows[0];
  assert(activeRelRow.status === "active", "The resident relationship row was not activated on acceptance.");

  // Owner path, including an expiry-then-recovery cycle.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const ownerInvite = (await db.query(`select public.invite_relationship_user('${organization.organizationId}','${invitedOwnerUser}','owner_entity','${invitedOwnerEntity}','${ownerEmail}','en-US','crecy_owner','${ownerTokenHash}','${ownerTokenHash.slice(0, 10)}','relationship-invite-owner-0001') as result`)).rows[0].result;
  assert(ownerInvite.relationshipType === "owner_entity" && ownerInvite.redirectSurface === "crecy_owner" && ownerInvite.status === "invited", "Owner invitation did not return its canonical queued invitation.");
  await db.exec(`reset role; update public.invitations set created_at=now()-interval '80 hours',expires_at=now()-interval '8 hours' where id='${ownerInvite.invitationId}'; set role authenticated; set request.jwt.claim.sub='${invitedOwnerUser}'`);
  await expectDatabaseError(() => db.query(`select public.accept_relationship_invitation('${ownerTokenHash}')`), "INVITATION_EXPIRED");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const ownerReinvite = (await db.query(`select public.invite_relationship_user('${organization.organizationId}','${invitedOwnerUser}','owner_entity','${invitedOwnerEntity}','${ownerEmail}','en-US','crecy_owner','${ownerTokenHashTwo}','${ownerTokenHashTwo.slice(0, 10)}','relationship-invite-owner-0002') as result`)).rows[0].result;
  assert(ownerReinvite.invitationId !== ownerInvite.invitationId, "Owner re-invitation did not mint a fresh invitation.");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${invitedOwnerUser}'`);
  const ownerAccept = (await db.query(`select public.accept_relationship_invitation('${ownerTokenHashTwo}') as result`)).rows[0].result;
  assert(ownerAccept.status === "active" && ownerAccept.relationshipType === "owner_entity", "Owner acceptance did not activate the relationship.");

  await db.exec("reset role");
  const relationshipInviteTraces = (await db.query(`select
    (select count(*)::integer from private.outbox_events where event_type='relationship.invited') as invited,
    (select count(*)::integer from private.outbox_events where event_type='relationship.activated') as activated,
    (select count(*)::integer from private.outbox_events where event_type='notification.requested' and payload->>'recipientRelationship' in ('resident_person','owner_entity')) as notified,
    (select count(*)::integer from private.notification_jobs where template_code in ('resident_invitation','owner_invitation')) as jobs,
    (select count(*)::integer from audit.audit_events where action_code='relationship.invited') as invite_audits,
    (select count(*)::integer from audit.audit_events where action_code='relationship.activated') as activate_audits
  `)).rows[0];
  assert(relationshipInviteTraces.invited === 4 && relationshipInviteTraces.activated === 2 && relationshipInviteTraces.notified === 4 && relationshipInviteTraces.jobs === 4 && relationshipInviteTraces.invite_audits === 4 && relationshipInviteTraces.activate_audits === 2, "Relationship invitation audit/outbox/notification trace is incomplete.");

  // ── Invitation activation token reaches the email (phase_8_invitation_activation_token) ──────────
  // Every invitation notification linked to a bare /invitations/accept, and that page answers "The
  // invitation link is incomplete." The command only ever sees the token HASH — correctly, since
  // public.invitations stores a hash — so the caller passes the raw token and it is stamped onto the
  // QUEUED job for the worker to build the URL from, then scrubbed once the job is terminal, exactly
  // as deliver_document treats a secure-link token.
  // Replayed against the resident's existing pending invitation rather than minting a new one: an
  // accepted relationship cannot be re-invited, a fresh owner has no ownership interest to be scoped
  // by, and another staff seat exceeds the plan. The inner command short-circuits on the matching
  // idempotency key and returns the stored response, so nothing new is created and no trace count
  // moves — while the wrapper still does the one thing under test: stamp the token on the queued job.
  const activationRaw = "raw-activation-token_ABC-123";
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const tokenInvite = (await db.query(`select public.invite_relationship_user('${organization.organizationId}','${invitedResidentUser}','resident_person','${invitedResidentPerson}','${residentEmail}','en-US','crecy_living','${residentTokenHashTwo}','${residentTokenHashTwo.slice(0, 10)}','relationship-invite-resident-0002','${activationRaw}') as result`)).rows[0].result;
  assert(tokenInvite.invitationId === residentReinvite.invitationId, "The token overload did not replay the existing invitation idempotently.");
  await db.exec("reset role");
  const tokenJob = (await db.query(`select id::text as id, payload->>'invitationToken' as token from private.notification_jobs where idempotency_key='relationship-invitation:${tokenInvite.invitationId}'`)).rows[0];
  assert(tokenJob && tokenJob.token === activationRaw, "The activation token did not reach the invitation notification payload.");

  await db.query(`update private.notification_jobs set status='sent' where id='${tokenJob.id}'`);
  const scrubbedJob = (await db.query(`select (payload->'invitationToken') is null as scrubbed from private.notification_jobs where id='${tokenJob.id}'`)).rows[0];
  assert(scrubbedJob.scrubbed === true, "A terminal notification job kept the plaintext activation token.");

  // ── One email, one credential, one honest terminal state (phase_8_invitation_email_delivery) ────
  // The invitation used to queue a Crecy job AND have Supabase Auth send its own magic link, then mark
  // the queued job `sent` because signInWithOtp returned success. The auth credential now rides inside
  // the Crecy job instead, so there is exactly one email — and exactly one more credential that must
  // never outlive the send.
  const authTokenHash = "hashedtokenabc0123456789abcdef";
  await db.exec("reset role");
  await db.query(`update private.notification_jobs set status='queued' where id='${tokenJob.id}'`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  // The operator-callable overload takes a BOOLEAN, never a credential. It says "one is coming", which
  // holds the job back so the service-role attach below cannot lose a race with the worker.
  const enrichedInvite = (await db.query(`select public.invite_relationship_user('${organization.organizationId}','${invitedResidentUser}','resident_person','${invitedResidentPerson}','${residentEmail}','en-US','crecy_living','${residentTokenHashTwo}','${residentTokenHashTwo.slice(0, 10)}','relationship-invite-resident-0002','${activationRaw}',true) as result`)).rows[0].result;
  assert(enrichedInvite.invitationId === tokenInvite.invitationId, "The enriched overload did not replay the existing invitation idempotently.");

  // Deferred means genuinely unclaimable: `claim_notification_jobs` gates on `available_at <= now()`.
  await db.exec("reset role");
  const deferred = (await db.query(`select available_at > now() as held from private.notification_jobs where id='${tokenJob.id}'`)).rows[0];
  assert(deferred.held === true, "A deferred invitation job was claimable before its credential was attached.");

  // The flag the worker fails closed on. Without it the two-minute hold is merely a delay before the
  // dead-end email goes out anyway, which is the defect this whole slice exists to remove.
  const requiresCredential = (await db.query(`select payload->>'authTokenRequired' as required from private.notification_jobs where id='${tokenJob.id}'`)).rows[0];
  assert(
    requiresCredential.required === 'true',
    "A deferred invitation job was not marked as requiring an auth credential, so the worker could send it without one.",
  );

  // An operator must NOT be able to attach the credential. This is the whole boundary: the invite
  // commands run as the operator because they check that operator's permissions, and this one runs only
  // as the deployment, because what it writes signs somebody in.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  await expectDatabaseError(
    () => db.query(`select public.attach_invitation_auth_token('${organization.organizationId}','relationship','${tokenInvite.invitationId}','${residentEmail}','${authTokenHash}')`),
    "permission denied",
  );

  await db.exec("reset role; set role service_role");
  const attached = (await db.query(`select public.attach_invitation_auth_token('${organization.organizationId}','relationship','${tokenInvite.invitationId}','${residentEmail}','${authTokenHash}') as result`)).rows[0].result;
  assert(attached.attached === true, "The service-role attach did not reach the queued invitation job.");

  // A hash that could not possibly be redeemed is refused rather than stored and mailed.
  for (const hostileHash of ["short", "a".repeat(513), "has spaces in it 012345", "with.a.dot0123456789"]) {
    await expectDatabaseError(
      () => db.query(`select public.attach_invitation_auth_token('${organization.organizationId}','relationship','${tokenInvite.invitationId}','${residentEmail}','${hostileHash}')`),
      "INVALID_AUTH_TOKEN_HASH",
    );
  }

  // Every dimension the attach is bound on, driven one at a time. A credential that can be written
  // across a tenant, onto a different template, or into a job addressed to somebody else is a working
  // session delivered to the wrong inbox — the recipient binding is the one that matters most.
  await db.exec("reset role; set role service_role");
  const substitutions = {
    "another organization": ["00000000-0000-4000-8000-0000000000ff", "relationship", tokenInvite.invitationId, residentEmail],
    "the wrong invitation kind (and so the wrong template)": [organization.organizationId, "staff", tokenInvite.invitationId, residentEmail],
    "a different recipient address": [organization.organizationId, "relationship", tokenInvite.invitationId, "someone.else@example.com"],
  };
  for (const [label, args] of Object.entries(substitutions)) {
    const argsSql = [...args, authTokenHash].map((value) => `'${value}'`).join(",");
    const outcome = (await db.query(`select public.attach_invitation_auth_token(${argsSql}) as result`)).rows[0].result;
    assert(outcome.attached === false, `The credential was attachable using ${label}.`);
  }

  // Case-insensitively bound, because an address is. A correct recipient in different case must still
  // match, or a legitimate invitation silently loses its credential.
  await db.exec("reset role");
  await db.query(`update private.notification_jobs set payload = payload - 'authTokenHash' where id='${tokenJob.id}'`);
  await db.exec("set role service_role");
  const mixedCase = (await db.query(`select public.attach_invitation_auth_token('${organization.organizationId}','relationship','${tokenInvite.invitationId}','${residentEmail.toUpperCase()}','${authTokenHash}') as result`)).rows[0].result;
  assert(mixedCase.attached === true, "A correct recipient address in a different case was rejected.");

  await db.exec("reset role");
  const enrichedJob = (await db.query(`select
    payload->>'organizationName' as organization_name,
    payload->>'authTokenHash' as auth_hash,
    payload->>'invitationToken' as token,
    available_at <= now() as released
    from private.notification_jobs where id='${tokenJob.id}'`)).rows[0];
  assert(enrichedJob.released === true, "Attaching the credential did not release the deferred job.");
  // The literal fixture name, not a field off the command response: this asserts the real
  // organizations row reached the payload, which is the whole point. Before this migration the key was
  // absent and every invitation read "your home" instead of naming who was inviting.
  assert(
    enrichedJob.organization_name === "Finance Atlas",
    `The invitation payload did not name the organization (got ${enrichedJob.organization_name}).`,
  );
  assert(enrichedJob.auth_hash === authTokenHash, "The auth token hash did not reach the invitation notification payload.");

  // `failed` is RETRYABLE, so the credential must survive it — the worker rebuilds the same message on
  // the next attempt. Scrubbing here would turn one transient relay error into an invitation that can
  // never be delivered.
  await db.query(`update private.notification_jobs set status='failed' where id='${tokenJob.id}'`);
  const retryableJob = (await db.query(`select payload->>'authTokenHash' as auth_hash, payload->>'invitationToken' as token from private.notification_jobs where id='${tokenJob.id}'`)).rows[0];
  assert(
    retryableJob.auth_hash === authTokenHash && retryableJob.token === activationRaw,
    "A retryable failure scrubbed the credential the retry still needs.",
  );

  // Every terminal state, not just the happy one. A dead letter and a cancellation are exactly the rows
  // most likely to sit in the table forever, which is precisely why a live credential must not be in
  // them.
  for (const terminalState of ["sent", "dead_letter", "canceled"]) {
    await db.query(`update private.notification_jobs set status='queued' where id='${tokenJob.id}'`);
    await db.query(`update private.notification_jobs set payload = payload || jsonb_build_object('invitationToken','${activationRaw}','authTokenHash','${authTokenHash}') where id='${tokenJob.id}'`);
    await db.query(`update private.notification_jobs set status='${terminalState}' where id='${tokenJob.id}'`);
    const scrubbed = (await db.query(`select
      (payload->'authTokenHash') is null as auth_scrubbed,
      (payload->'invitationToken') is null as token_scrubbed
      from private.notification_jobs where id='${tokenJob.id}'`)).rows[0];
    assert(
      scrubbed.auth_scrubbed === true && scrubbed.token_scrubbed === true,
      `A '${terminalState}' notification job kept a live authentication credential.`,
    );
  }

  // The operator can see whether the invitation EMAIL left, not merely that an invitation exists. A
  // pending invitation whose mail dead-lettered will never be accepted and is otherwise
  // indistinguishable from one sitting unread in an inbox.
  await db.exec("reset role");
  for (const [jobStatus, expectedState] of [
    ["queued", "queued"],
    ["processing", "sending"],
    ["sent", "sent"],
    ["failed", "retrying"],
    ["dead_letter", "undeliverable"],
    ["canceled", "canceled"],
  ]) {
    await db.query(`update private.notification_jobs set status='${jobStatus}' where idempotency_key='staff-invitation:${leasingInvite.invitationId}'`);
    await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'; set request.jwt.claim.aal='aal2'`);
    const workspace = (await db.query(`select public.get_staff_management_workspace('${organization.organizationId}') as result`)).rows[0].result;
    const projected = workspace.invitations.find((row) => row.invitationId === leasingInvite.invitationId);
    assert(
      projected && projected.deliveryState === expectedState,
      `A '${jobStatus}' invitation job reported delivery state '${projected && projected.deliveryState}' instead of '${expectedState}'.`,
    );
    // The relay's own diagnostics must not ride along into a browser projection.
    assert(
      !JSON.stringify(projected).includes("last_error") && !JSON.stringify(projected).includes("lastError"),
      "The invitation projection leaked the relay's error detail to the operator surface.",
    );
    await db.exec("reset role");
  }

  // ── Recovery after an attachment failure ───────────────────────────────────────────────────────
  // Failing closed is only half a design. The route answers 503 and tells the operator to invite the
  // person again — but `invite_staff_member` has already committed an `invited` membership and rejects
  // a second invitation for that user with MEMBERSHIP_ALREADY_EXISTS, and the form mints a fresh
  // idempotency key every submit, so it is not an idempotent replay either. Without the unwind the
  // instruction is impossible to follow, which is the failure this proves is gone.
  const strandedUser = "ca000000-0000-4000-8000-0000000000f1";
  // The suite has consumed this plan's staff seats by now, and the scenario needs two spare: one for
  // the invitation that strands and one for the recovery. The seat accounting is not what is under
  // test here — that it is RELEASED by the unwind is, and that is asserted below.
  await db.exec(`reset role;
    insert into auth.users(id,email) values ('${strandedUser}','stranded@finance-atlas.example');
    update public.plan_entitlements set limit_value = limit_value + 2
      where feature_code='core.staff' and limit_value is not null;
    set role authenticated; set request.jwt.claim.sub='${admin}'; set request.jwt.claim.aal='aal2';
  `);
  const strandedInvite = (await db.query(`select public.invite_staff_member(
    '${organization.organizationId}','${strandedUser}','stranded@finance-atlas.example','leasing_agent',
    array['${property.propertyId}'::uuid],now()+interval '1 day',null,false,'en-US','${"c1".repeat(32)}','c1c1c1c1c1',
    null,'staff-invite-stranded-0001',null,true
  ) as result`)).rows[0].result;

  // The retry the 503 asks for, BEFORE the unwind: the schema rejects it. This is the assertion that
  // would have caught the impossible instruction.
  await expectDatabaseError(
    () => db.query(`select public.invite_staff_member(
      '${organization.organizationId}','${strandedUser}','stranded@finance-atlas.example','leasing_agent',
      array['${property.propertyId}'::uuid],'2026-07-24T12:00:00Z',null,false,'en-US','${"d2".repeat(32)}','d2d2d2d2d2',
      null,'staff-invite-stranded-0002',null,true
    )`),
    "MEMBERSHIP_ALREADY_EXISTS",
  );

  // The unwind is service-role only, and a browser caller may not withdraw a membership by naming an id.
  await expectDatabaseError(
    () => db.query(`select public.abandon_unsent_staff_invitation('${organization.organizationId}','${strandedInvite.invitationId}')`),
    "permission denied",
  );

  await db.exec("reset role; set role service_role");
  const abandoned = (await db.query(`select public.abandon_unsent_staff_invitation('${organization.organizationId}','${strandedInvite.invitationId}') as result`)).rows[0].result;
  assert(abandoned.abandoned === true, "The stranded invitation could not be abandoned.");
  // Idempotent: the route calls this on its own failure path and may be retried.
  const abandonedAgain = (await db.query(`select public.abandon_unsent_staff_invitation('${organization.organizationId}','${strandedInvite.invitationId}') as result`)).rows[0].result;
  assert(abandonedAgain.abandoned === false, "Abandoning an already-abandoned invitation was not a no-op.");

  await db.exec("reset role");
  const unwound = (await db.query(`select
    (select status from public.invitations where id='${strandedInvite.invitationId}') as invitation_status,
    (select status::text from public.organization_memberships where user_id='${strandedUser}' and organization_id='${organization.organizationId}') as membership_status,
    (select status from private.notification_jobs where idempotency_key='staff-invitation:${strandedInvite.invitationId}') as job_status,
    (select count(*)::integer from audit.audit_events where action_code='membership.invitationAbandoned') as audit_rows
  `)).rows[0];
  assert(unwound.invitation_status === 'revoked', `The stranded invitation was left ${unwound.invitation_status}.`);
  assert(unwound.membership_status === 'revoked', `The stranded membership was left ${unwound.membership_status}.`);
  // The job must never send: it is canceled, and cancellation is also a terminal state the scrub covers.
  assert(unwound.job_status === 'canceled', `The stranded job was left ${unwound.job_status}.`);
  assert(unwound.audit_rows >= 1, "Abandoning an invitation wrote no audit history.");

  // The seat is genuinely released. `revoked` is the one terminal membership state the duplicate guard
  // and the seat count both ignore, which is exactly why the unwind uses it.
  const seatFreed = (await db.query(`select count(*)::integer as seats
    from public.organization_memberships m
    where m.organization_id='${organization.organizationId}'
      and m.user_id='${strandedUser}'
      and m.status in ('invited','active','suspended')
      and (m.ends_at is null or m.ends_at>now())`)).rows[0];
  assert(seatFreed.seats === 0, "Abandoning the invitation did not release the staff seat it had counted.");

  // And now the recovery the operator is actually told to perform SUCCEEDS.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'; set request.jwt.claim.aal='aal2'`);
  const recovered = (await db.query(`select public.invite_staff_member(
    '${organization.organizationId}','${strandedUser}','stranded@finance-atlas.example','leasing_agent',
    array['${property.propertyId}'::uuid],'2026-07-24T12:00:00Z',null,false,'en-US','${"e3".repeat(32)}','e3e3e3e3e3',
    null,'staff-invite-stranded-0003',null,true
  ) as result`)).rows[0].result;
  assert(
    recovered.invitationId && recovered.invitationId !== strandedInvite.invitationId,
    "The recovery invitation did not produce a new invitation record.",
  );

  // An invitation whose email ALREADY LEFT must not be abandonable: the recipient may hold a working
  // link, and withdrawing the membership under them is a worse bug than the one this repairs.
  await db.exec("reset role");
  await db.query(`update private.notification_jobs set status='sent' where idempotency_key='staff-invitation:${recovered.invitationId}'`);
  await db.exec("set role service_role");
  await expectDatabaseError(
    () => db.query(`select public.abandon_unsent_staff_invitation('${organization.organizationId}','${recovered.invitationId}')`),
    "INVITATION_ALREADY_DELIVERING",
  );
  await db.exec(`reset role;
    update public.plan_entitlements set limit_value = limit_value - 2
      where feature_code='core.staff' and limit_value is not null;
  `);

  // The relationship delivery projection the resident and owner directories read. It is a definer
  // function granted to `authenticated`, so it is an authorization boundary and has to be DRIVEN, not
  // merely defined — a hand-written permission gate that nothing ever executes is a gate nobody has
  // ever seen work. This one was shipped untested and its first execution found the projection empty.
  //
  // The invitation is put back to `pending` first: by this point the suite has accepted it, and only a
  // pending invitation is a question the directory is still asking.
  await db.exec("reset role");
  await db.query(`update public.invitations set status='pending', accepted_at=null where id='${tokenInvite.invitationId}'`);
  await db.query(`update private.notification_jobs set status='dead_letter' where id='${tokenJob.id}'`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'; set request.jwt.claim.aal='aal2'`);
  const relationshipDelivery = (await db.query(`select public.list_relationship_invitation_delivery('${organization.organizationId}') as result`)).rows[0].result;
  const residentRow = relationshipDelivery.find((row) => row.relationshipId === invitedResidentPerson);
  assert(
    residentRow && residentRow.deliveryState === 'undeliverable',
    `The relationship delivery projection did not report the dead-lettered invitation (got ${JSON.stringify(relationshipDelivery)}).`,
  );
  // Sanitized: the relay's own error text must not ride along to a browser projection.
  assert(
    !JSON.stringify(relationshipDelivery).includes("last_error") && !JSON.stringify(relationshipDelivery).includes("lastError"),
    "The relationship delivery projection leaked the relay's error detail.",
  );

  // A caller outside the organization gets nothing, even though the function is definer and the row
  // exists. This is the predicate that stops one tenant reading another's invitation pipeline.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${outsider}'`);
  await expectDatabaseError(
    () => db.query(`select public.list_relationship_invitation_delivery('${organization.organizationId}')`),
    "ORGANIZATION_SCOPE_DENIED",
  );

  // And neither does a PROPERTY-SCOPED member, even though their role carries `resident.manage`.
  // `scopedMessenger` is an active leasing agent confined to one property. `has_org_permission` would
  // have said yes and handed them relationship ids for residents at every other property in the
  // organization — the directory this feeds is property-scoped by RLS, and this projection must not be
  // the one surface that is not. `has_unscoped_org_permission` is what makes it fail closed.
  //
  // They get an EMPTY projection rather than an error: they are entitled to the directory, so raising
  // would put a permission failure in the log on every page load of a screen they may legitimately
  // use. A non-member is refused; a scoped member is told there is nothing.
  //
  // A fresh actor rather than one from earlier coverage: the suite ends several memberships as it goes,
  // and an expired member is refused for the wrong reason, which would make this assertion pass while
  // proving nothing about scoping.
  const scopedInviteReader = "d7000000-0000-4000-8000-0000000000a1";
  const scopedInviteMembership = "d7000000-0000-4000-8000-0000000000a2";
  await db.exec(`reset role;
    insert into auth.users(id) values ('${scopedInviteReader}');
    insert into public.organization_memberships(id,organization_id,user_id,role_code,status,starts_at)
    values ('${scopedInviteMembership}','${organization.organizationId}','${scopedInviteReader}','leasing_agent','active',now()-interval '1 day');
    insert into public.membership_property_scopes(organization_id,membership_id,property_id)
    values ('${organization.organizationId}','${scopedInviteMembership}','${property.propertyId}');
  `);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${scopedInviteReader}'`);
  const scopedProjection = (await db.query(`select public.list_relationship_invitation_delivery('${organization.organizationId}') as result`)).rows[0].result;
  assert(
    Array.isArray(scopedProjection) && scopedProjection.length === 0,
    `A property-scoped member received an organization-wide invitation projection (got ${JSON.stringify(scopedProjection)}).`,
  );

  await db.exec("reset role");
  await db.query(`update public.invitations set status='accepted', accepted_at=now() where id='${tokenInvite.invitationId}'`);
  await db.query(`update private.notification_jobs set status='queued' where id='${tokenJob.id}'`);

  // The credential never reaches the trace tables. An audit row and an outbox row outlive the queue on
  // purpose, so a copy there would be the durable leak the scrub exists to prevent.
  const credentialLeak = (await db.query(`select
    (select count(*)::integer from audit.audit_events where after_data::text like '%${activationRaw}%' or before_data::text like '%${activationRaw}%' or after_data::text like '%' || '${authTokenHash}' || '%') as audit_rows,
    (select count(*)::integer from private.outbox_events where payload::text like '%${activationRaw}%' or payload::text like '%' || '${authTokenHash}' || '%') as outbox_rows
  `)).rows[0];
  assert(
    credentialLeak.audit_rows === 0 && credentialLeak.outbox_rows === 0,
    "An invitation credential was written to the audit or outbox trace.",
  );

  // The token overload is granted to `authenticated`, so PostgREST hands any signed-in caller straight
  // to it. A real token is a base64url HMAC digest — 43 characters of [A-Za-z0-9_-] — so anything
  // outside those bounds is either a bug or someone stuffing private.notification_jobs by hand.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const rejectedTokens = { oversized: "a".repeat(201), tooShort: "short", illegalCharset: "has spaces and ; semicolons" };
  for (const [label, candidate] of Object.entries(rejectedTokens)) {
    await expectDatabaseError(
      () => db.query(`select public.invite_relationship_user('${organization.organizationId}','${invitedResidentUser}','resident_person','${invitedResidentPerson}','${residentEmail}','en-US','crecy_living','${residentTokenHashTwo}','${residentTokenHashTwo.slice(0, 10)}','relationship-invite-resident-0002','${candidate}') as result`),
      "INVALID_ACTIVATION_TOKEN",
    );
    void label;
  }
  await db.exec("reset role");

  // Reconciliation-exception resolution (phase_5_reconciliation_resolution). The po_CrecyMismatch001
  // batch left two open exceptions above; drive resolve/waive/escalate against them.
  await db.exec("reset role");
  const mismatchExceptions = (await db.query(`select id,exception_type,status from public.reconciliation_exceptions
    where settlement_batch_id='${mismatch.settlementId}' order by exception_type,id`)).rows;
  assert(mismatchExceptions.length === 2 && mismatchExceptions.every((row) => row.status === "open"), "Expected two open reconciliation exceptions on the mismatch batch.");
  const exceptionA = mismatchExceptions[0].id;
  const exceptionB = mismatchExceptions[1].id;

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${outsider}'`);
  await expectDatabaseError(() => db.query(`select public.resolve_reconciliation_exception('${organization.organizationId}','${exceptionA}','resolved','Matched to the corrected payout total.','recon-denied-000001')`), "FINANCE_SCOPE_DENIED");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  await expectDatabaseError(() => db.query(`select public.resolve_reconciliation_exception('${organization.organizationId}','${exceptionA}','dismissed','x','recon-badres-000001')`), "INVALID_RESOLUTION");
  await expectDatabaseError(() => db.query(`select public.resolve_reconciliation_exception('${organization.organizationId}','${exceptionA}','resolved',null,'recon-noev-0000001')`), "RESOLUTION_EVIDENCE_REQUIRED");
  await expectDatabaseError(() => db.query(`select public.resolve_reconciliation_exception('${organization.organizationId}','${"0".repeat(8)}-0000-4000-8000-000000009999','resolved','No such exception here.','recon-nf-00000001')`), "RECONCILIATION_EXCEPTION_NOT_FOUND");

  const escalation = (await db.query(`select public.resolve_reconciliation_exception('${organization.organizationId}','${exceptionA}','escalated','Needs finance-lead review before closing.','recon-escalate-0001') as result`)).rows[0].result;
  assert(escalation.status === "escalated" && escalation.batchCleared === false, "Escalation did not keep the exception open on the batch.");
  await expectDatabaseError(() => db.query(`select public.resolve_reconciliation_exception('${organization.organizationId}','${exceptionA}','escalated','Escalating again.','recon-escalate-0002')`), "EXCEPTION_ALREADY_ESCALATED");
  await db.exec("reset role");
  const escalatedRow = (await db.query(`select status,resolved_at,resolved_by from public.reconciliation_exceptions where id='${exceptionA}'`)).rows[0];
  assert(escalatedRow.status === "escalated" && escalatedRow.resolved_at === null && escalatedRow.resolved_by === null, "Escalated exception must not carry a resolver.");
  const batchAfterEscalate = (await db.query(`select reconciliation_status from public.settlement_batches where id='${mismatch.settlementId}'`)).rows[0].reconciliation_status;
  assert(batchAfterEscalate === "exception", "Batch left its exception state while an escalated exception remained.");

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  // Close the OTHER exception (B) while A is still escalated. The batch must NOT clear, because an
  // unresolved escalated exception still blocks it — this is what makes the 'escalated' arm of the
  // batch-clear predicate load-bearing (a settlement mismatch cannot be silently closed). If the
  // predicate were mutated to only ('open'), this assertion would flip and catch it.
  const waivedB = (await db.query(`select public.resolve_reconciliation_exception('${organization.organizationId}','${exceptionB}','waived','Immaterial rounding difference; waived per policy.','recon-waiveB-00001') as result`)).rows[0].result;
  assert(waivedB.status === "waived" && waivedB.batchCleared === false, "Closing the open exception wrongly cleared the batch while an escalated exception was still its sole blocker.");
  await db.exec("reset role");
  const batchWithEscalatedBlocker = (await db.query(`select reconciliation_status from public.settlement_batches where id='${mismatch.settlementId}'`)).rows[0].reconciliation_status;
  assert(batchWithEscalatedBlocker === "exception", "Batch left its exception state while an escalated exception was still its sole blocker.");
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  await expectDatabaseError(() => db.query(`select public.resolve_reconciliation_exception('${organization.organizationId}','${exceptionB}','resolved','Trying to re-close a closed exception.','recon-reclose-0001')`), "EXCEPTION_ALREADY_RESOLVED");
  // Now resolve the previously-escalated A: it is the last blocker, so the batch clears.
  const resolvedA = (await db.query(`select public.resolve_reconciliation_exception('${organization.organizationId}','${exceptionA}','resolved','Confirmed the payout total against the bank record.','recon-resolveA-0001') as result`)).rows[0].result;
  assert(resolvedA.status === "resolved" && resolvedA.resolvedAt && resolvedA.batchCleared === true, "Resolving the last (previously escalated) exception did not clear the batch.");
  const resolvedAReplay = (await db.query(`select public.resolve_reconciliation_exception('${organization.organizationId}','${exceptionA}','resolved','Confirmed the payout total against the bank record.','recon-resolveA-0001') as result`)).rows[0].result;
  assert(resolvedAReplay.reconciliationExceptionId === resolvedA.reconciliationExceptionId && resolvedAReplay.status === "resolved", "Resolve replay did not return the stored response.");

  await db.exec("reset role");
  const resolvedRows = (await db.query(`select status,resolved_by,resolution_evidence from public.reconciliation_exceptions where id in ('${exceptionA}','${exceptionB}') order by status`)).rows;
  assert(resolvedRows[0].status === "resolved" && resolvedRows[0].resolved_by === admin && resolvedRows[1].status === "waived" && resolvedRows[1].resolved_by === admin, "Resolved/waived exceptions must carry the resolver and status.");
  const clearedBatch = (await db.query(`select reconciliation_status from public.settlement_batches where id='${mismatch.settlementId}'`)).rows[0].reconciliation_status;
  assert(clearedBatch === "unreconciled", "Batch did not return to unreconciled after all its exceptions were closed.");
  const resolutionTraces = (await db.query(`select
    (select count(*)::integer from private.outbox_events where event_type='reconciliation.exception_resolved' and aggregate_id in ('${exceptionA}','${exceptionB}')) as resolved_events,
    (select count(*)::integer from private.outbox_events where event_type='reconciliation.exception_escalated' and aggregate_id='${exceptionA}') as escalated_events,
    (select count(*)::integer from audit.audit_events where action_code='reconciliation.exception_resolved' and resource_id in ('${exceptionA}','${exceptionB}')) as resolved_audits,
    (select count(*)::integer from audit.audit_events where action_code='reconciliation.exception_escalated' and resource_id='${exceptionA}') as escalated_audits
  `)).rows[0];
  assert(resolutionTraces.resolved_events === 2 && resolutionTraces.escalated_events === 1 && resolutionTraces.resolved_audits === 2 && resolutionTraces.escalated_audits === 1, "Reconciliation-resolution audit/outbox trace is incomplete.");
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const workspaceAfterResolution = (await db.query(`select public.get_settlement_reconciliation_workspace('${organization.organizationId}') as result`)).rows[0].result;
  assert(!workspaceAfterResolution.exceptions.some((row) => row.settlementId === mismatch.settlementId), "Resolved/waived exceptions still appear on the operator reconciliation queue.");

  // Receivable write-off (phase_4_receivable_write_off). Generate two fresh rent charges (the schedule
  // advanced to 2026-09-30, then 2026-10-31); partially pay September so its write-off posts the
  // REMAINING not the face amount, then write off BOTH in one call to exercise multi-charge aggregation.
  await db.exec(`reset role; set role service_role`);
  const writeOffGenSep = (await db.query(`select public.generate_recurring_charges('2026-09-30',array['${activation.chargeScheduleId}'::uuid],'finance-writeoff-gen-0001') as result`)).rows[0].result;
  assert(writeOffGenSep.generatedCount === 1 && writeOffGenSep.chargeIds.length === 1, "Fresh September write-off charge was not generated.");
  const writeOffCharge = writeOffGenSep.chargeIds[0];
  const writeOffGenOct = (await db.query(`select public.generate_recurring_charges('2026-10-31',array['${activation.chargeScheduleId}'::uuid],'finance-writeoff-gen-0002') as result`)).rows[0].result;
  assert(writeOffGenOct.generatedCount === 1 && writeOffGenOct.chargeIds.length === 1, "Fresh October write-off charge was not generated.");
  const writeOffChargeOct = writeOffGenOct.chargeIds[0];
  // Partially pay the fresh charge so the write-off must post the REMAINING (185000-60000), not the
  // charge face amount — this is what proves the remaining computation rather than a full-amount post.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  await db.query(`select public.record_manual_payment('${organization.organizationId}','${activation.tenancyId}','cash',60000,'USD','${receivedAt}','Partial payment before write-off','${evidenceDocumentId}','[{"chargeId":"${writeOffCharge}","amountMinor":60000}]'::jsonb,null,'writeoff-partial-pay-0001')`);
  await db.exec("reset role");
  const balanceBefore = (await db.query(`select coalesce(sum(e.debit_minor-e.credit_minor),0)::integer as balance
    from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id
    where e.tenancy_id='${activation.tenancyId}' and a.account_code='1100'`)).rows[0].balance;

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${outsider}'`);
  await expectDatabaseError(() => db.query(`select public.write_off_receivable('${organization.organizationId}','${activation.tenancyId}',array['${writeOffCharge}']::uuid[],'Tenant is unreachable and the balance is uncollectible.','writeoff-denied-000001')`), "PROPERTY_SCOPE_DENIED");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  await expectDatabaseError(() => db.query(`select public.write_off_receivable('${organization.organizationId}','${"0".repeat(8)}-0000-4000-8000-000000008888',array['${writeOffCharge}']::uuid[],'No such tenancy.','writeoff-notenancy-01')`), "TENANCY_NOT_FOUND");
  await expectDatabaseError(() => db.query(`select public.write_off_receivable('${organization.organizationId}','${activation.tenancyId}',array['${writeOffCharge}']::uuid[],'  ','writeoff-noreason-0001')`), "INVALID_WRITE_OFF_REASON");
  await expectDatabaseError(() => db.query(`select public.write_off_receivable('${organization.organizationId}','${activation.tenancyId}',array[]::uuid[],'Empty charge set.','writeoff-nocharge-0001')`), "INVALID_WRITE_OFF_CHARGES");
  await expectDatabaseError(() => db.query(`select public.write_off_receivable('${organization.organizationId}','${activation.tenancyId}',array['${"0".repeat(8)}-0000-4000-8000-000000007777']::uuid[],'That charge does not belong here.','writeoff-badcharge-01')`), "WRITE_OFF_CHARGE_NOT_AVAILABLE");
  // A set mixing a writable charge with an unavailable one is rejected wholesale (the count check).
  await expectDatabaseError(() => db.query(`select public.write_off_receivable('${organization.organizationId}','${activation.tenancyId}',array['${writeOffCharge}','${"0".repeat(8)}-0000-4000-8000-000000007777']::uuid[],'Mixed valid and invalid charges.','writeoff-mixed-000001')`), "WRITE_OFF_CHARGE_NOT_AVAILABLE");

  // Write off BOTH charges in one call: 125000 (September remaining after the partial payment) + 185000
  // (October in full) = 310000, proving both the remaining computation and multi-charge aggregation.
  const writeOff = (await db.query(`select public.write_off_receivable('${organization.organizationId}','${activation.tenancyId}',array['${writeOffCharge}','${writeOffChargeOct}']::uuid[],'Tenant moved out; the remaining rent is uncollectible.','writeoff-0001') as result`)).rows[0].result;
  assert(writeOff.writtenOffMinor === 310000 && writeOff.chargeCount === 2 && writeOff.journalTransactionId && writeOff.currencyCode === "USD", "Multi-charge write-off did not aggregate the two charges' remaining balances (125000 September + 185000 October).");
  const writeOffReplay = (await db.query(`select public.write_off_receivable('${organization.organizationId}','${activation.tenancyId}',array['${writeOffCharge}','${writeOffChargeOct}']::uuid[],'Tenant moved out; the remaining rent is uncollectible.','writeoff-0001') as result`)).rows[0].result;
  assert(writeOffReplay.journalTransactionId === writeOff.journalTransactionId, "Write-off replay did not return the canonical journal.");
  await expectDatabaseError(() => db.query(`select public.write_off_receivable('${organization.organizationId}','${activation.tenancyId}',array['${writeOffCharge}']::uuid[],'Attempting to write off an already-written-off charge.','writeoff-again-00001')`), "WRITE_OFF_CHARGE_NOT_AVAILABLE");

  await db.exec("reset role");
  const writeOffPosting = (await db.query(`select
    (select sum(e.debit_minor)::integer from public.journal_entries e where e.journal_transaction_id='${writeOff.journalTransactionId}') as debits,
    (select sum(e.credit_minor)::integer from public.journal_entries e where e.journal_transaction_id='${writeOff.journalTransactionId}') as credits,
    (select count(*)::integer from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id
      where e.journal_transaction_id='${writeOff.journalTransactionId}' and a.account_code='6300' and a.account_class='expense' and e.debit_minor>0 and e.property_id='${property.propertyId}') as expense_legs,
    (select count(*)::integer from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id
      where e.journal_transaction_id='${writeOff.journalTransactionId}' and a.account_code='1100' and e.credit_minor>0 and e.tenancy_id='${activation.tenancyId}') as ar_legs,
    (select t.transaction_type from public.journal_transactions t where t.id='${writeOff.journalTransactionId}') as transaction_type,
    (select count(*)::integer from public.charges c where c.id in ('${writeOffCharge}','${writeOffChargeOct}') and c.status='written_off' and c.voided_by_transaction_id='${writeOff.journalTransactionId}') as linked_written_off,
    (select coalesce(sum(e.debit_minor-e.credit_minor),0)::integer from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id
      where e.tenancy_id='${activation.tenancyId}' and a.account_code='1100') as balance_after`)).rows[0];
  assert(writeOffPosting.debits === 310000 && writeOffPosting.credits === 310000 && writeOffPosting.expense_legs === 2 && writeOffPosting.ar_legs === 2 && writeOffPosting.transaction_type === "receivable_write_off", "Multi-charge write-off journal is not a balanced bad-debt/AR posting with one leg pair per charge.");
  assert(writeOffPosting.linked_written_off === 2, "Both written-off charges did not flip status and link the terminating transaction.");
  assert(balanceBefore - writeOffPosting.balance_after === 310000, "Write-off did not reduce the tenancy receivable balance by the summed remaining amounts.");
  await expectDatabaseError(() => db.query(`update public.journal_transactions set metadata='{}'::jsonb where id='${writeOff.journalTransactionId}'`), "APPEND_ONLY_RECORD");
  const writeOffTraces = (await db.query(`select
    (select count(*)::integer from private.outbox_events where event_type='receivable.written_off' and aggregate_id='${writeOff.receivableAccountId}') as events,
    (select count(*)::integer from audit.audit_events where action_code='receivable.written_off' and resource_id='${writeOff.receivableAccountId}') as audits
  `)).rows[0];
  assert(writeOffTraces.events === 1 && writeOffTraces.audits === 1, "Write-off audit/outbox trace is incomplete.");

  // Owner-portal invite state on the operator owner-statement workspace (phase_8_owner_portal_invite_state).
  // invitedOwnerEntity is active (accepted above); add a not-invited and an invited-only owner to cover
  // all three states, and rely on ownerEntityA (no email) for the null-email path.
  const ownerNotInvited = "e6000000-0000-4000-8000-000000000061";
  const ownerInvitedOnly = "e6000000-0000-4000-8000-000000000062";
  const ownerInvitedOnlyUser = "e6000000-0000-4000-8000-000000000063";
  await db.exec(`reset role;
    insert into public.owner_entities(id,organization_id,display_name,entity_type,email) values
      ('${ownerNotInvited}','${organization.organizationId}','Not Invited Owner LLC','company','notinvited.owner@example.com'),
      ('${ownerInvitedOnly}','${organization.organizationId}','Invited Only Owner LLC','company','invitedonly.owner@example.com');
    insert into public.ownership_interests(id,organization_id,property_id,owner_entity_id,ownership_fraction,effective_from) values
      ('e6000000-0000-4000-8000-000000000064','${organization.organizationId}','${property.propertyId}','${ownerNotInvited}',0.0001,'2026-01-01'),
      ('e6000000-0000-4000-8000-000000000065','${organization.organizationId}','${property.propertyId}','${ownerInvitedOnly}',0.0001,'2026-01-01');
    insert into auth.users(id,email) values ('${ownerInvitedOnlyUser}','invitedonly.owner@example.com');
    insert into public.user_relationships(id,user_id,organization_id,relationship_type,relationship_id,status) values
      ('e6000000-0000-4000-8000-000000000066','${ownerInvitedOnlyUser}','${organization.organizationId}','owner_entity','${ownerInvitedOnly}','invited');
  `);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const inviteStateWorkspace = (await db.query(`select public.get_operator_owner_statement_workspace('${organization.organizationId}') as result`)).rows[0].result;
  const activeOwnerRow = inviteStateWorkspace.owners.find((row) => row.ownerEntityId === invitedOwnerEntity);
  const notInvitedRow = inviteStateWorkspace.owners.find((row) => row.ownerEntityId === ownerNotInvited);
  const invitedOnlyRow = inviteStateWorkspace.owners.find((row) => row.ownerEntityId === ownerInvitedOnly);
  const noEmailRow = inviteStateWorkspace.owners.find((row) => row.ownerEntityId === ownerEntityA);
  assert(activeOwnerRow && activeOwnerRow.invitationState === "active" && activeOwnerRow.email === ownerEmail, "Owner-statement workspace did not surface the accepted owner as active with their email.");
  assert(notInvitedRow && notInvitedRow.invitationState === "not_invited" && notInvitedRow.email === "notinvited.owner@example.com", "Owner-statement workspace did not surface a not-invited owner.");
  assert(invitedOnlyRow && invitedOnlyRow.invitationState === "invited" && invitedOnlyRow.email === "invitedonly.owner@example.com", "Owner-statement workspace did not surface an invited owner.");
  assert(noEmailRow && noEmailRow.invitationState === "active" && noEmailRow.email === null, "Owner-statement workspace did not surface a null email for an owner entity without one.");

  // Journal idempotency actor-scoping (phase_4_journal_idempotency_actor_scope). Two DIFFERENT finance
  // actors reusing ONE idempotency-key string on distinct charges in the same accounting book must BOTH
  // post — journal uniqueness is now (accounting_book_id, created_by, idempotency_key) for user postings.
  await db.exec(`reset role;
    insert into auth.users(id) values ('e7000000-0000-4000-8000-000000000071');
    insert into public.organization_memberships(organization_id,user_id,role_code,status,invited_by)
    values ('${organization.organizationId}','e7000000-0000-4000-8000-000000000071','accountant','active','${admin}');
    set role service_role;`);
  const idemChargeNov = (await db.query(`select public.generate_recurring_charges('2026-11-30',array['${activation.chargeScheduleId}'::uuid],'finance-idem-gen-nov-01') as result`)).rows[0].result.chargeIds[0];
  const idemChargeDec = (await db.query(`select public.generate_recurring_charges('2026-12-31',array['${activation.chargeScheduleId}'::uuid],'finance-idem-gen-dec-01') as result`)).rows[0].result.chargeIds[0];
  const financeActorB = "e7000000-0000-4000-8000-000000000071";
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const writeOffActorA = (await db.query(`select public.write_off_receivable('${organization.organizationId}','${activation.tenancyId}',array['${idemChargeNov}']::uuid[],'Uncollectible balance closed by actor A.','shared-idem-key-000001') as result`)).rows[0].result;
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${financeActorB}'`);
  const writeOffActorB = (await db.query(`select public.write_off_receivable('${organization.organizationId}','${activation.tenancyId}',array['${idemChargeDec}']::uuid[],'Uncollectible balance closed by actor B.','shared-idem-key-000001') as result`)).rows[0].result;
  assert(writeOffActorB.journalTransactionId && writeOffActorB.journalTransactionId !== writeOffActorA.journalTransactionId,
    "A second actor reusing one idempotency key on a distinct charge did not post — journal uniqueness is not actor-scoped.");
  // A single actor replaying the same key still short-circuits to the stored response (idempotency intact).
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const writeOffActorAReplay = (await db.query(`select public.write_off_receivable('${organization.organizationId}','${activation.tenancyId}',array['${idemChargeNov}']::uuid[],'Uncollectible balance closed by actor A.','shared-idem-key-000001') as result`)).rows[0].result;
  assert(writeOffActorAReplay.journalTransactionId === writeOffActorA.journalTransactionId, "Same-actor idempotent replay did not return the stored journal after the actor-scoping change.");

  // Platform control-plane foundation (phase_8_platform_control_plane_foundation). Audited, time-boxed
  // support grants. The DECISIVE assertion is the negative one: an active session is INERT — it grants
  // zero cross-org data access until a later slice wires has_active_support_session into a policy.
  const platformAgent = "e8000000-0000-4000-8000-000000000081";
  const platformAgentTwo = "e8000000-0000-4000-8000-000000000082";
  const platformAdmin = "e8000000-0000-4000-8000-000000000083";
  const nonPlatformUser = "e8000000-0000-4000-8000-000000000084";
  const platformAgentActor = "e8000000-0000-4000-8000-000000000091";
  await db.exec(`reset role;
    insert into auth.users(id) values ('${platformAgent}'),('${platformAgentTwo}'),('${platformAdmin}'),('${nonPlatformUser}');
    insert into private.platform_actors(id,user_id,platform_role,status) values
      ('${platformAgentActor}','${platformAgent}','support_agent','active'),
      ('e8000000-0000-4000-8000-000000000092','${platformAgentTwo}','support_agent','active'),
      ('e8000000-0000-4000-8000-000000000093','${platformAdmin}','platform_admin','active');`);

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${platformAgent}'; set request.jwt.claim.aal='aal1'`);
  await expectDatabaseError(() => db.query(`select public.start_support_session('${organization.organizationId}','Investigating a billing discrepancy.',60,'support-noaal-000001')`), "MFA_STEP_UP_REQUIRED");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${nonPlatformUser}'; set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query(`select public.start_support_session('${organization.organizationId}','A non-platform user must not open a session.',60,'support-notactor-01')`), "NOT_PLATFORM_ACTOR");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${platformAgent}'; set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query(`select public.start_support_session('${organization.organizationId}','   ',60,'support-noreason-01')`), "AUDIT_REASON_REQUIRED");
  await expectDatabaseError(() => db.query(`select public.start_support_session('${organization.organizationId}','A valid support reason.',1,'support-badttl-01')`), "INVALID_SUPPORT_TTL");
  await expectDatabaseError(() => db.query(`select public.start_support_session('${"0".repeat(8)}-0000-4000-8000-000000009999','No such org to support here.',60,'support-noorg-01')`), "ORGANIZATION_NOT_FOUND");

  const supportSession = (await db.query(`select public.start_support_session('${organization.organizationId}','Investigating a billing discrepancy.',60,'support-session-0001') as result`)).rows[0].result;
  assert(supportSession.supportSessionId && supportSession.status === "active" && supportSession.accessScope === "read_only" && supportSession.expiresAt, "Support session did not open as a read-only, time-boxed grant.");
  const supportSessionReplay = (await db.query(`select public.start_support_session('${organization.organizationId}','Investigating a billing discrepancy.',60,'support-session-0001') as result`)).rows[0].result;
  assert(supportSessionReplay.supportSessionId === supportSession.supportSessionId, "Support-session replay did not return the stored session.");

  await db.exec(`reset role; set request.jwt.claim.sub='${platformAgent}'`);
  const agentHasSession = (await db.query(`select private.has_active_support_session('${organization.organizationId}') as has`)).rows[0].has;
  await db.exec(`set request.jwt.claim.sub='${admin}'`);
  const memberHasSession = (await db.query(`select private.has_active_support_session('${organization.organizationId}') as has`)).rows[0].has;
  assert(agentHasSession === true && memberHasSession === false, "has_active_support_session did not resolve only the caller's own active session.");

  // DECISIVE INERT TEST: the agent holds an active session and is NOT a member of the org; the helper
  // is wired into no policy, so a normal tenant read still returns zero rows.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${platformAgent}'; set request.jwt.claim.aal='aal2'`);
  // Since v4.2 A3 the operator surfaces are organization-scoped, so an active support session is now
  // refused at the context gate — earlier than before, and for the right reason: a support session is
  // not an organization membership. The inertness this test exists to prove is unchanged and stronger.
  await expectDatabaseError(
    () => db.query(`select public.get_operator_maintenance_workspace('${organization.organizationId}')`),
    "ORGANIZATION_SCOPE_DENIED",
  );
  await expectDatabaseError(
    () => db.query(`select public.get_operator_receivables_summary('${organization.organizationId}')`),
    "ORGANIZATION_SCOPE_DENIED",
  );
  // And the unscoped collection surfaces are not reachable at all any more.
  await expectDatabaseError(() => db.query("select public.get_operator_maintenance_workspace()"),
    "permission denied for function get_operator_maintenance_workspace");

  await db.exec("reset role");
  const supportStartTrace = (await db.query(`select
    (select count(*)::integer from audit.audit_events where action_code='support.session_started' and actor_type='support' and organization_id='${organization.organizationId}' and resource_id='${supportSession.supportSessionId}') as audits,
    (select count(*)::integer from private.outbox_events where event_type='support.session_started' and aggregate_id='${supportSession.supportSessionId}') as events`)).rows[0];
  assert(supportStartTrace.audits === 1 && supportStartTrace.events === 1, "Support session start did not write a single support-typed audit + outbox trace.");

  // Time-box: an 'active' row past its expiry is not honored (checked on the admin, whose only session is expired).
  await db.exec(`insert into private.support_sessions(id,organization_id,platform_actor_id,user_id,reason,correlation_id,started_at,expires_at,created_by)
    values ('e8000000-0000-4000-8000-0000000000a1','${organization.organizationId}','e8000000-0000-4000-8000-000000000093','${platformAdmin}','Expired session for the time-box test.',gen_random_uuid(),now()-interval '2 hours',now()-interval '1 hour','${platformAdmin}')`);
  await db.exec(`set request.jwt.claim.sub='${platformAdmin}'`);
  const adminExpiredHasSession = (await db.query(`select private.has_active_support_session('${organization.organizationId}') as has`)).rows[0].has;
  assert(adminExpiredHasSession === false, "An expired support session was still honored — the time-box is not enforced.");

  // Lifecycle: a second agent cannot end another's session; the owner ends their own; re-end fails.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${platformAgentTwo}'; set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query(`select public.end_support_session('${organization.organizationId}','${supportSession.supportSessionId}','ended','support-forbidden-01')`), "SUPPORT_SESSION_FORBIDDEN");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${platformAgent}'; set request.jwt.claim.aal='aal2'`);
  const supportEnd = (await db.query(`select public.end_support_session('${organization.organizationId}','${supportSession.supportSessionId}','ended','support-end-0001') as result`)).rows[0].result;
  assert(supportEnd.status === "ended", "Ending a support session did not close it.");
  const supportEndReplay = (await db.query(`select public.end_support_session('${organization.organizationId}','${supportSession.supportSessionId}','ended','support-end-0001') as result`)).rows[0].result;
  assert(supportEndReplay.status === "ended", "End-support-session replay did not return the stored response.");
  await expectDatabaseError(() => db.query(`select public.end_support_session('${organization.organizationId}','${supportSession.supportSessionId}','revoked','support-reend-0001')`), "SUPPORT_SESSION_NOT_ACTIVE");
  await db.exec(`reset role; set request.jwt.claim.sub='${platformAgent}'`);
  const agentHasSessionAfterEnd = (await db.query(`select private.has_active_support_session('${organization.organizationId}') as has`)).rows[0].has;
  assert(agentHasSessionAfterEnd === false, "The agent still held an active session after it was ended.");

  // ── Sanitized support-query surface (phase_8_platform_support_queries) ────────────────────────
  // Support access is served ONLY by definer support-query RPCs gated on (active platform actor)
  // AND (active, unexpired session for the exact org). Tenant RLS is untouched.

  // GUARD: no tenant base-table policy ORs the support gate in — support must not bypass tenant RLS.
  await db.exec("reset role");
  const supportPolicyLeak = (await db.query(`select count(*)::integer as c from pg_policies
    where schemaname in ('public','reporting') and (coalesce(qual,'')||coalesce(with_check,'')) ilike '%has_active_support_session%'`)).rows[0].c;
  assert(supportPolicyLeak === 0, "A tenant RLS policy references has_active_support_session — support access must not bypass tenant RLS.");

  // (A) A platform actor with NO active session gets zero org data.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${platformAgent}'; set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query(`select public.support_get_organization_overview('${organization.organizationId}')`), "SUPPORT_SESSION_REQUIRED");
  // (B) A non-platform user cannot touch the support surface at all.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${nonPlatformUser}'; set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query(`select public.support_lookup_organizations(null,25)`), "NOT_PLATFORM_ACTOR");

  // (C) Open a fresh session; sanitized reads now work and are audited. Set a member email first so
  // the masking is provable (test users otherwise have null emails).
  await db.exec(`reset role; update auth.users set email='jane.doe@example.com' where id='${admin}'`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${platformAgent}'; set request.jwt.claim.aal='aal2'`);
  const investigateSession = (await db.query(`select public.start_support_session('${organization.organizationId}','Investigating why a resident cannot see their tenancy.',60,'support-investigate-01') as r`)).rows[0].r;
  const overview = (await db.query(`select public.support_get_organization_overview('${organization.organizationId}') as r`)).rows[0].r;
  assert(overview.organizationId === organization.organizationId && typeof overview.propertyCount === "number" && typeof overview.activeMemberCount === "number",
    "Support overview did not return sanitized org counts.");
  assert(!Object.keys(overview).some((k) => /email|phone|secret|token|storage|balance|amount|before|after|password|provider|reason/i.test(k)),
    "Support overview DTO exposed a prohibited field.");
  const members = (await db.query(`select public.support_list_organization_members('${organization.organizationId}',50) as r`)).rows[0].r;
  assert(!JSON.stringify(members).includes("jane.doe@example.com"), "Support member list exposed a raw email address.");
  assert(members.members.length >= 1 && members.members[0].maskedEmail && members.members[0].maskedEmail.includes("***"), "Support member email was not masked.");
  assert(!members.members.some((m) => "beforeData" in m || "afterData" in m || "phone" in m || "phoneE164" in m), "Support member DTO exposed a prohibited field.");
  const activity = (await db.query(`select public.support_list_recent_activity('${organization.organizationId}',50) as r`)).rows[0].r;
  assert(Array.isArray(activity.activity) && activity.activity.every((a) => !("beforeData" in a) && !("afterData" in a) && !("reason" in a) && !("ipHash" in a)),
    "Support activity feed leaked raw before/after payloads or a reason.");

  // (D) Each investigation is audited with the support session id.
  await db.exec("reset role");
  const investigateAudit = (await db.query(`select count(*)::integer as c from audit.audit_events
    where actor_type='support' and organization_id='${organization.organizationId}'
      and action_code in ('support.viewed_overview','support.viewed_members','support.viewed_activity')
      and after_data->>'supportSessionId'='${investigateSession.supportSessionId}'`)).rows[0].c;
  assert(investigateAudit === 3, "Support investigations were not each audited with the support session id.");

  // (E) Org-scoping: the session is for this org only; any other org id is denied.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${platformAgent}'; set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query(`select public.support_get_organization_overview('${"0".repeat(8)}-0000-4000-8000-0000000000e2')`), "SUPPORT_SESSION_REQUIRED");

  // (F) The support session gate is active, yet a domain WRITE command is still denied — a session
  // never lets the actor mutate tenant data (write commands gate on membership, not on the session).
  // (has_active_support_session is definer-internal to schema private; call it as superuser — the uid
  // still resolves from the sub GUC — then attempt the write back as the authenticated agent.)
  await db.exec("reset role");
  const agentSupportGate = (await db.query(`select private.has_active_support_session('${organization.organizationId}') as support`)).rows[0].support;
  assert(agentSupportGate === true, "The support session gate was not active during the investigation.");
  await db.exec(`set role authenticated; set request.jwt.claim.aal='aal2'`);
  let supportWroteTenantData = false;
  try {
    await db.query(`select public.create_operating_entity_and_book('${organization.organizationId}','Support Co','Support','US','company','USD','Support Book','support-write-attempt-1')`);
    supportWroteTenantData = true;
  } catch { /* expected: the support actor is not a member, so the command's authorization denies it */ }
  assert(supportWroteTenantData === false, "A support session let the actor run a domain write command.");

  // (G) Suspending the platform actor revokes access immediately.
  await db.exec(`reset role; update private.platform_actors set status='suspended' where id='${platformAgentActor}'`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${platformAgent}'; set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query(`select public.support_get_organization_overview('${organization.organizationId}')`), "NOT_PLATFORM_ACTOR");
  await db.exec(`reset role; update private.platform_actors set status='active' where id='${platformAgentActor}'`);

  // (H) An 'active'-status session past its expiry yields no data (expiry authoritative at query time).
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${platformAdmin}'; set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query(`select public.support_get_organization_overview('${organization.organizationId}')`), "SUPPORT_SESSION_REQUIRED");

  // (I) Provisioning lifecycle: only a platform_admin at AAL2 provisions/suspends actors; no lockout.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${platformAgent}'; set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query(`select public.provision_platform_actor('${nonPlatformUser}','support_agent','New agent','provision-notadmin-1')`), "NOT_PLATFORM_ADMIN");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${platformAdmin}'; set request.jwt.claim.aal='aal1'`);
  await expectDatabaseError(() => db.query(`select public.provision_platform_actor('${nonPlatformUser}','support_agent','New agent','provision-noaal-1')`), "MFA_STEP_UP_REQUIRED");
  await db.exec(`set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query(`select public.provision_platform_actor('${"0".repeat(8)}-0000-4000-8000-0000000000ff','support_agent','Ghost','provision-nouser-1')`), "PLATFORM_USER_NOT_FOUND");
  const provisioned = (await db.query(`select public.provision_platform_actor('${nonPlatformUser}','support_agent','Provisioned agent','provision-ok-1') as r`)).rows[0].r;
  assert(provisioned.platformActorId && provisioned.status === "active", "Platform-admin provisioning did not create an active actor.");
  await expectDatabaseError(() => db.query(`select public.provision_platform_actor('${nonPlatformUser}','support_agent','Dup','provision-dup-1')`), "PLATFORM_ACTOR_EXISTS");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${platformAgent}'; set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query(`select public.set_platform_actor_status('${provisioned.platformActorId}','suspended','suspend-notadmin-1')`), "NOT_PLATFORM_ADMIN");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${platformAdmin}'; set request.jwt.claim.aal='aal2'`);
  const suspendedActor = (await db.query(`select public.set_platform_actor_status('${provisioned.platformActorId}','suspended','suspend-ok-1') as r`)).rows[0].r;
  assert(suspendedActor.status === "suspended", "Suspend did not change the platform actor status.");
  await expectDatabaseError(() => db.query(`select public.set_platform_actor_status('e8000000-0000-4000-8000-000000000093','suspended','suspend-lastadmin-1')`), "CANNOT_SUSPEND_LAST_ADMIN");

  // (J) The founder's business overview. It aggregates across EVERY customer, so it is gated harder
  // than a support read -- platform_admin, not merely an active actor -- and it deliberately takes no
  // support session: a session is a justified, audited grant to look at one named customer, and
  // stretching it to cover an aggregate over all of them would hollow out the concept.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${platformAgent}'; set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query("select public.platform_business_overview()"), "NOT_PLATFORM_ADMIN");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${nonPlatformUser}'; set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query("select public.platform_business_overview()"), "NOT_PLATFORM_ADMIN");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${platformAdmin}'; set request.jwt.claim.aal='aal1'`);
  await expectDatabaseError(() => db.query("select public.platform_business_overview()"), "MFA_STEP_UP_REQUIRED");
  await db.exec("set request.jwt.claim.aal='aal2'");
  const businessOverview = (await db.query("select public.platform_business_overview() as r")).rows[0].r;
  assert(businessOverview.customers.total >= 1 && businessOverview.portfolio.units >= 1, "The business overview reported an empty platform.");

  // Outstanding must be net of live allocations. The face value of open charges is the wrong answer
  // for every partially paid one, and it is the mistake this shape invites.
  await db.exec("reset role");
  const openFaceValue = Number((await db.query("select coalesce(sum(amount_minor),0)::bigint as v from public.charges where status in ('open','partially_paid') and currency_code='USD'")).rows[0].v);
  const liveAllocations = Number((await db.query(`select coalesce(sum(a.amount_minor),0)::bigint as v from public.payment_allocations a
    join public.charges c on c.id = a.charge_id
    where a.reversed_at is null and c.status in ('open','partially_paid') and c.currency_code='USD'`)).rows[0].v);
  // Without this guard the assertion below passes trivially on a fixture that has no allocation at
  // all, proving nothing -- which is exactly how a money bug survives a green suite.
  assert(liveAllocations > 0, "No live allocation against an open charge, so the outstanding assertion would be vacuous.");
  assert(
    Number(businessOverview.money.outstandingMinorByCurrency.USD) === openFaceValue - liveAllocations,
    "Outstanding was not reported net of live allocations.",
  );

  // No invented revenue. plan_catalog carries no price, so any MRR/ARR figure would be fabricated,
  // and a fabricated number on a founder's dashboard is worse than an absent one.
  const moneyKeys = Object.keys(businessOverview.money).join(" ").toLowerCase();
  assert(!/mrr|arr|revenue/.test(moneyKeys), `The business overview reported a revenue figure it cannot compute: ${moneyKeys}`);

  // A platform-scoped read leaves a trace, exactly as a per-customer one does.
  const platformReadAudits = (await db.query("select count(*)::integer as c from audit.audit_events where action_code='platform.viewedBusinessOverview' and organization_id is null")).rows[0].c;
  assert(platformReadAudits === 1, "Reading every customer's numbers at once was not audited.");

  // ── Crecy Living public community presentation ─────────────────────────────────────────────────
  // The migration makes a strong claim in its own header: "A community hostname may reveal only the
  // fields in the public profile RPC. It never grants access to residents, leases, balances,
  // documents, owner data, vendor data, or internal operator notes." That RPC is granted to `anon`,
  // which makes it the most exposed surface in the product, so the claim is proven here rather than
  // trusted. These two migrations shipped with no coverage at all.
  await db.exec("reset role");
  await db.exec(`insert into public.living_community_profiles
    (property_id, organization_id, subdomain, display_name, public_address_text, headline, status, published_at)
    values ('${property.propertyId}','${organization.organizationId}','maple-court','Maple Court',
            '100 Main Street','Live at Maple Court','published', now())`);

  await db.exec("reset role; set role anon");
  const anonProfile = (await db.query("select public.get_public_living_community_profile('maple-court') as r")).rows[0].r;
  assert(anonProfile && anonProfile.displayName === "Maple Court", "An anonymous visitor could not read a published community profile.");
  // The projection is the boundary: anything not on this list is not the public's business.
  const publicKeys = Object.keys(anonProfile).sort().join(",");
  assert(
    publicKeys === "amenities,courtyardImageUrl,displayName,headline,heroImageUrl,leasingEmail,leasingPhoneE164,lobbyImageUrl,modelHomeImageUrl,officeHours,publicAddressText,publicNoticeBody,publicNoticeTitle,subdomain",
    `The public community projection changed shape and may now leak internal fields: ${publicKeys}`,
  );
  // Case and padding are normalised, so a host header cannot dodge the published filter.
  const anonMixedCase = (await db.query("select public.get_public_living_community_profile('  MAPLE-Court ') as r")).rows[0].r;
  assert(anonMixedCase?.displayName === "Maple Court", "Subdomain lookup did not normalise case and whitespace.");
  // anon holds no table privilege; the definer RPC is the only way in.
  await expectDatabaseError(() => db.query("select count(*) from public.living_community_profiles"), "permission denied");

  // A community that is not published must not be reachable by guessing its hostname.
  await db.exec(`reset role; update public.living_community_profiles set status='draft' where subdomain='maple-court'`);
  await db.exec("set role anon");
  const anonDraft = (await db.query("select public.get_public_living_community_profile('maple-court') as r")).rows[0].r;
  assert(anonDraft === null, "An unpublished community profile was served to an anonymous visitor.");
  await db.exec(`reset role; update public.living_community_profiles set status='published' where subdomain='maple-court'`);

  // The resident projection is scoped to the caller's own active tenancies.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${invitedResidentUser}'`);
  const residentCommunities = (await db.query("select public.get_resident_living_community_profiles() as r")).rows[0].r;
  assert(
    residentCommunities.items.length === 1 && residentCommunities.items[0].subdomain === "maple-court",
    `A resident did not receive exactly their own community: ${JSON.stringify(residentCommunities.items)}`,
  );
  assert(residentCommunities.items[0].tenancyId, "The resident projection omitted the tenancy id it exists to provide.");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${outsider}'`);
  const outsiderCommunities = (await db.query("select public.get_resident_living_community_profiles() as r")).rows[0].r;
  assert(outsiderCommunities.items.length === 0, "A user with no resident relationship received a community presentation.");

  // Presentation media is same-origin by constraint, so an operator cannot turn a resident's page
  // into a third-party tracking pixel. This is the invariant that check exists for.
  await db.exec("reset role");
  await expectDatabaseError(
    () => db.query(`update public.living_community_profiles set hero_image_url='https://tracker.example/pixel.png' where subdomain='maple-court'`),
    "violates check constraint",
  );
  await db.exec("reset role");

  // ── Correction A/B/C: control-plane hardening (phase_8_platform_control_plane_hardening) ─────────
  // PGlite is single-connection, so a literal two-transaction race cannot execute here. These tests
  // prove the SERIALIZED outcome the transaction-scoped advisory lock guarantees, and additionally
  // assert the static presence of that lock and of the storage-layer partial unique index — the two
  // mechanisms that make the losing concurrent outcome impossible even under true parallelism.

  // (A) Last-admin cardinality is race-free. Provision a SECOND active admin, then suspend the two in
  // sequence: the first suspend succeeds (2 active → 1); suspending the now-last admin is refused. Under
  // real concurrency the advisory lock forces exactly this serialization, so at most one suspend commits.
  const platformAdminTwo = "e8000000-0000-4000-8000-000000000085";
  await db.exec(`reset role; insert into auth.users(id) values ('${platformAdminTwo}')`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${platformAdmin}'; set request.jwt.claim.aal='aal2'`);
  const provisionedAdminTwo = (await db.query(`select public.provision_platform_actor('${platformAdminTwo}','platform_admin','Second admin','provision-admintwo-1') as r`)).rows[0].r;
  assert(provisionedAdminTwo.platformActorId && provisionedAdminTwo.status === "active", "Provisioning a second platform admin did not create an active actor.");
  await db.exec("reset role");
  const twoAdmins = (await db.query(`select count(*)::integer as c from private.platform_actors where status='active' and platform_role='platform_admin'`)).rows[0].c;
  assert(twoAdmins === 2, "Expected exactly two active platform admins before the cardinality test.");
  // The second admin (085) suspends the first (093): 2 active → 1, allowed.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${platformAdminTwo}'; set request.jwt.claim.aal='aal2'`);
  const suspendFirstAdmin = (await db.query(`select public.set_platform_actor_status('e8000000-0000-4000-8000-000000000093','suspended','suspend-admin-a-1') as r`)).rows[0].r;
  assert(suspendFirstAdmin.status === "suspended", "Suspending the first of two admins did not succeed.");
  // 085 is now the last active admin; suspending it is refused — the invariant re-read holds under lock.
  await expectDatabaseError(() => db.query(`select public.set_platform_actor_status('${provisionedAdminTwo.platformActorId}','suspended','suspend-admin-b-1')`), "CANNOT_SUSPEND_LAST_ADMIN");
  await db.exec("reset role");
  const oneAdminLeft = (await db.query(`select count(*)::integer as c from private.platform_actors where status='active' and platform_role='platform_admin'`)).rows[0].c;
  assert(oneAdminLeft === 1, "After the serialized suspends exactly one active admin must remain.");
  // The advisory lock that serializes every cardinality change is present in both commands.
  const provisionDef = (await db.query(`select pg_get_functiondef('public.provision_platform_actor(uuid,text,text,text)'::regprocedure) as d`)).rows[0].d;
  const statusDef = (await db.query(`select pg_get_functiondef('public.set_platform_actor_status(uuid,text,text)'::regprocedure) as d`)).rows[0].d;
  assert(provisionDef.includes("pg_advisory_xact_lock") && statusDef.includes("pg_advisory_xact_lock"), "The admin-cardinality commands must serialize on a transaction-scoped advisory lock.");
  // Reactivate 093 (the activate path also runs under the lock) to leave a clean two-admin state.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${platformAdminTwo}'; set request.jwt.claim.aal='aal2'`);
  await db.query(`select public.set_platform_actor_status('e8000000-0000-4000-8000-000000000093','active','reactivate-admin-a-1')`);

  // (B) One active, unexpired support session per platform ACTOR, GLOBALLY. The agent already holds an
  // active session (support-investigate-01, opened in the sanitized-query tests and never ended).
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${platformAgent}'; set request.jwt.claim.aal='aal2'`);
  // Same org, different key → refused (not silently duplicated).
  await expectDatabaseError(() => db.query(`select public.start_support_session('${organization.organizationId}','A second concurrent session for the same org.',60,'support-second-same-1')`), "SUPPORT_SESSION_ALREADY_ACTIVE");
  // A genuinely different, open organization for the cross-org refusal.
  const orgTwoOwner = "e8000000-0000-4000-8000-000000000086";
  await db.exec(`reset role; insert into auth.users(id) values ('${orgTwoOwner}')`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${orgTwoOwner}'; set request.jwt.claim.aal='aal2'`);
  const orgTwo = (await createOrganizationAsServer(db, orgTwoOwner, `'Beacon Realty','beacon-realty','property_manager','US','en-US','America/New_York','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef','beacon-org-0001'`, { aal: "aal2" })).rows[0].result;
  // The single active session must block a session for a DIFFERENT org too — the invariant is global.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${platformAgent}'; set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query(`select public.start_support_session('${orgTwo.organizationId}','A concurrent session for a different org.',60,'support-second-diff-1')`), "SUPPORT_SESSION_ALREADY_ACTIVE");
  // Storage-layer defense-in-depth: the partial unique index enforcing one active session per actor.
  await db.exec("reset role");
  const activeSessionIndex = (await db.query(`select count(*)::integer as c from pg_indexes where schemaname='private' and indexname='support_sessions_active_per_actor_unique'`)).rows[0].c;
  assert(activeSessionIndex === 1, "The one-active-session-per-actor partial unique index is missing.");
  // An EXPIRED prior session does NOT block a new one: force the agent's active session past its TTL,
  // then a fresh start succeeds (start_support_session materializes the lapsed row to 'expired' first).
  await db.exec(`reset role; update private.support_sessions set started_at=now()-interval '2 hours', expires_at=now()-interval '1 hour' where user_id='${platformAgent}' and status='active'`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${platformAgent}'; set request.jwt.claim.aal='aal2'`);
  const reopened = (await db.query(`select public.start_support_session('${organization.organizationId}','Reopening after the prior session lapsed at its TTL.',60,'support-reopen-after-expiry-1') as r`)).rows[0].r;
  assert(reopened.status === "active" && reopened.supportSessionId, "A new session was not allowed after the prior one lapsed at its TTL.");
  // The lapsed session was materialized to 'expired'; exactly one active session exists for the actor.
  await db.exec("reset role");
  const agentActiveCount = (await db.query(`select count(*)::integer as c from private.support_sessions where user_id='${platformAgent}' and status='active'`)).rows[0].c;
  assert(agentActiveCount === 1, "After reopening, the actor must have exactly one active session.");
  // True idempotent replay of the reopened session returns the SAME session (short-circuit before the
  // ALREADY_ACTIVE guard), never a spurious conflict.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${platformAgent}'; set request.jwt.claim.aal='aal2'`);
  const reopenedReplay = (await db.query(`select public.start_support_session('${organization.organizationId}','Reopening after the prior session lapsed at its TTL.',60,'support-reopen-after-expiry-1') as r`)).rows[0].r;
  assert(reopenedReplay.supportSessionId === reopened.supportSessionId, "Idempotent replay of the reopened session did not return the stored session.");

  // (C) Deterministic current-subscription selection: a historical CANCELED Starter must never mask the
  // current Growth trial. Insert an older canceled Starter alongside the seeded Growth/trialing row.
  await db.exec("reset role");
  await db.exec(`insert into public.organization_subscriptions(organization_id,plan_code,country_price_book,status,created_at)
    values ('${organization.organizationId}','starter','US','canceled',now()-interval '400 days')`);
  const subRows = (await db.query(`select count(*)::integer as c from public.organization_subscriptions where organization_id='${organization.organizationId}'`)).rows[0].c;
  assert(subRows === 2, "Expected a current + a historical subscription row for the determinism test.");
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${platformAgent}'; set request.jwt.claim.aal='aal2'`);
  const overviewDeterministic = (await db.query(`select public.support_get_organization_overview('${organization.organizationId}') as r`)).rows[0].r;
  assert(overviewDeterministic.subscriptionPlanCode === "growth" && overviewDeterministic.subscriptionStatus === "trialing",
    "The overview did not deterministically report the current Growth trial over the historical canceled Starter.");
  await db.exec("reset role");

  // ── Document malware-scan lifecycle (phase_2_document_scan_lifecycle, v4.2 Batch A1) ─────────────
  // Before this slice finalize_document parked every version in 'quarantined' and nothing ever moved
  // it, so the only way a document became usable was a manual SQL edit. File 27 §5.A1 forbids treating
  // that as certification, so the clean version used by the delivery tests below is now produced by
  // driving the real worker surface: finalize -> claim -> verdict.
  const scanProperty = (await db.query(`select id from public.properties where organization_id='${organization.organizationId}' order by created_at limit 1`)).rows[0].id;
  const scanCleanSha = "a".repeat(64);
  const scanInfectedSha = "b".repeat(64);
  const scanRetrySha = "c".repeat(64);
  const scanStallSha = "d".repeat(64);

  async function finalizeScannableDocument(title, filename, sha, key) {
    await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
    const g = (await db.query(`select public.create_document_upload_grant('${organization.organizationId}','property','${scanProperty}','notice','${title.replace(/'/g, "''")}','${filename}','application/pdf',2048,'${key}-grant') as r`)).rows[0].r;
    await db.exec("reset role; set role service_role");
    const f = (await db.query(`select public.finalize_document('${admin}','${g.grantId}','${sha}','${key}-final') as r`)).rows[0].r;
    return { grant: g, finalized: f };
  }

  const scanCleanDoc = await finalizeScannableDocument("Quiet hours notice", "notice.pdf", scanCleanSha, "scan-clean");
  await db.exec("reset role");
  const scanEnqueued = (await db.query(`select status, attempts, expected_sha256_hex, storage_bucket, storage_path, id
    from private.document_scan_jobs where document_version_id='${scanCleanDoc.finalized.versionId}'`)).rows[0];
  assert(scanEnqueued && scanEnqueued.status === "queued" && scanEnqueued.attempts === 0,
    "finalize_document did not enqueue a queued scan job for the new version.");
  assert(scanEnqueued.expected_sha256_hex === scanCleanSha
    && scanEnqueued.storage_bucket === scanCleanDoc.grant.storageBucket
    && scanEnqueued.storage_path === scanCleanDoc.grant.storagePath,
    "The scan job did not bind the version's own bucket/path/digest.");
  const scanVersionAtRest = (await db.query(`select upload_status from public.document_versions where id='${scanCleanDoc.finalized.versionId}'`)).rows[0].upload_status;
  assert(scanVersionAtRest === "quarantined", "A newly finalized version did not stay quarantined.");

  // (A1-2, first half) A quarantined version is unusable downstream — proven against a real gate.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  await expectDatabaseError(
    () => db.query(`select public.deliver_document('${organization.organizationId}','${scanCleanDoc.finalized.versionId}','resident_person','${invitedResidentPerson}','portal','scan-predeliver-01')`),
    "DOCUMENT_NOT_DELIVERABLE",
  );

  // The worker surface is service_role only: a signed-in operator cannot self-serve a verdict.
  await expectDatabaseError(() => db.query(`select public.claim_document_scan_jobs(10,'scan-run-forbidden')`), "permission denied for function claim_document_scan_jobs");
  await expectDatabaseError(() => db.query(`select public.complete_document_scan('${scanEnqueued.id}','clean','${scanCleanSha}','test-scanner','ref-1')`), "permission denied for function complete_document_scan");
  await expectDatabaseError(() => db.query(`select public.fail_document_scan('${scanEnqueued.id}','X',true)`), "permission denied for function fail_document_scan");
  await expectDatabaseError(() => db.query(`select public.requeue_stalled_document_scans(5)`), "permission denied for function requeue_stalled_document_scans");

  await db.exec("reset role; set role service_role");
  await expectDatabaseError(() => db.query(`select public.claim_document_scan_jobs(0,'scan-run-000001')`), "INVALID_SCAN_BATCH_SIZE");
  await expectDatabaseError(() => db.query(`select public.claim_document_scan_jobs(10,'short')`), "INVALID_WORKER_RUN_ID");

  const scanClaim = (await db.query(`select public.claim_document_scan_jobs(10,'scan-run-000001') as r`)).rows[0].r;
  assert(scanClaim.claimed >= 1, "The scan worker claimed no due jobs.");
  const scanCleanJob = scanClaim.jobs.find((j) => j.documentVersionId === scanCleanDoc.finalized.versionId);
  assert(scanCleanJob && scanCleanJob.expectedSha256Hex === scanCleanSha && scanCleanJob.attempt === 1,
    "The claimed job DTO did not carry the version's binding digest and attempt counter.");
  await db.exec("reset role");
  const scanClaimedState = (await db.query(`select
    (select status from private.document_scan_jobs where id='${scanEnqueued.id}') as job_status,
    (select upload_status from public.document_versions where id='${scanCleanDoc.finalized.versionId}') as version_status`)).rows[0];
  assert(scanClaimedState.job_status === "scanning" && scanClaimedState.version_status === "scanning",
    "Claiming a scan job did not advance BOTH the job and its version to 'scanning'.");
  await db.exec("reset role; set role service_role");
  const scanReclaim = (await db.query(`select public.claim_document_scan_jobs(10,'scan-run-000002') as r`)).rows[0].r;
  assert(!scanReclaim.jobs.some((j) => j.documentScanJobId === scanEnqueued.id),
    "A second worker re-claimed a job that was already being scanned.");

  // (A1-3) A verdict whose observed bytes do not match the bound digest cannot clean anything.
  await expectDatabaseError(() => db.query(`select public.complete_document_scan('${scanEnqueued.id}','clean','${"9".repeat(64)}','test-scanner','ref-mismatch')`), "SCAN_TARGET_MISMATCH");
  await expectDatabaseError(() => db.query(`select public.complete_document_scan('${scanEnqueued.id}','maybe','${scanCleanSha}','test-scanner','ref-x')`), "INVALID_SCAN_VERDICT");
  await expectDatabaseError(() => db.query(`select public.complete_document_scan('${scanEnqueued.id}','clean','not-a-digest','test-scanner','ref-x')`), "INVALID_CHECKSUM");
  await expectDatabaseError(() => db.query(`select public.complete_document_scan('${scanEnqueued.id}','clean','${scanCleanSha}',null,'ref-x')`), "SCAN_PROVIDER_REQUIRED");
  await expectDatabaseError(() => db.query(`select public.complete_document_scan('e9000000-0000-4000-8000-0000000000fa','clean','${scanCleanSha}','test-scanner','ref-x')`), "DOCUMENT_SCAN_JOB_NOT_FOUND");
  await db.exec("reset role");
  const scanAfterMismatch = (await db.query(`select upload_status from public.document_versions where id='${scanCleanDoc.finalized.versionId}'`)).rows[0].upload_status;
  assert(scanAfterMismatch === "scanning", "A rejected verdict still moved the version out of 'scanning'.");

  // (A1-1) The one path that produces a usable document.
  await db.exec("reset role; set role service_role");
  const scanCleanResult = (await db.query(`select public.complete_document_scan('${scanEnqueued.id}','clean','${scanCleanSha}','test-scanner','ref-clean-1') as r`)).rows[0].r;
  assert(scanCleanResult.verdict === "clean" && scanCleanResult.uploadStatus === "clean" && scanCleanResult.duplicate === false,
    "A clean verdict did not clean the version.");
  const scanCleanReplay = (await db.query(`select public.complete_document_scan('${scanEnqueued.id}','clean','${scanCleanSha}','test-scanner','ref-clean-1') as r`)).rows[0].r;
  assert(scanCleanReplay.duplicate === true && scanCleanReplay.verdict === "clean", "Replaying a completed scan was not idempotent.");
  await expectDatabaseError(() => db.query(`select public.complete_document_scan('${scanEnqueued.id}','infected','${scanCleanSha}','test-scanner','ref-clean-1')`), "SCAN_VERDICT_CONFLICT");
  await db.exec("reset role");
  const scanCleanedVersion = (await db.query(`select upload_status, malware_scan_provider, malware_scan_reference, rejected_reason, malware_scanned_at is not null as scanned
    from public.document_versions where id='${scanCleanDoc.finalized.versionId}'`)).rows[0];
  assert(scanCleanedVersion.upload_status === "clean" && scanCleanedVersion.malware_scan_provider === "test-scanner"
    && scanCleanedVersion.malware_scan_reference === "ref-clean-1" && scanCleanedVersion.rejected_reason === null && scanCleanedVersion.scanned,
    "The cleaned version did not record its provider receipt.");
  const scanCleanTraces = (await db.query(`select
    (select count(*)::integer from audit.audit_events where action_code='document.scanned' and resource_id='${scanCleanDoc.finalized.versionId}') as audits,
    (select count(*)::integer from private.outbox_events where event_type='document.scanned' and aggregate_id='${scanCleanDoc.finalized.versionId}') as events`)).rows[0];
  assert(scanCleanTraces.audits === 1 && scanCleanTraces.events === 1, "A scan verdict did not write exactly one audit and one outbox trace.");

  // (A1-2) An infected verdict rejects the version, and downstream use stays blocked forever.
  const scanInfectedDoc = await finalizeScannableDocument("Infected notice", "infected.pdf", scanInfectedSha, "scan-infect");
  await db.exec("reset role; set role service_role");
  const scanInfectedClaim = (await db.query(`select public.claim_document_scan_jobs(10,'scan-run-000003') as r`)).rows[0].r;
  const scanInfectedJob = scanInfectedClaim.jobs.find((j) => j.documentVersionId === scanInfectedDoc.finalized.versionId);
  assert(scanInfectedJob, "The infected fixture's job was not claimable.");
  // A verdict carrying ANOTHER version's (valid) digest must not be accepted against this job.
  await expectDatabaseError(() => db.query(`select public.complete_document_scan('${scanInfectedJob.documentScanJobId}','clean','${scanCleanSha}','test-scanner','ref-crossver')`), "SCAN_TARGET_MISMATCH");
  const scanInfectedResult = (await db.query(`select public.complete_document_scan('${scanInfectedJob.documentScanJobId}','infected','${scanInfectedSha}','test-scanner','ref-eicar-1') as r`)).rows[0].r;
  assert(scanInfectedResult.uploadStatus === "rejected", "An infected verdict did not reject the version.");
  await db.exec("reset role");
  const scanRejectedVersion = (await db.query(`select upload_status, rejected_reason from public.document_versions where id='${scanInfectedDoc.finalized.versionId}'`)).rows[0];
  assert(scanRejectedVersion.upload_status === "rejected" && scanRejectedVersion.rejected_reason === "MALWARE_DETECTED:ref-eicar-1",
    "The rejected version did not record why it was rejected.");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  await expectDatabaseError(
    () => db.query(`select public.deliver_document('${organization.organizationId}','${scanInfectedDoc.finalized.versionId}','resident_person','${invitedResidentPerson}','portal','scan-infect-deliv1')`),
    "DOCUMENT_NOT_DELIVERABLE",
  );
  // A rejected version can never be talked back into 'clean', even by a fresh job on the same row.
  await db.exec("reset role");
  await db.exec(`update private.document_scan_jobs set status='scanning', verdict=null, completed_at=null where id='${scanInfectedJob.documentScanJobId}'`);
  await db.exec("set role service_role");
  await expectDatabaseError(() => db.query(`select public.complete_document_scan('${scanInfectedJob.documentScanJobId}','clean','${scanInfectedSha}','test-scanner','ref-resurrect')`), "DOCUMENT_VERSION_NOT_SCANNABLE");

  // A failed scan ATTEMPT is not a verdict: the version falls back to quarantined, never to clean.
  const scanRetryDoc = await finalizeScannableDocument("Flaky notice", "flaky.pdf", scanRetrySha, "scan-retry0");
  await db.exec("reset role; set role service_role");
  const scanRetryClaim = (await db.query(`select public.claim_document_scan_jobs(10,'scan-run-000004') as r`)).rows[0].r;
  const scanRetryJob = scanRetryClaim.jobs.find((j) => j.documentVersionId === scanRetryDoc.finalized.versionId);
  const scanRetryFail = (await db.query(`select public.fail_document_scan('${scanRetryJob.documentScanJobId}','SCANNER_TIMEOUT',true) as r`)).rows[0].r;
  assert(scanRetryFail.status === "queued", "A retryable scan failure did not return the job to the queue.");
  await db.exec("reset role");
  const scanRetryState = (await db.query(`select
    (select upload_status from public.document_versions where id='${scanRetryDoc.finalized.versionId}') as version_status,
    (select available_at > now() from private.document_scan_jobs where id='${scanRetryJob.documentScanJobId}') as backed_off,
    (select attempts from private.document_scan_jobs where id='${scanRetryJob.documentScanJobId}') as attempts`)).rows[0];
  assert(scanRetryState.version_status === "quarantined" && scanRetryState.backed_off === true && scanRetryState.attempts === 1,
    "A failed scan attempt did not quarantine the version behind a backoff.");
  // Exhausting the retry budget dead-letters the job — and STILL leaves the document unusable.
  await db.exec(`update private.document_scan_jobs set attempts=max_attempts-1, available_at=now()-interval '1 minute' where id='${scanRetryJob.documentScanJobId}'`);
  await db.exec("set role service_role");
  const scanRetryClaim2 = (await db.query(`select public.claim_document_scan_jobs(10,'scan-run-000005') as r`)).rows[0].r;
  assert(scanRetryClaim2.jobs.some((j) => j.documentScanJobId === scanRetryJob.documentScanJobId), "The backed-off job did not become due again.");
  const scanDead = (await db.query(`select public.fail_document_scan('${scanRetryJob.documentScanJobId}','SCANNER_UNAVAILABLE',true) as r`)).rows[0].r;
  assert(scanDead.status === "dead_letter", "An exhausted scan job did not dead-letter.");
  const scanDeadReplay = (await db.query(`select public.fail_document_scan('${scanRetryJob.documentScanJobId}','SCANNER_UNAVAILABLE',true) as r`)).rows[0].r;
  assert(scanDeadReplay.duplicate === true, "Re-failing a dead-lettered scan job was not idempotent.");
  await db.exec("reset role");
  const scanDeadState = (await db.query(`select
    (select upload_status from public.document_versions where id='${scanRetryDoc.finalized.versionId}') as version_status,
    (select count(*)::integer from audit.audit_events where action_code='document.scanDeadLettered' and resource_id='${scanRetryDoc.finalized.versionId}') as audits`)).rows[0];
  assert(scanDeadState.version_status === "quarantined" && scanDeadState.audits === 1,
    "A dead-lettered scan left the version usable or wrote no incident audit.");

  // A worker that dies mid-scan must not strand its document in 'scanning' forever.
  const scanStallDoc = await finalizeScannableDocument("Stalled notice", "stalled.pdf", scanStallSha, "scan-stall0");
  await db.exec("reset role; set role service_role");
  const scanStallClaim = (await db.query(`select public.claim_document_scan_jobs(10,'scan-run-000006') as r`)).rows[0].r;
  const scanStallJob = scanStallClaim.jobs.find((j) => j.documentVersionId === scanStallDoc.finalized.versionId);
  await expectDatabaseError(() => db.query(`select public.requeue_stalled_document_scans(0)`), "INVALID_STALL_WINDOW");
  const scanNoStall = (await db.query(`select public.requeue_stalled_document_scans(30) as r`)).rows[0].r;
  assert(scanNoStall.requeued === 0, "The stall sweep requeued a freshly claimed job.");
  await db.exec("reset role");
  await db.exec(`update private.document_scan_jobs set claimed_at=now()-interval '2 hours' where id='${scanStallJob.documentScanJobId}'`);
  await db.exec("set role service_role");
  const scanSwept = (await db.query(`select public.requeue_stalled_document_scans(30) as r`)).rows[0].r;
  assert(scanSwept.requeued === 1 && scanSwept.deadLettered === 0, "The stall sweep did not requeue the abandoned scan.");
  await db.exec("reset role");
  const scanSweptState = (await db.query(`select
    (select status from private.document_scan_jobs where id='${scanStallJob.documentScanJobId}') as job_status,
    (select upload_status from public.document_versions where id='${scanStallDoc.finalized.versionId}') as version_status`)).rows[0];
  assert(scanSweptState.job_status === "queued" && scanSweptState.version_status === "quarantined",
    "The stall sweep left the job or its version in 'scanning'.");

  const scanLifecycle = {
    enqueued: (await db.query(`select count(*)::integer as c from private.document_scan_jobs where organization_id='${organization.organizationId}'`)).rows[0].c,
    cleanedByWorker: scanCleanDoc.finalized.versionId,
    rejectedByWorker: scanInfectedDoc.finalized.versionId,
    deadLettered: 1,
    stallSwept: 1,
  };

  // Document delivery & acknowledgement (phase_2_document_delivery). Operator delivers a finalized,
  // clean document version to a portal recipient identified by their active user_relationship; the
  // recipient records an append-only acknowledgement. Covers RLS isolation, replay, and the per-type
  // acknowledgement guard.
  // The delivered document is the one the SCAN WORKER cleaned above, not a hand-written 'clean' row:
  // file 27 §5.A1 forbids a manual upload_status edit standing in for the lifecycle.
  const deliveryDoc = scanCleanDoc.finalized.documentId;
  const deliveryVersion = scanCleanDoc.finalized.versionId;
  const deliveryQuarantineDoc = scanInfectedDoc.finalized.documentId;
  const deliveryQuarantineVersion = scanInfectedDoc.finalized.versionId;
  const deliveryOutsider = "e9000000-0000-4000-8000-0000000000d4";
  await db.exec(`reset role; insert into auth.users(id) values ('${deliveryOutsider}');`);

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  await expectDatabaseError(() => db.query(`select public.deliver_document('${organization.organizationId}','${deliveryVersion}','resident_person','${invitedResidentPerson}','carrier_pigeon','doc-deliver-badchan-1')`), "UNSUPPORTED_DELIVERY_CHANNEL");
  await expectDatabaseError(() => db.query(`select public.deliver_document('${organization.organizationId}','${deliveryVersion}',null,null,'portal','doc-deliver-norecip-1')`), "INVALID_DELIVERY_RECIPIENT");
  await expectDatabaseError(() => db.query(`select public.deliver_document('${organization.organizationId}','e9000000-0000-4000-8000-0000000000ff','resident_person','${invitedResidentPerson}','portal','doc-deliver-noverr-1')`), "DOCUMENT_VERSION_NOT_FOUND");
  await expectDatabaseError(() => db.query(`select public.deliver_document('${organization.organizationId}','${deliveryQuarantineVersion}','resident_person','${invitedResidentPerson}','portal','doc-deliver-quar-01')`), "DOCUMENT_NOT_DELIVERABLE");
  await expectDatabaseError(() => db.query(`select public.deliver_document('${organization.organizationId}','${deliveryVersion}','resident_person','00000000-0000-4000-8000-0000000000fe','portal','doc-deliver-norel-1')`), "DELIVERY_RECIPIENT_NOT_FOUND");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${deliveryOutsider}'`);
  await expectDatabaseError(() => db.query(`select public.deliver_document('${organization.organizationId}','${deliveryVersion}','resident_person','${invitedResidentPerson}','portal','doc-deliver-outsid-1')`), "PROPERTY_SCOPE_DENIED");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const documentDelivery = (await db.query(`select public.deliver_document('${organization.organizationId}','${deliveryVersion}','resident_person','${invitedResidentPerson}','portal','doc-deliver-0001') as result`)).rows[0].result;
  assert(documentDelivery.documentDeliveryId && documentDelivery.status === "delivered" && documentDelivery.recipientUserId === invitedResidentUser, "Document delivery did not create a portal delivery addressed to the resident.");
  const documentDeliveryReplay = (await db.query(`select public.deliver_document('${organization.organizationId}','${deliveryVersion}','resident_person','${invitedResidentPerson}','portal','doc-deliver-0001') as result`)).rows[0].result;
  assert(documentDeliveryReplay.documentDeliveryId === documentDelivery.documentDeliveryId, "Document delivery replay returned a different delivery.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${deliveryOutsider}'`);
  await expectDatabaseError(() => db.query(`select public.acknowledge_document_delivery('${organization.organizationId}','${documentDelivery.documentDeliveryId}','received','${"e".repeat(40)}',null,'doc-ack-forbid-01')`), "DOCUMENT_DELIVERY_FORBIDDEN");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${invitedResidentUser}'`);
  await expectDatabaseError(() => db.query(`select public.acknowledge_document_delivery('${organization.organizationId}','${documentDelivery.documentDeliveryId}','signed','${"e".repeat(40)}',null,'doc-ack-badtype-1')`), "INVALID_ACKNOWLEDGEMENT_TYPE");
  await expectDatabaseError(() => db.query(`select public.acknowledge_document_delivery('${organization.organizationId}','${documentDelivery.documentDeliveryId}','received','short',null,'doc-ack-badhash-1')`), "INVALID_EVIDENCE_HASH");
  await expectDatabaseError(() => db.query(`select public.acknowledge_document_delivery('${organization.organizationId}','e9000000-0000-4000-8000-0000000000fd','received','${"e".repeat(40)}',null,'doc-ack-nodel-01')`), "DOCUMENT_DELIVERY_NOT_FOUND");
  const documentAck = (await db.query(`select public.acknowledge_document_delivery('${organization.organizationId}','${documentDelivery.documentDeliveryId}','received','${"e".repeat(40)}','lease-v3','doc-ack-0001') as result`)).rows[0].result;
  assert(documentAck.acknowledgementId && documentAck.acknowledgementType === "received", "Recipient acknowledgement did not record.");
  const documentAckReplay = (await db.query(`select public.acknowledge_document_delivery('${organization.organizationId}','${documentDelivery.documentDeliveryId}','received','${"e".repeat(40)}','lease-v3','doc-ack-0001') as result`)).rows[0].result;
  assert(documentAckReplay.acknowledgementId === documentAck.acknowledgementId, "Acknowledgement replay returned a different ack.");
  await expectDatabaseError(() => db.query(`select public.acknowledge_document_delivery('${organization.organizationId}','${documentDelivery.documentDeliveryId}','received','${"e".repeat(40)}','lease-v3','doc-ack-dup-0001')`), "DOCUMENT_DELIVERY_ALREADY_ACKNOWLEDGED");
  const documentAckViewed = (await db.query(`select public.acknowledge_document_delivery('${organization.organizationId}','${documentDelivery.documentDeliveryId}','viewed','${"e".repeat(40)}',null,'doc-ack-viewed-01') as result`)).rows[0].result;
  assert(documentAckViewed.acknowledgementId && documentAckViewed.acknowledgementId !== documentAck.acknowledgementId, "A distinct acknowledgement type did not create a separate ack.");

  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${invitedResidentUser}'`);
  const residentDocReads = (await db.query(`select (select count(*)::integer from public.document_deliveries where id='${documentDelivery.documentDeliveryId}') as deliveries,(select count(*)::integer from public.document_acknowledgements where document_delivery_id='${documentDelivery.documentDeliveryId}') as acks`)).rows[0];
  assert(residentDocReads.deliveries === 1 && residentDocReads.acks === 2, "Recipient could not read their own delivery and acknowledgements.");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${deliveryOutsider}'`);
  const outsiderDocReads = (await db.query(`select (select count(*)::integer from public.document_deliveries where id='${documentDelivery.documentDeliveryId}') as deliveries,(select count(*)::integer from public.document_acknowledgements where document_delivery_id='${documentDelivery.documentDeliveryId}') as acks`)).rows[0];
  assert(outsiderDocReads.deliveries === 0 && outsiderDocReads.acks === 0, "An outsider read another member's document delivery or acknowledgements.");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const managerDocReads = (await db.query(`select (select count(*)::integer from public.document_deliveries where id='${documentDelivery.documentDeliveryId}') as deliveries,(select count(*)::integer from public.document_acknowledgements where document_delivery_id='${documentDelivery.documentDeliveryId}') as acks`)).rows[0];
  assert(managerDocReads.deliveries === 1 && managerDocReads.acks === 2, "The managing operator could not read the delivery and acknowledgements.");

  // The delivery grants its recipient read on the (property-scoped) delivered document + version via
  // the documents_scoped_read "delivered to me" clause — but not on documents never delivered to them,
  // and never to an outsider. deliveryDoc/deliveryQuarantineDoc are both property-scoped with no tenancy.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${invitedResidentUser}'`);
  const recipientDocVisibility = (await db.query(`select
    (select count(*)::integer from public.documents where id='${deliveryDoc}') as delivered_doc,
    (select count(*)::integer from public.document_versions where id='${deliveryVersion}') as delivered_version,
    (select count(*)::integer from public.documents where id='${deliveryQuarantineDoc}') as undelivered_doc`)).rows[0];
  assert(recipientDocVisibility.delivered_doc === 1 && recipientDocVisibility.delivered_version === 1 && recipientDocVisibility.undelivered_doc === 0,
    "Delivery did not grant the recipient read on exactly the delivered document.");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${deliveryOutsider}'`);
  const outsiderDocVisibility = (await db.query(`select (select count(*)::integer from public.documents where id='${deliveryDoc}') as delivered_doc`)).rows[0];
  assert(outsiderDocVisibility.delivered_doc === 0, "An outsider read a document delivered to another recipient.");

  await db.exec("reset role");
  const documentDeliveryTrace = (await db.query(`select
    (select count(*)::integer from audit.audit_events where action_code='document.delivered' and actor_type='user' and resource_id='${documentDelivery.documentDeliveryId}') as delivered_audits,
    (select count(*)::integer from audit.audit_events where action_code='document.acknowledged' and actor_type='user' and organization_id='${organization.organizationId}') as acknowledged_audits,
    (select count(*)::integer from private.outbox_events where event_type='document.delivered' and aggregate_id='${documentDelivery.documentDeliveryId}') as delivered_events,
    (select count(*)::integer from private.outbox_events where event_type='document.acknowledged' and organization_id='${organization.organizationId}') as acknowledged_events`)).rows[0];
  assert(documentDeliveryTrace.delivered_audits === 1 && documentDeliveryTrace.acknowledged_audits === 2 && documentDeliveryTrace.delivered_events === 1 && documentDeliveryTrace.acknowledged_events === 2, "Document delivery/acknowledgement trace counts are wrong.");

  // ── Court-defensible e-signature (phase_2_document_signatures) ───────────────────────────────────
  // The addressed recipient signs the delivered, clean document. The command must capture ESIGN consent
  // + intent + attribution (IP parsed from the forwarded-for list, user agent, and the SERVER's own
  // content hash — never a client-supplied one) and a tamper-evident seal that recomputes from the row.
  const signIp = "203.0.113.7, 70.41.3.18";
  const signUa = "Mozilla/5.0 (Test) CrecySign/1.0";
  const signIntent = "I have read and agree to this document, and I intend my electronic signature to bind me to it.";
  // A manager who is not the addressed recipient cannot sign on the recipient's behalf.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  await expectDatabaseError(() => db.query(`select public.sign_document('${organization.organizationId}','${documentDelivery.documentDeliveryId}','Manager Impostor',true,'esign_consent@1.0.0#deadbeef',true,'${signIntent}','${signIp}','${signUa}','doc-sign-forbid-1')`), "DOCUMENT_DELIVERY_FORBIDDEN");
  // Consent and intent are mandatory; a real name is required.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${invitedResidentUser}'`);
  await expectDatabaseError(() => db.query(`select public.sign_document('${organization.organizationId}','${documentDelivery.documentDeliveryId}','Jordan Rivera',false,'esign_consent@1.0.0#deadbeef',true,'${signIntent}','${signIp}','${signUa}','doc-sign-noconsent')`), "ESIGN_CONSENT_REQUIRED");
  await expectDatabaseError(() => db.query(`select public.sign_document('${organization.organizationId}','${documentDelivery.documentDeliveryId}','Jordan Rivera',true,'esign_consent@1.0.0#deadbeef',false,'${signIntent}','${signIp}','${signUa}','doc-sign-noint-01')`), "SIGNING_INTENT_REQUIRED");
  await expectDatabaseError(() => db.query(`select public.sign_document('${organization.organizationId}','${documentDelivery.documentDeliveryId}','J',true,'esign_consent@1.0.0#deadbeef',true,'${signIntent}','${signIp}','${signUa}','doc-sign-noname-1')`), "SIGNER_NAME_REQUIRED");

  const signature = (await db.query(`select public.sign_document('${organization.organizationId}','${documentDelivery.documentDeliveryId}','Jordan Q. Rivera',true,'esign_consent@1.0.0#deadbeef',true,'${signIntent}','${signIp}','${signUa}','doc-sign-0001') as result`)).rows[0].result;
  assert(signature.signatureId && /^[0-9A-F]{12}$/.test(signature.verificationCode) && /^[0-9a-f]{64}$/.test(signature.documentSha256) && signature.signerName === "Jordan Q. Rivera", "Signature did not return a certificate payload.");
  // Idempotent replay returns the same signature; a fresh key on an already-signed delivery is refused.
  const signatureReplay = (await db.query(`select public.sign_document('${organization.organizationId}','${documentDelivery.documentDeliveryId}','Jordan Q. Rivera',true,'esign_consent@1.0.0#deadbeef',true,'${signIntent}','${signIp}','${signUa}','doc-sign-0001') as result`)).rows[0].result;
  assert(signatureReplay.signatureId === signature.signatureId, "Signature replay returned a different signature.");
  await expectDatabaseError(() => db.query(`select public.sign_document('${organization.organizationId}','${documentDelivery.documentDeliveryId}','Jordan Q. Rivera',true,'esign_consent@1.0.0#deadbeef',true,'I agree again.','${signIp}','${signUa}','doc-sign-again-1')`), "DOCUMENT_ALREADY_SIGNED");

  await db.exec("reset role");
  const signEvidence = (await db.query(`select
    s.document_sha256 = (select v.sha256_hex from public.document_versions v where v.id='${deliveryVersion}') as hash_matches_version,
    host(s.ip_address) as ip,
    s.user_agent as ua,
    s.consent_record_id is not null as has_consent,
    s.first_viewed_at is not null as has_view,
    s.delivered_at is not null as has_delivered,
    (select count(*)::integer from public.consent_records c where c.id=s.consent_record_id and c.consent_type='electronic_signature' and c.purpose_code='document_signature' and c.status='granted') as consent_rows,
    (select count(*)::integer from public.document_acknowledgements a where a.document_delivery_id='${documentDelivery.documentDeliveryId}' and a.user_id='${invitedResidentUser}' and a.acknowledgement_type='accepted') as accepted_acks,
    s.signature_seal = encode(sha256(convert_to(concat_ws('|',
      s.id, s.organization_id, s.document_delivery_id, s.document_version_id, s.document_sha256,
      s.signer_user_id, s.signer_name, coalesce(s.signer_email,''), s.intent_statement, s.esign_consent_version, s.consent_record_id,
      coalesce(host(s.ip_address),''), coalesce(s.user_agent,''), coalesce(s.auth_assurance_level,''),
      to_char(s.signed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), s.correlation_id
    ),'UTF8')),'hex') as seal_ok
    from public.document_signatures s where s.id='${signature.signatureId}'`)).rows[0];
  assert(signEvidence.hash_matches_version === true, "Signature bound a hash that is not the delivered version's own content hash.");
  assert(signEvidence.ip === "203.0.113.7", "Signature did not parse the client IP from the forwarded-for list.");
  assert(signEvidence.ua === signUa, "Signature did not capture the user agent.");
  assert(signEvidence.has_consent === true && signEvidence.consent_rows === 1, "Signature did not record an ESIGN electronic-signature consent.");
  assert(signEvidence.has_view === true && signEvidence.has_delivered === true, "Signature did not capture the delivered/viewed chain of custody.");
  assert(signEvidence.accepted_acks === 1, "Signature did not record the backward-compatible accepted acknowledgement.");
  assert(signEvidence.seal_ok === true, "The tamper-evident seal does not recompute from the stored signature row.");

  const signatureTrace = (await db.query(`select
    (select count(*)::integer from audit.audit_events where action_code='document.signed' and resource_id='${signature.signatureId}' and ip_hash is not null) as signed_audits,
    (select count(*)::integer from private.outbox_events where event_type='document.signed' and aggregate_id='${signature.signatureId}') as signed_events`)).rows[0];
  assert(signatureTrace.signed_audits === 1 && signatureTrace.signed_events === 1, "Signature audit/outbox trace (with ip_hash populated) is wrong.");

  // RLS: the signer reads their own signature, an outsider reads none, the managing operator reads it.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${invitedResidentUser}'`);
  assert((await db.query(`select count(*)::integer as n from public.document_signatures where id='${signature.signatureId}'`)).rows[0].n === 1, "Signer could not read their own signature.");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${deliveryOutsider}'`);
  assert((await db.query(`select count(*)::integer as n from public.document_signatures where id='${signature.signatureId}'`)).rows[0].n === 0, "An outsider read another member's signature.");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  assert((await db.query(`select count(*)::integer as n from public.document_signatures where id='${signature.signatureId}'`)).rows[0].n === 1, "The managing operator could not read the signature.");
  // Append-only from the browser: authenticated holds no UPDATE or DELETE privilege on the evidence.
  await expectDatabaseError(() => db.query(`update public.document_signatures set signer_name='Tampered' where id='${signature.signatureId}'`), "permission denied");
  await expectDatabaseError(() => db.query(`delete from public.document_signatures where id='${signature.signatureId}'`), "permission denied");

  // ── §3 Occupied-portfolio import — occupied-lease leg (phase_3_occupied_lease_import) ────────────
  // An operator imports an OCCUPIED unit against an already-imported unit: one row activates a lease —
  // household + tenancy + rent schedule + a balanced opening receivable — so the tenancy is operational
  // (its next recurring charge is generatable) and the opening ledger balances (1100 DR / 3900 CR).
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const occUnit = (await db.query(`select public.create_unit('${organization.organizationId}','${property.propertyId}',null,'201','Apartment',2,1,900,'finance-occ-unit-0001') as result`)).rows[0].result;
  const occSourceDoc = "ea000000-0000-4000-8000-0000000000f1";
  const occSourceVersion = "ea000000-0000-4000-8000-0000000000f2";
  await db.exec(`reset role;
    insert into public.documents(id,organization_id,document_type,title,source,status,operator_supplied_unverified,created_by)
    values ('${occSourceDoc}','${organization.organizationId}','portfolio_import','Occupied roster','operator_supplied','active',true,'${admin}');
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
    values ('${occSourceVersion}','${organization.organizationId}','${occSourceDoc}',1,'private-documents','organizations/${organization.organizationId}/organization/${organization.organizationId}/${occSourceVersion}/occupied.csv','text/csv',256,'${"d".repeat(64)}','occupied.csv','${admin}','clean');
    set role authenticated; set request.jwt.claim.sub='${admin}';`);

  const occHeaders = ["Property","Address","City","Country","Unit","First","Last","Email","Start","Rent","Freq","Currency","Opening"];
  const occRows = [{ Property: "Maple Court", Address: "100 Main Street", City: "Richmond", Country: "US", Unit: "201", First: "Dana", Last: "Rivera", Email: "dana.rivera@example.test", Start: "2026-08-01", Rent: "120000", Freq: "monthly", Currency: "USD", Opening: "150000" }];
  const occMapping = { propertyName: "Property", addressLine1: "Address", locality: "City", countryCode: "Country", unitCode: "Unit", primaryFirstName: "First", primaryLastName: "Last", primaryEmail: "Email", leaseStartDate: "Start", rentAmountMinor: "Rent", rentFrequency: "Freq", currencyCode: "Currency", openingBalanceMinor: "Opening" };
  const occOptions = { dedupeMode: "strict", dateLocale: "en-US" };

  const occJob = (await db.query(`select public.create_import_job('${organization.organizationId}','leases','${occSourceDoc}','${occSourceVersion}','${JSON.stringify(occHeaders)}'::jsonb,'${JSON.stringify(occRows)}'::jsonb,'occupied-import-0001') as result`)).rows[0].result.importJobId;
  const occJobReplay = (await db.query(`select public.create_import_job('${organization.organizationId}','leases','${occSourceDoc}','${occSourceVersion}','${JSON.stringify(occHeaders)}'::jsonb,'${JSON.stringify(occRows)}'::jsonb,'occupied-import-0001') as result`)).rows[0].result.importJobId;
  assert(occJob === occJobReplay, "Occupied-import create replay returned a different job.");
  const occValidation = (await db.query(`select public.validate_occupied_import('${occJob}','${JSON.stringify(occMapping)}'::jsonb,'${JSON.stringify(occOptions)}'::jsonb) as result`)).rows[0].result;
  assert(occValidation.status === "ready" && occValidation.totals.creates === 1 && occValidation.totals.errors === 0, "Valid occupied-lease row did not reach ready with one create.");
  const occCommitted = (await db.query(`select public.commit_occupied_import('${occJob}','${occValidation.validationHash}') as result`)).rows[0].result;
  assert(occCommitted.status === "completed" && occCommitted.committed.tenancies === 1 && occCommitted.committed.openingBalances === 1, "Occupied import did not activate exactly one tenancy with an opening balance.");
  const occCommitReplay = (await db.query(`select public.commit_occupied_import('${occJob}','${occValidation.validationHash}') as result`)).rows[0].result;
  assert(occCommitReplay.reportDocumentId === occCommitted.reportDocumentId, "Occupied-import commit replay returned a different report document.");

  await db.exec("reset role");
  const occTenancy = (await db.query(`select t.id, t.status, cs.id as schedule_id
    from public.tenancies t join public.charge_schedules cs on cs.tenancy_id=t.id
    where t.unit_id='${occUnit.unitId}' and t.status='active'`)).rows[0];
  assert(occTenancy && occTenancy.status === "active" && occTenancy.schedule_id, "Occupied import did not create an active tenancy with a rent schedule.");
  const occLedger = (await db.query(`select
    coalesce(sum(je.debit_minor) filter (where la.account_code='1100'),0)::bigint as ar_debit,
    coalesce(sum(je.credit_minor) filter (where la.account_code='3900'),0)::bigint as equity_credit,
    coalesce(sum(je.debit_minor),0)::bigint as total_debit,
    coalesce(sum(je.credit_minor),0)::bigint as total_credit
    from public.journal_transactions jt
    join public.journal_entries je on je.journal_transaction_id=jt.id
    join public.ledger_accounts la on la.id=je.ledger_account_id
    where jt.source_type='tenancy' and jt.source_id='${occTenancy.id}' and jt.transaction_type='opening_balance'`)).rows[0];
  assert(Number(occLedger.ar_debit) === 150000 && Number(occLedger.equity_credit) === 150000, "Opening receivable did not post 150000 to 1100 DR / 3900 CR.");
  assert(Number(occLedger.total_debit) === Number(occLedger.total_credit), "Occupied-import opening journal is unbalanced.");

  // The tenancy is operational: its next recurring rent charge is generatable (service_role worker).
  await db.exec("reset role; set role service_role");
  const occCharge = (await db.query(`select public.generate_recurring_charges('2026-08-01',array['${occTenancy.schedule_id}']::uuid[],'occupied-charge-gen-0001') as result`)).rows[0].result;
  assert(occCharge.generatedCount >= 1, "The imported tenancy could not generate its first recurring rent charge.");

  // A row referencing an unknown property is a per-row error and blocks commit (no partial writes).
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const occBadRows = [{ Property: "Nonexistent Manor", Address: "999 Nowhere Rd", City: "Richmond", Country: "US", Unit: "999", First: "Sam", Last: "Doe", Email: "", Start: "2026-08-01", Rent: "100000", Freq: "monthly", Currency: "USD", Opening: "0" }];
  const occBadJob = (await db.query(`select public.create_import_job('${organization.organizationId}','leases','${occSourceDoc}','${occSourceVersion}','${JSON.stringify(occHeaders)}'::jsonb,'${JSON.stringify(occBadRows)}'::jsonb,'occupied-import-bad-1') as result`)).rows[0].result.importJobId;
  const occBadValidation = (await db.query(`select public.validate_occupied_import('${occBadJob}','${JSON.stringify(occMapping)}'::jsonb,'${JSON.stringify(occOptions)}'::jsonb) as result`)).rows[0].result;
  assert(occBadValidation.status === "mapping" && occBadValidation.totals.errors === 1, "Unknown-property occupied row was not flagged as an error.");
  await expectDatabaseError(() => db.query(`select public.commit_occupied_import('${occBadJob}','${occBadValidation.validationHash}')`), "IMPORT_NOT_READY");

  // ── Single-pass combined import (phase_3_combined_import) ───────────────────────────────────────
  // The real onboarding artifact is ONE spreadsheet: unit, resident, rent, balance. This leg creates
  // the property and unit AND activates the tenancy from a single row, so the portfolio is operational
  // after one commit. Both rows below name a property that does NOT exist yet.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const cmbSourceDoc = "ea000000-0000-4000-8000-0000000000c1";
  const cmbSourceVersion = "ea000000-0000-4000-8000-0000000000c2";
  await db.exec(`reset role;
    insert into public.documents(id,organization_id,document_type,title,source,status,operator_supplied_unverified,created_by)
    values ('${cmbSourceDoc}','${organization.organizationId}','portfolio_import','Combined roster','operator_supplied','active',true,'${admin}');
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
    values ('${cmbSourceVersion}','${organization.organizationId}','${cmbSourceDoc}',1,'private-documents','organizations/${organization.organizationId}/organization/${organization.organizationId}/${cmbSourceVersion}/combined.csv','text/csv',512,'${"f".repeat(64)}','combined.csv','${admin}','clean');
    set role authenticated; set request.jwt.claim.sub='${admin}';`);

  const cmbHeaders = ["Property","Type","Address","City","State","Postal","Country","TZ","Unit","UnitType","Beds","Baths","Sqft","First","Last","Email","Start","Rent","Freq","Currency","Opening"];
  const cmbRow = (unit, first, last, opening) => ({
    Property: "Birch Terrace", Type: "multifamily", Address: "500 Birch Avenue", City: "Norfolk", State: "VA", Postal: "23510",
    Country: "US", TZ: "America/New_York", Unit: unit, UnitType: "Apartment", Beds: "2", Baths: "1", Sqft: "780",
    First: first, Last: last, Email: `${first.toLowerCase()}.${last.toLowerCase()}@example.test`,
    Start: "2026-08-01", Rent: "135000", Freq: "monthly", Currency: "USD", Opening: opening,
  });
  const cmbMapping = {
    propertyName: "Property", propertyType: "Type", addressLine1: "Address", locality: "City", subdivisionCode: "State",
    postalCode: "Postal", countryCode: "Country", timeZone: "TZ", unitCode: "Unit", unitType: "UnitType",
    bedrooms: "Beds", bathrooms: "Baths", squareFeet: "Sqft", primaryFirstName: "First", primaryLastName: "Last",
    primaryEmail: "Email", leaseStartDate: "Start", rentAmountMinor: "Rent", rentFrequency: "Freq",
    currencyCode: "Currency", openingBalanceMinor: "Opening",
  };
  const cmbOptions = { dedupeMode: "strict", dateLocale: "en-US" };
  const cmbRows = [cmbRow("A1", "Noor", "Haddad", "90000"), cmbRow("A2", "Iris", "Okafor", "0")];

  const cmbJob = (await db.query(`select public.create_import_job('${organization.organizationId}','combined','${cmbSourceDoc}','${cmbSourceVersion}','${JSON.stringify(cmbHeaders)}'::jsonb,'${JSON.stringify(cmbRows)}'::jsonb,'combined-import-0001') as result`)).rows[0].result.importJobId;
  const cmbValidation = (await db.query(`select public.validate_combined_import('${cmbJob}','${JSON.stringify(cmbMapping)}'::jsonb,'${JSON.stringify(cmbOptions)}'::jsonb) as result`)).rows[0].result;
  assert(cmbValidation.status === "ready" && cmbValidation.totals.creates === 2 && cmbValidation.totals.errors === 0, "Two valid combined rows did not reach ready.");
  assert(cmbValidation.totals.newUnits === 2, "The combined validation did not count both units as new seats.");
  await expectDatabaseError(() => db.query(`select public.commit_combined_import('${cmbJob}','${"0".repeat(64)}')`), "VALIDATION_HASH_CONFLICT");
  const cmbCommitted = (await db.query(`select public.commit_combined_import('${cmbJob}','${cmbValidation.validationHash}') as result`)).rows[0].result;
  assert(cmbCommitted.status === "completed", "The combined import did not complete.");
  assert(cmbCommitted.committed.properties === 1 && cmbCommitted.committed.units === 2 && cmbCommitted.committed.tenancies === 2 && cmbCommitted.committed.openingBalances === 1,
    "The combined commit did not create one property, two units, two tenancies, and one opening balance.");
  const cmbReplay = (await db.query(`select public.commit_combined_import('${cmbJob}','${cmbValidation.validationHash}') as result`)).rows[0].result;
  assert(cmbReplay.reportDocumentId === cmbCommitted.reportDocumentId, "Combined-import commit replay returned a different report document.");

  // Both rows named one property, so exactly ONE property exists — the second row reused the first
  // row's freshly created property rather than duplicating it.
  await db.exec("reset role");
  const cmbProperty = (await db.query(`select id,status from public.properties
    where organization_id='${organization.organizationId}' and lower(name)='birch terrace'`)).rows;
  assert(cmbProperty.length === 1, "The combined import duplicated the property across rows.");
  const cmbUnits = (await db.query(`select count(*)::integer as c from public.units where property_id='${cmbProperty[0].id}'`)).rows[0].c;
  assert(cmbUnits === 2, "The combined import did not create both units under the shared property.");

  // Each row is fully operational: active tenancy, household with a primary member, armed rent schedule.
  // Keyed by unit code, not array position: both rows share a possession_start, so ordering by date
  // would not deterministically identify which tenancy is A1 and which is A2.
  const cmbTenancies = (await db.query(`select u.unit_code, t.id, t.status, cs.id as schedule_id, cs.next_run_on, hm.is_primary_contact
    from public.tenancies t
    join public.units u on u.id=t.unit_id
    join public.charge_schedules cs on cs.tenancy_id=t.id
    join public.household_members hm on hm.household_id=t.household_id
    where t.property_id='${cmbProperty[0].id}' order by u.unit_code`)).rows;
  const cmbTenancyByUnit = Object.fromEntries(cmbTenancies.map((t) => [t.unit_code, t]));
  assert(cmbTenancyByUnit.A1 && cmbTenancyByUnit.A2, "The combined import did not produce a tenancy for each imported unit.");
  assert(cmbTenancies.length === 2 && cmbTenancies.every((t) => t.status === "active" && t.schedule_id && t.is_primary_contact === true),
    "A combined-imported row did not yield an active tenancy with a rent schedule and a primary household member.");

  // The opening receivable is balanced 1100 DR / 3900 CR, and the zero-balance row posts NO journal.
  const cmbLedger = (await db.query(`select
    coalesce(sum(je.debit_minor) filter (where la.account_code='1100'),0)::bigint as ar_debit,
    coalesce(sum(je.credit_minor) filter (where la.account_code='3900'),0)::bigint as equity_credit,
    coalesce(sum(je.debit_minor),0)::bigint as total_debit,
    coalesce(sum(je.credit_minor),0)::bigint as total_credit,
    count(distinct jt.id)::integer as transactions
    from public.journal_transactions jt
    join public.journal_entries je on je.journal_transaction_id=jt.id
    join public.ledger_accounts la on la.id=je.ledger_account_id
    where jt.transaction_type='opening_balance' and jt.metadata->>'importJobId'='${cmbJob}'`)).rows[0];
  assert(Number(cmbLedger.ar_debit) === 90000 && Number(cmbLedger.equity_credit) === 90000, "The combined opening receivable did not post 90000 to 1100 DR / 3900 CR.");
  assert(Number(cmbLedger.total_debit) === Number(cmbLedger.total_credit), "The combined opening journal is unbalanced.");
  assert(cmbLedger.transactions === 1, "A zero opening balance still posted a journal transaction.");

  // Operational end state: the imported tenancy generates its first recurring rent charge.
  await db.exec("reset role; set role service_role");
  const cmbCharge = (await db.query(`select public.generate_recurring_charges('2026-08-01',array['${cmbTenancyByUnit.A1.schedule_id}']::uuid[],'combined-charge-gen-0001') as result`)).rows[0].result;
  assert(cmbCharge.generatedCount >= 1, "A combined-imported tenancy could not generate its first recurring rent charge.");

  // Two rows for the same unit would activate overlapping tenancies; that is always an error.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const cmbDupRows = [cmbRow("B1", "Ada", "Stone", "0"), cmbRow("B1", "Leo", "Stone", "0")];
  const cmbDupJob = (await db.query(`select public.create_import_job('${organization.organizationId}','combined','${cmbSourceDoc}','${cmbSourceVersion}','${JSON.stringify(cmbHeaders)}'::jsonb,'${JSON.stringify(cmbDupRows)}'::jsonb,'combined-import-dup-1') as result`)).rows[0].result.importJobId;
  const cmbDupValidation = (await db.query(`select public.validate_combined_import('${cmbDupJob}','${JSON.stringify(cmbMapping)}'::jsonb,'${JSON.stringify(cmbOptions)}'::jsonb) as result`)).rows[0].result;
  assert(cmbDupValidation.status === "mapping" && cmbDupValidation.totals.errors === 1, "A repeated unit in one combined file was not rejected.");
  assert(JSON.stringify(cmbDupValidation.errors).includes("DUPLICATE_UNIT"), "The repeated-unit row did not raise DUPLICATE_UNIT.");
  await expectDatabaseError(() => db.query(`select public.commit_combined_import('${cmbDupJob}','${cmbDupValidation.validationHash}')`), "IMPORT_NOT_READY");

  // Re-importing a unit that is ALREADY occupied is rejected rather than double-booked.
  const cmbOverlapRows = [cmbRow("A1", "Mona", "Vale", "0")];
  const cmbOverlapJob = (await db.query(`select public.create_import_job('${organization.organizationId}','combined','${cmbSourceDoc}','${cmbSourceVersion}','${JSON.stringify(cmbHeaders)}'::jsonb,'${JSON.stringify(cmbOverlapRows)}'::jsonb,'combined-import-overlap-1') as result`)).rows[0].result.importJobId;
  const cmbOverlapValidation = (await db.query(`select public.validate_combined_import('${cmbOverlapJob}','${JSON.stringify(cmbMapping)}'::jsonb,'${JSON.stringify(cmbOptions)}'::jsonb) as result`)).rows[0].result;
  assert(cmbOverlapValidation.status === "mapping" && JSON.stringify(cmbOverlapValidation.errors).includes("TENANCY_OVERLAP"),
    "Importing into an already-occupied unit was not rejected.");

  // Seat accounting: a row that REUSES an existing unit must consume no new unit seat. Pinned at the
  // plan boundary, because with headroom an over-count is invisible — and an over-count would refuse a
  // perfectly legal import with PLAN_LIMIT_EXCEEDED.
  const reuseUnit = (await db.query(`select public.create_unit('${organization.organizationId}','${property.propertyId}',null,'301','Apartment',1,1,600,'finance-reuse-unit-0001') as result`)).rows[0].result;
  const cmbReuseRows = [{
    Property: "Maple Court", Type: "multifamily", Address: "100 Main Street", City: "Richmond", State: "VA", Postal: "23220",
    Country: "US", TZ: "America/New_York", Unit: "301", UnitType: "Apartment", Beds: "1", Baths: "1", Sqft: "600",
    First: "Rae", Last: "Kimura", Email: "rae.kimura@example.test",
    Start: "2026-08-01", Rent: "99000", Freq: "monthly", Currency: "USD", Opening: "0",
  }];
  const cmbReuseJob = (await db.query(`select public.create_import_job('${organization.organizationId}','combined','${cmbSourceDoc}','${cmbSourceVersion}','${JSON.stringify(cmbHeaders)}'::jsonb,'${JSON.stringify(cmbReuseRows)}'::jsonb,'combined-import-reuse-1') as result`)).rows[0].result.importJobId;
  const cmbReuseValidation = (await db.query(`select public.validate_combined_import('${cmbReuseJob}','${JSON.stringify(cmbMapping)}'::jsonb,'${JSON.stringify(cmbOptions)}'::jsonb) as result`)).rows[0].result;
  assert(cmbReuseValidation.status === "ready" && cmbReuseValidation.totals.newUnits === 0, "A row reusing an existing unit was counted as a new unit seat.");

  // Squeeze the plan limit to exactly the units that already exist: a zero-new-seat import must still
  // commit, and any genuinely new unit must be refused.
  await db.exec("reset role");
  const unitsNow = (await db.query(`select count(*)::integer as c from public.units
    where organization_id='${organization.organizationId}' and operational_status<>'retired' and archived_at is null`)).rows[0].c;
  await db.exec(`update public.plan_entitlements set limit_value=${unitsNow} where plan_code='growth' and feature_code='core.unit'`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const cmbReuseCommitted = (await db.query(`select public.commit_combined_import('${cmbReuseJob}','${cmbReuseValidation.validationHash}') as result`)).rows[0].result;
  assert(cmbReuseCommitted.status === "completed" && cmbReuseCommitted.committed.units === 0 && cmbReuseCommitted.committed.tenancies === 1,
    "Reusing an existing unit at the exact plan limit was refused — new-unit seats are being over-counted.");
  await db.exec("reset role");
  const reuseTenancy = (await db.query(`select count(*)::integer as c from public.tenancies where unit_id='${reuseUnit.unitId}' and status='active'`)).rows[0].c;
  assert(reuseTenancy === 1, "The reuse row did not activate a tenancy on the existing unit.");

  // Same limit, but this row needs a genuinely new unit: refused, and nothing is written.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const cmbOverLimitRows = [cmbRow("C9", "Zed", "Marsh", "0")];
  const cmbOverLimitJob = (await db.query(`select public.create_import_job('${organization.organizationId}','combined','${cmbSourceDoc}','${cmbSourceVersion}','${JSON.stringify(cmbHeaders)}'::jsonb,'${JSON.stringify(cmbOverLimitRows)}'::jsonb,'combined-import-overlimit-1') as result`)).rows[0].result.importJobId;
  const cmbOverLimitValidation = (await db.query(`select public.validate_combined_import('${cmbOverLimitJob}','${JSON.stringify(cmbMapping)}'::jsonb,'${JSON.stringify(cmbOptions)}'::jsonb) as result`)).rows[0].result;
  assert(cmbOverLimitValidation.status === "ready", "The over-limit fixture did not validate.");
  const cmbOverLimitCommit = (await db.query(`select public.commit_combined_import('${cmbOverLimitJob}','${cmbOverLimitValidation.validationHash}') as result`)).rows[0].result;
  assert(cmbOverLimitCommit.status === "failed" && cmbOverLimitCommit.error === "PLAN_LIMIT_EXCEEDED", "A combined import past the unit limit was not refused.");
  await db.exec("reset role");
  const overLimitUnits = (await db.query(`select count(*)::integer as c from public.units u
    join public.properties p on p.id=u.property_id
    where p.organization_id='${organization.organizationId}' and lower(u.unit_code)='c9'`)).rows[0].c;
  assert(overLimitUnits === 0, "A refused over-limit import still wrote a unit — the commit is not atomic.");
  await db.exec(`update public.plan_entitlements set limit_value=50 where plan_code='growth' and feature_code='core.unit'`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);

  // ── True .xlsx sources (phase_3_xlsx_source_documents) ──────────────────────────────────────────
  // The mime allowlist is enforced in five places; these assertions cover the two SQL gates, without
  // which an operator could upload nothing and create_import_job would reject the version anyway.
  const xlsxMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const xlsxGrant = (await db.query(`select public.create_document_upload_grant(
    '${organization.organizationId}','organization','${organization.organizationId}','portfolio_import','Roster workbook','roster.xlsx','${xlsxMime}',4096,'xlsx-upload-grant-0001'
  ) as result`)).rows[0].result;
  assert(xlsxGrant.grantId && xlsxGrant.storagePath, "An .xlsx upload grant was refused by the mime allowlist.");
  await expectDatabaseError(() => db.query(`select public.create_document_upload_grant(
    '${organization.organizationId}','organization','${organization.organizationId}','portfolio_import','Executable','payload.exe','application/x-msdownload',4096,'xlsx-upload-grant-bad-1'
  )`), "MIME_TYPE_NOT_ALLOWED");
  await db.exec("reset role");
  const bucketMimes = (await db.query(`select allowed_mime_types from storage.buckets where id='private-documents'`)).rows[0].allowed_mime_types;
  assert(Array.isArray(bucketMimes) && bucketMimes.includes(xlsxMime), "The storage bucket still rejects .xlsx uploads.");

  // An .xlsx source document is accepted by create_import_job exactly like a CSV one.
  const xlsxDoc = "ea000000-0000-4000-8000-0000000000e1";
  const xlsxVersion = "ea000000-0000-4000-8000-0000000000e2";
  await db.exec(`insert into public.documents(id,organization_id,document_type,title,source,status,operator_supplied_unverified,created_by)
    values ('${xlsxDoc}','${organization.organizationId}','portfolio_import','Roster workbook','operator_supplied','active',true,'${admin}');
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
    values ('${xlsxVersion}','${organization.organizationId}','${xlsxDoc}',1,'private-documents','organizations/${organization.organizationId}/organization/${organization.organizationId}/${xlsxVersion}/roster.xlsx','${xlsxMime}',4096,'${"9".repeat(64)}','roster.xlsx','${admin}','clean');`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const xlsxJob = (await db.query(`select public.create_import_job('${organization.organizationId}','combined','${xlsxDoc}','${xlsxVersion}','${JSON.stringify(cmbHeaders)}'::jsonb,'${JSON.stringify([cmbRow("X1", "Ivy", "Nakamura", "0")])}'::jsonb,'xlsx-import-0001') as result`)).rows[0].result;
  assert(xlsxJob.importJobId && xlsxJob.status === "mapping", "An .xlsx-backed import job was refused by create_import_job.");

  // ── Residents leg: multi-member households (phase_3_resident_and_balance_imports) ───────────────
  // The lease-bearing legs create a household with exactly ONE member. Real households have
  // co-residents; this leg adds them to a tenancy that already exists.
  const resHeaders = ["Property","Address","City","Country","Unit","First","Last","Email","Phone","Responsible","Starts"];
  const resRows = [
    { Property: "Birch Terrace", Address: "500 Birch Avenue", City: "Norfolk", Country: "US", Unit: "A1", First: "Sam", Last: "Haddad", Email: "sam.haddad@example.test", Phone: "+14155550188", Responsible: "true", Starts: "2026-08-01" },
    { Property: "Birch Terrace", Address: "500 Birch Avenue", City: "Norfolk", Country: "US", Unit: "A1", First: "Kai", Last: "Haddad", Email: "kai.haddad@example.test", Phone: "", Responsible: "false", Starts: "2026-08-01" },
  ];
  const resMapping = { propertyName: "Property", addressLine1: "Address", locality: "City", countryCode: "Country", unitCode: "Unit", firstName: "First", lastName: "Last", email: "Email", phone: "Phone", financiallyResponsible: "Responsible", startsOn: "Starts" };
  const resJob = (await db.query(`select public.create_import_job('${organization.organizationId}','residents','${cmbSourceDoc}','${cmbSourceVersion}','${JSON.stringify(resHeaders)}'::jsonb,'${JSON.stringify(resRows)}'::jsonb,'resident-import-0001') as result`)).rows[0].result.importJobId;
  const resValidation = (await db.query(`select public.validate_resident_import('${resJob}','${JSON.stringify(resMapping)}'::jsonb,'${JSON.stringify(cmbOptions)}'::jsonb) as result`)).rows[0].result;
  assert(resValidation.status === "ready" && resValidation.totals.creates === 2, "Two co-resident rows did not validate against the existing tenancy.");
  const resCommitted = (await db.query(`select public.commit_resident_import('${resJob}','${resValidation.validationHash}') as result`)).rows[0].result;
  assert(resCommitted.status === "completed" && resCommitted.committed.householdMembers === 2 && resCommitted.committed.people === 2,
    "The residents import did not add both co-residents.");

  await db.exec("reset role");
  const householdRoster = (await db.query(`select
    count(*)::integer as members,
    count(*) filter (where hm.is_primary_contact)::integer as primaries,
    count(*) filter (where hm.is_financially_responsible)::integer as responsible
    from public.household_members hm
    join public.tenancies t on t.household_id=hm.household_id
    where t.id='${cmbTenancyByUnit.A1.id}'`)).rows[0];
  assert(householdRoster.members === 3, "The household did not end with the primary resident plus two co-residents.");
  assert(householdRoster.primaries === 1, "A co-resident was made a second primary contact — notification routing would be ambiguous.");
  assert(householdRoster.responsible === 2, "The financially-responsible flag was not carried from the roster.");

  // Re-running the same roster must not duplicate people: the existing person is matched by email and
  // the row is flagged as already a member.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const resRerunJob = (await db.query(`select public.create_import_job('${organization.organizationId}','residents','${cmbSourceDoc}','${cmbSourceVersion}','${JSON.stringify(resHeaders)}'::jsonb,'${JSON.stringify(resRows)}'::jsonb,'resident-import-rerun-1') as result`)).rows[0].result.importJobId;
  const resRerunValidation = (await db.query(`select public.validate_resident_import('${resRerunJob}','${JSON.stringify(resMapping)}'::jsonb,'${JSON.stringify(cmbOptions)}'::jsonb) as result`)).rows[0].result;
  assert(resRerunValidation.status === "mapping" && resRerunValidation.totals.errors === 2, "Re-running the roster did not flag both rows as already-members.");
  assert(JSON.stringify(resRerunValidation.errors).includes("ALREADY_A_MEMBER"), "The re-run rows did not raise ALREADY_A_MEMBER.");
  await db.exec("reset role");
  const peopleAfterRerun = (await db.query(`select count(*)::integer as c from public.people
    where organization_id='${organization.organizationId}' and email='sam.haddad@example.test'`)).rows[0].c;
  assert(peopleAfterRerun === 1, "Re-running the roster duplicated a person record.");

  // A roster row for a unit with no tenancy is a per-row error, not a silent skip.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const resOrphanRows = [{ Property: "Birch Terrace", Address: "500 Birch Avenue", City: "Norfolk", Country: "US", Unit: "Z9", First: "Ola", Last: "Vex", Email: "ola.vex@example.test", Phone: "", Responsible: "false", Starts: "2026-08-01" }];
  const resOrphanJob = (await db.query(`select public.create_import_job('${organization.organizationId}','residents','${cmbSourceDoc}','${cmbSourceVersion}','${JSON.stringify(resHeaders)}'::jsonb,'${JSON.stringify(resOrphanRows)}'::jsonb,'resident-import-orphan-1') as result`)).rows[0].result.importJobId;
  const resOrphanValidation = (await db.query(`select public.validate_resident_import('${resOrphanJob}','${JSON.stringify(resMapping)}'::jsonb,'${JSON.stringify(cmbOptions)}'::jsonb) as result`)).rows[0].result;
  assert(resOrphanValidation.status === "mapping" && JSON.stringify(resOrphanValidation.errors).includes("TENANCY_NOT_FOUND"), "A roster row with no tenancy was not rejected.");
  await expectDatabaseError(() => db.query(`select public.commit_resident_import('${resOrphanJob}','${resOrphanValidation.validationHash}')`), "IMPORT_NOT_READY");

  // ── Opening-balances leg ────────────────────────────────────────────────────────────────────────
  // Balances usually arrive as a separate export from the rent roll. Unit A2 was imported with a zero
  // opening balance, so it has no opening journal yet and is the legitimate target.
  const balHeaders = ["Property","Address","City","Country","Unit","Balance","Effective","Memo"];
  const balRows = [{ Property: "Birch Terrace", Address: "500 Birch Avenue", City: "Norfolk", Country: "US", Unit: "A2", Balance: "47500", Effective: "2026-08-01", Memo: "Migrated balance" }];
  const balMapping = { propertyName: "Property", addressLine1: "Address", locality: "City", countryCode: "Country", unitCode: "Unit", openingBalanceMinor: "Balance", effectiveDate: "Effective", memo: "Memo" };
  const balJob = (await db.query(`select public.create_import_job('${organization.organizationId}','opening_balances','${cmbSourceDoc}','${cmbSourceVersion}','${JSON.stringify(balHeaders)}'::jsonb,'${JSON.stringify(balRows)}'::jsonb,'balance-import-0001') as result`)).rows[0].result.importJobId;
  const balValidation = (await db.query(`select public.validate_opening_balance_import('${balJob}','${JSON.stringify(balMapping)}'::jsonb,'${JSON.stringify(cmbOptions)}'::jsonb) as result`)).rows[0].result;
  assert(balValidation.status === "ready" && Number(balValidation.totals.netOpeningBalanceMinor) === 47500, "The opening-balance file did not validate to its net total.");
  const balCommitted = (await db.query(`select public.commit_opening_balance_import('${balJob}','${balValidation.validationHash}') as result`)).rows[0].result;
  assert(balCommitted.status === "completed" && balCommitted.committed.openingBalances === 1, "The opening-balance import did not post exactly one balance.");

  await db.exec("reset role");
  const balLedger = (await db.query(`select
    coalesce(sum(je.debit_minor) filter (where la.account_code='1100'),0)::bigint as ar_debit,
    coalesce(sum(je.credit_minor) filter (where la.account_code='3900'),0)::bigint as equity_credit,
    coalesce(sum(je.debit_minor),0)::bigint as total_debit,
    coalesce(sum(je.credit_minor),0)::bigint as total_credit
    from public.journal_transactions jt
    join public.journal_entries je on je.journal_transaction_id=jt.id
    join public.ledger_accounts la on la.id=je.ledger_account_id
    where jt.transaction_type='opening_balance' and jt.metadata->>'importJobId'='${balJob}'`)).rows[0];
  assert(Number(balLedger.ar_debit) === 47500 && Number(balLedger.equity_credit) === 47500, "The imported opening balance did not post 47500 to 1100 DR / 3900 CR.");
  assert(Number(balLedger.total_debit) === Number(balLedger.total_credit), "The imported opening-balance journal is unbalanced.");

  // Re-importing the same balance must be refused: doubling a receivable is a financial defect.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const balRerunJob = (await db.query(`select public.create_import_job('${organization.organizationId}','opening_balances','${cmbSourceDoc}','${cmbSourceVersion}','${JSON.stringify(balHeaders)}'::jsonb,'${JSON.stringify(balRows)}'::jsonb,'balance-import-rerun-1') as result`)).rows[0].result.importJobId;
  const balRerunValidation = (await db.query(`select public.validate_opening_balance_import('${balRerunJob}','${JSON.stringify(balMapping)}'::jsonb,'${JSON.stringify(cmbOptions)}'::jsonb) as result`)).rows[0].result;
  assert(balRerunValidation.status === "mapping" && JSON.stringify(balRerunValidation.errors).includes("OPENING_BALANCE_EXISTS"), "Re-importing an opening balance was not refused.");
  await db.exec("reset role");
  const balTotalAfterRerun = (await db.query(`select coalesce(sum(je.debit_minor),0)::bigint as ar
    from public.journal_transactions jt
    join public.journal_entries je on je.journal_transaction_id=jt.id
    join public.ledger_accounts la on la.id=je.ledger_account_id
    where jt.source_type='tenancy' and jt.source_id='${cmbTenancyByUnit.A2.id}' and la.account_code='1100'`)).rows[0].ar;
  assert(Number(balTotalAfterRerun) === 47500, "The receivable was doubled by a repeated opening-balance import.");

  // A zero balance has nothing to post, and a row for an unknown unit is an error.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const balBadRows = [
    { Property: "Birch Terrace", Address: "500 Birch Avenue", City: "Norfolk", Country: "US", Unit: "A1", Balance: "0", Effective: "2026-08-01", Memo: "" },
    { Property: "Birch Terrace", Address: "500 Birch Avenue", City: "Norfolk", Country: "US", Unit: "Q7", Balance: "1000", Effective: "2026-08-01", Memo: "" },
  ];
  const balBadJob = (await db.query(`select public.create_import_job('${organization.organizationId}','opening_balances','${cmbSourceDoc}','${cmbSourceVersion}','${JSON.stringify(balHeaders)}'::jsonb,'${JSON.stringify(balBadRows)}'::jsonb,'balance-import-bad-1') as result`)).rows[0].result.importJobId;
  const balBadValidation = (await db.query(`select public.validate_opening_balance_import('${balBadJob}','${JSON.stringify(balMapping)}'::jsonb,'${JSON.stringify(cmbOptions)}'::jsonb) as result`)).rows[0].result;
  assert(balBadValidation.totals.errors === 2, "The zero-balance and unknown-unit rows were not both rejected.");
  assert(JSON.stringify(balBadValidation.errors).includes("ZERO_OPENING_BALANCE") && JSON.stringify(balBadValidation.errors).includes("TENANCY_NOT_FOUND"),
    "The opening-balance validator did not raise the expected per-row codes.");

  // Each leg refuses a job belonging to another leg.
  await expectDatabaseError(() => db.query(`select public.validate_resident_import('${balBadJob}','${JSON.stringify(resMapping)}'::jsonb,'${JSON.stringify(cmbOptions)}'::jsonb)`), "IMPORT_TYPE_MISMATCH");
  await expectDatabaseError(() => db.query(`select public.validate_opening_balance_import('${resOrphanJob}','${JSON.stringify(balMapping)}'::jsonb,'${JSON.stringify(cmbOptions)}'::jsonb)`), "IMPORT_TYPE_MISMATCH");

  // A combined job cannot be driven by the occupied-lease commands, and vice versa.
  await expectDatabaseError(() => db.query(`select public.validate_occupied_import('${cmbOverlapJob}','${JSON.stringify(cmbMapping)}'::jsonb,'${JSON.stringify(cmbOptions)}'::jsonb)`), "IMPORT_TYPE_MISMATCH");
  await expectDatabaseError(() => db.query(`select public.validate_combined_import('${occJob}','${JSON.stringify(cmbMapping)}'::jsonb,'${JSON.stringify(cmbOptions)}'::jsonb)`), "IMPORT_TYPE_MISMATCH");
  await db.exec("reset role");
  await db.exec("reset role");

  // ── Transactional notification worker (phase_4_notification_worker) ─────────────────────────────
  // Commands enqueue private.notification_jobs everywhere; this is the drain half. Park every job
  // queued by the earlier slices so this block's assertions are deterministic (and prove available_at
  // gating on the way), then drive the worker against jobs enqueued here.
  await db.exec("reset role");
  await db.exec(`update private.notification_jobs set available_at=now()+interval '30 days' where status='queued'`);
  const parkedClaim = (await db.query(`select public.claim_notification_jobs('email',50,'worker-run-parked-01') as r`)).rows[0].r;
  assert(parkedClaim.claimed === 0, "Jobs scheduled into the future must not be claimable — available_at is not gating the queue.");

  // Only the service role may drive the worker; the browser role cannot touch the queue at all.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  await expectDatabaseError(() => db.query(`select public.claim_notification_jobs('email',10,'worker-run-forbidden-1')`), "permission denied");
  await expectDatabaseError(() => db.query(`select public.complete_notification_job('${"0".repeat(8)}-0000-4000-8000-00000000f001','smtp','msg-1')`), "permission denied");
  await expectDatabaseError(() => db.query(`select public.fail_notification_job('${"0".repeat(8)}-0000-4000-8000-00000000f001','ERR',true)`), "permission denied");

  // Input validation.
  await db.exec("reset role; set role service_role");
  await expectDatabaseError(() => db.query(`select public.claim_notification_jobs('carrier_pigeon',10,'worker-run-badchan-1')`), "INVALID_NOTIFICATION_CHANNEL");
  await expectDatabaseError(() => db.query(`select public.claim_notification_jobs('email',0,'worker-run-badsize-1')`), "INVALID_NOTIFICATION_BATCH_SIZE");
  await expectDatabaseError(() => db.query(`select public.claim_notification_jobs('email',10,'short')`), "INVALID_WORKER_RUN_ID");
  await expectDatabaseError(() => db.query(`select public.requeue_stalled_notification_jobs(0)`), "INVALID_STALL_WINDOW");

  // Enqueue a deterministic batch: two sendable transactional emails plus one category email whose
  // recipient has switched that category off.
  await db.exec("reset role");
  await db.exec(`update auth.users set email='worker.recipient@example.com' where id='${admin}'`);
  await db.exec(`insert into public.notification_preferences(user_id,category,channel,enabled)
    values ('${admin}','documents','email',false)
    on conflict (user_id,category,channel) do update set enabled=false`);
  await db.exec(`insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,recipient_address,payload,idempotency_key)
    values
      ('${organization.organizationId}','staff_invitation','en-US','email','${admin}','worker.recipient@example.com','{"invitationId":"w1"}'::jsonb,'worker-test:transactional-1'),
      ('${organization.organizationId}','staff_invitation','en-US','email','${admin}','worker.recipient@example.com','{"invitationId":"w2"}'::jsonb,'worker-test:transactional-2'),
      ('${organization.organizationId}','document_delivered','en-US','email','${admin}','worker.recipient@example.com','{"documentId":"w3"}'::jsonb,'worker-test:category-optout-1')`);

  // Claim: the opted-out category job is suppressed terminally; the two transactional ones are claimed.
  // An invitation must never be silenced by a preference row — that would lock a user out of the product.
  await db.exec("reset role; set role service_role");
  const claimOne = (await db.query(`select public.claim_notification_jobs('email',10,'worker-run-claim-0001') as r`)).rows[0].r;
  assert(claimOne.claimed === 2 && claimOne.suppressed === 1, "The worker did not claim both transactional emails while suppressing the opted-out category email.");
  assert(claimOne.jobs.every((j) => j.channel === "email" && j.recipientAddress === "worker.recipient@example.com" && j.attempt === 1), "Claimed job DTOs are missing a resolved recipient address or a first-attempt counter.");
  assert(claimOne.jobs.every((j) => j.category === null), "A transactional invitation must map to a null preference category.");
  await db.exec("reset role");
  const notifSuppressedRow = (await db.query(`select status,last_error from private.notification_jobs where idempotency_key='worker-test:category-optout-1'`)).rows[0];
  assert(notifSuppressedRow.status === "canceled" && notifSuppressedRow.last_error === "RECIPIENT_OPTED_OUT", "The opted-out job was not terminally canceled.");

  // A claimed job is no longer visible to the next claim — this is what SKIP LOCKED buys under true concurrency.
  await db.exec("reset role; set role service_role");
  const claimTwo = (await db.query(`select public.claim_notification_jobs('email',10,'worker-run-claim-0002') as r`)).rows[0].r;
  assert(claimTwo.claimed === 0, "A second worker re-claimed jobs that were already in flight.");

  // Success path: complete → 'sent' + an 'accepted' provider receipt; a duplicate completion is idempotent.
  const sentJobId = claimOne.jobs[0].notificationJobId;
  const retryJobId = claimOne.jobs[1].notificationJobId;
  const notifCompleted = (await db.query(`select public.complete_notification_job('${sentJobId}','smtp','provider-msg-0001') as r`)).rows[0].r;
  assert(notifCompleted.status === "sent" && notifCompleted.duplicate === false, "Completing a claimed job did not mark it sent.");
  const notifCompletedReplay = (await db.query(`select public.complete_notification_job('${sentJobId}','smtp','provider-msg-0001') as r`)).rows[0].r;
  assert(notifCompletedReplay.duplicate === true && notifCompletedReplay.status === "sent", "A duplicate completion was not idempotent.");
  await expectDatabaseError(() => db.query(`select public.complete_notification_job('${"0".repeat(8)}-0000-4000-8000-00000000f0ff','smtp','x')`), "NOTIFICATION_JOB_NOT_FOUND");

  // Retryable failure: back to 'queued' behind a backoff, so it is not immediately re-claimable.
  const failedOnce = (await db.query(`select public.fail_notification_job('${retryJobId}','SMTP_TIMEOUT',true) as r`)).rows[0].r;
  assert(failedOnce.status === "queued" && failedOnce.attempts === 1, "A retryable send failure did not return the job to the queue.");
  const claimThree = (await db.query(`select public.claim_notification_jobs('email',10,'worker-run-claim-0003') as r`)).rows[0].r;
  assert(claimThree.claimed === 0, "A backed-off job was re-claimed before its retry delay elapsed.");
  await db.exec("reset role");
  const notifBackoffRow = (await db.query(`select available_at > now() as backed_off, last_error from private.notification_jobs where id='${retryJobId}'`)).rows[0];
  assert(notifBackoffRow.backed_off === true && notifBackoffRow.last_error === "SMTP_TIMEOUT", "The retry backoff or the recorded error is wrong.");

  // Completing a job that is not currently claimed is refused — bookkeeping cannot skip the queue.
  await db.exec("reset role; set role service_role");
  await expectDatabaseError(() => db.query(`select public.complete_notification_job('${retryJobId}','smtp','msg')`), "NOTIFICATION_JOB_NOT_CLAIMED");

  // Non-retryable verdict (hard bounce) dead-letters immediately and leaves an audit trail.
  await db.exec(`reset role; update private.notification_jobs set available_at=now() where id='${retryJobId}'`);
  await db.exec("set role service_role");
  const notifReclaimed = (await db.query(`select public.claim_notification_jobs('email',10,'worker-run-claim-0004') as r`)).rows[0].r;
  assert(notifReclaimed.claimed === 1 && notifReclaimed.jobs[0].attempt === 2, "The backed-off job did not become claimable again with an incremented attempt.");
  const deadLettered = (await db.query(`select public.fail_notification_job('${retryJobId}','INVALID_RECIPIENT_ADDRESS',false) as r`)).rows[0].r;
  assert(deadLettered.status === "dead_letter", "A non-retryable failure did not dead-letter the job.");
  await db.exec("reset role");
  const deadLetterAudit = (await db.query(`select count(*)::integer as c from audit.audit_events
    where action_code='notification.deadLettered' and actor_type='system' and resource_id='${retryJobId}'`)).rows[0].c;
  assert(deadLetterAudit === 1, "A dead-lettered notification did not write exactly one system audit event.");

  // Exhausting the retry budget dead-letters even when the provider says the error is retryable.
  await db.exec(`insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,recipient_address,payload,idempotency_key,attempts,max_attempts)
    values ('${organization.organizationId}','staff_invitation','en-US','email','${admin}','worker.recipient@example.com','{"invitationId":"w4"}'::jsonb,'worker-test:notifExhausted-1',2,3)`);
  await db.exec("set role service_role");
  const lastAttempt = (await db.query(`select public.claim_notification_jobs('email',10,'worker-run-claim-0005') as r`)).rows[0].r;
  assert(lastAttempt.claimed === 1 && lastAttempt.jobs[0].attempt === 3 && lastAttempt.jobs[0].maxAttempts === 3, "The notifExhausted-budget fixture did not reach its final attempt.");
  const notifExhausted = (await db.query(`select public.fail_notification_job('${lastAttempt.jobs[0].notificationJobId}','SMTP_TIMEOUT',true) as r`)).rows[0].r;
  assert(notifExhausted.status === "dead_letter", "A retryable failure on the final attempt did not dead-letter the job.");

  // A crashed worker's claim is recovered by the stall sweep rather than being lost forever.
  await db.exec("reset role");
  await db.exec(`insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,recipient_address,payload,idempotency_key)
    values ('${organization.organizationId}','staff_invitation','en-US','email','${admin}','worker.recipient@example.com','{"invitationId":"w5"}'::jsonb,'worker-test:stalled-1')`);
  await db.exec("set role service_role");
  const stalledClaim = (await db.query(`select public.claim_notification_jobs('email',10,'worker-run-claim-0006') as r`)).rows[0].r;
  assert(stalledClaim.claimed === 1, "The stall fixture was not claimed.");
  const stalledJobId = stalledClaim.jobs[0].notificationJobId;
  await db.exec(`reset role; update private.notification_jobs set claimed_at=now()-interval '2 hours' where id='${stalledJobId}'`);
  await db.exec("set role service_role");
  const notifSwept = (await db.query(`select public.requeue_stalled_notification_jobs(30) as r`)).rows[0].r;
  assert(notifSwept.requeued === 1, "The stall sweep did not recover the crashed worker's claim.");
  await db.exec("reset role");
  const notifSweptRow = (await db.query(`select status,claimed_at,last_error from private.notification_jobs where id='${stalledJobId}'`)).rows[0];
  assert(notifSweptRow.status === "queued" && notifSweptRow.claimed_at === null && notifSweptRow.last_error === "WORKER_STALLED", "A swept job was not returned to the queue cleanly.");

  // A stall that exhausts the retry budget is a dead letter too: it must be counted for THIS sweep only
  // and audited exactly like a provider-reported dead letter, not silently dropped.
  await db.exec(`reset role; insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,recipient_address,payload,idempotency_key,attempts,max_attempts,status,claimed_at)
    values ('${organization.organizationId}','staff_invitation','en-US','email','${admin}','worker.recipient@example.com','{"invitationId":"w6"}'::jsonb,'worker-test:stalled-exhausted-1',4,4,'processing',now()-interval '3 hours')`);
  const stalledDeadId = (await db.query(`select id from private.notification_jobs where idempotency_key='worker-test:stalled-exhausted-1'`)).rows[0].id;
  await db.exec("set role service_role");
  const sweepTwo = (await db.query(`select public.requeue_stalled_notification_jobs(30) as r`)).rows[0].r;
  assert(sweepTwo.requeued === 1 && sweepTwo.deadLettered === 1, "The stall sweep did not report exactly this run's dead letters.");
  const sweepThree = (await db.query(`select public.requeue_stalled_notification_jobs(30) as r`)).rows[0].r;
  assert(sweepThree.requeued === 0 && sweepThree.deadLettered === 0, "The stall sweep reported dead letters from an earlier run - the counter is cumulative, not per-run.");
  await db.exec("reset role");
  const stallDeadAudit = (await db.query(`select count(*)::integer as c from audit.audit_events
    where action_code='notification.deadLettered' and actor_type='system' and resource_id='${stalledDeadId}'`)).rows[0].c;
  assert(stallDeadAudit === 1, "A stall-induced dead letter was not audited like a provider-reported one.");

  // Provider notifReceipts are recorded per attempt for both outcomes.
  const notifReceipts = (await db.query(`select
    (select count(*)::integer from private.notification_deliveries where notification_job_id='${sentJobId}' and status='accepted') as accepted,
    (select count(*)::integer from private.notification_deliveries where notification_job_id='${retryJobId}' and status='failed') as failed`)).rows[0];
  assert(notifReceipts.accepted === 1 && notifReceipts.failed === 2, "Provider notifReceipts were not recorded once per send attempt.");

  // in_app jobs are never preference-suppressed (the preference table's own check excludes in_app).
  await db.exec("reset role; set role service_role");
  const inAppBatch = (await db.query(`select public.claim_notification_jobs('in_app',5,'worker-run-inapp-0001') as r`)).rows[0].r;
  assert(inAppBatch.suppressed === 0, "The worker attempted preference suppression on the in_app channel.");
  await db.exec("reset role");

  const notificationWorkerTrace = (await db.query(`select
    (select count(*)::integer from private.notification_jobs where status='sent' and idempotency_key like 'worker-test:%') as sent,
    (select count(*)::integer from private.notification_jobs where status='dead_letter' and idempotency_key like 'worker-test:%') as dead,
    (select count(*)::integer from private.notification_jobs where status='canceled' and idempotency_key like 'worker-test:%') as canceled`)).rows[0];
  assert(notificationWorkerTrace.sent === 1 && notificationWorkerTrace.dead === 3 && notificationWorkerTrace.canceled === 1,
    "The notification worker did not leave the expected terminal job states.");

  // ── Document delivery over email and secure_link (phase_4_document_delivery_channels) ───────────
  // Off-portal delivery is only real once the worker can drain the queue. These assertions prove the
  // delivery row tracks what ACTUALLY happened rather than optimistically claiming success.
  await db.exec(`reset role; update auth.users set email='resident.recipient@example.com' where id='${invitedResidentUser}'`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);

  // Channel/parameter guards.
  await expectDatabaseError(() => db.query(`select public.deliver_document('${organization.organizationId}','${deliveryVersion}','resident_person','${invitedResidentPerson}','secure_link',0,'doc-secure-badttl-1')`), "INVALID_SECURE_LINK_TTL");
  await expectDatabaseError(() => db.query(`select public.deliver_document('${organization.organizationId}','${deliveryVersion}','resident_person','${invitedResidentPerson}','email',72,'doc-email-ttl-1')`), "SECURE_LINK_TTL_NOT_APPLICABLE");

  // EMAIL: the delivery is queued, not "delivered", and a notification job is enqueued for it.
  const emailDelivery = (await db.query(`select public.deliver_document('${organization.organizationId}','${deliveryVersion}','resident_person','${invitedResidentPerson}','email',null,'doc-deliver-email-0001') as r`)).rows[0].r;
  assert(emailDelivery.deliveryChannel === "email" && emailDelivery.status === "queued" && emailDelivery.deliveredAt === null,
    "An email delivery must start queued — claiming 'delivered' before the worker sends is a lie to the operator.");
  const emailDeliveryReplay = (await db.query(`select public.deliver_document('${organization.organizationId}','${deliveryVersion}','resident_person','${invitedResidentPerson}','email',null,'doc-deliver-email-0001') as r`)).rows[0].r;
  assert(emailDeliveryReplay.documentDeliveryId === emailDelivery.documentDeliveryId, "Email delivery replay returned a different delivery.");
  await db.exec("reset role");
  const emailJob = (await db.query(`select id,template_code,channel,recipient_address,payload->>'documentDeliveryId' as delivery_id
    from private.notification_jobs where idempotency_key='document-delivery:${emailDelivery.documentDeliveryId}'`)).rows[0];
  assert(emailJob && emailJob.template_code === "document_delivered" && emailJob.channel === "email"
    && emailJob.recipient_address === "resident.recipient@example.com" && emailJob.delivery_id === emailDelivery.documentDeliveryId,
    "The email delivery did not enqueue a document_delivered job addressed to the recipient.");
  assert(!JSON.stringify(emailJob.payload ?? {}).includes("Token") , "The notification payload must never carry a secret token.");

  // Draining the queue advances the delivery to 'sent' — the worker's outcome drives the delivery row.
  await db.exec("set role service_role");
  const docClaim = (await db.query(`select public.claim_notification_jobs('email',10,'worker-run-docdeliver-01') as r`)).rows[0].r;
  assert(docClaim.claimed === 1 && docClaim.jobs[0].templateCode === "document_delivered", "The document-delivery email was not claimable by the worker.");
  await db.query(`select public.complete_notification_job('${docClaim.jobs[0].notificationJobId}','relay','relay-msg-doc-1')`);
  await db.exec("reset role");
  const emailDeliveryRow = (await db.query(`select status,last_error from public.document_deliveries where id='${emailDelivery.documentDeliveryId}'`)).rows[0];
  assert(emailDeliveryRow.status === "sent", "A sent notification did not advance its document delivery to 'sent'.");

  // A dead letter must mark the delivery FAILED — an operator must never see 'queued' for a message
  // the system already gave up on.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const failedDelivery = (await db.query(`select public.deliver_document('${organization.organizationId}','${deliveryVersion}','resident_person','${invitedResidentPerson}','email',null,'doc-deliver-email-0002') as r`)).rows[0].r;
  await db.exec("reset role; set role service_role");
  const failClaim = (await db.query(`select public.claim_notification_jobs('email',10,'worker-run-docdeliver-02') as r`)).rows[0].r;
  assert(failClaim.claimed === 1, "The second document-delivery email was not claimable.");
  await db.query(`select public.fail_notification_job('${failClaim.jobs[0].notificationJobId}','INVALID_RECIPIENT_ADDRESS',false)`);
  await db.exec("reset role");
  const failedDeliveryRow = (await db.query(`select status,last_error from public.document_deliveries where id='${failedDelivery.documentDeliveryId}'`)).rows[0];
  assert(failedDeliveryRow.status === "failed" && failedDeliveryRow.last_error === "INVALID_RECIPIENT_ADDRESS",
    "A dead-lettered notification did not mark its document delivery failed.");

  // SECURE_LINK: the database mints the token, persists only its hash, and returns the plaintext once.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const secureDelivery = (await db.query(`select public.deliver_document('${organization.organizationId}','${deliveryVersion}','resident_person','${invitedResidentPerson}','secure_link',72,'doc-deliver-secure-0001') as r`)).rows[0].r;
  assert(secureDelivery.deliveryChannel === "secure_link" && secureDelivery.status === "queued" && secureDelivery.expiresAt, "The secure-link delivery did not mint a time-boxed, queued delivery.");
  assert(typeof secureDelivery.secureLinkToken === "string" && secureDelivery.secureLinkToken.length >= 32, "The command did not return a one-time secure-link token.");
  const secureTokenRaw = secureDelivery.secureLinkToken;
  await db.exec("reset role");
  const secureRow = (await db.query(`select secure_link_token_hash,expires_at from public.document_deliveries where id='${secureDelivery.documentDeliveryId}'`)).rows[0];
  const expectedHash = (await db.query(`select encode(sha256(convert_to('${secureTokenRaw}','UTF8')),'hex') as h`)).rows[0].h;
  assert(secureRow.secure_link_token_hash === expectedHash, "The delivery row must store the token hash, never the token.");
  assert(secureRow.secure_link_token_hash !== secureTokenRaw, "The plaintext token was persisted on the delivery row.");

  // Replaying the idempotency key must NOT re-issue the one-time secret.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const secureReplay = (await db.query(`select public.deliver_document('${organization.organizationId}','${deliveryVersion}','resident_person','${invitedResidentPerson}','secure_link',72,'doc-deliver-secure-0001') as r`)).rows[0].r;
  assert(secureReplay.documentDeliveryId === secureDelivery.documentDeliveryId, "Secure-link replay returned a different delivery.");
  assert(!secureReplay.secureLinkToken, "An idempotent replay re-read a one-time secure-link token.");

  // The worker needs the token in flight; once the job terminates it must be scrubbed from the queue.
  await db.exec("reset role");
  const inFlightToken = (await db.query(`select payload->>'secureLinkToken' as t from private.notification_jobs where idempotency_key='document-delivery:${secureDelivery.documentDeliveryId}'`)).rows[0].t;
  assert(inFlightToken === secureTokenRaw, "The worker cannot build the link: the in-flight job carries no token.");
  await db.exec("set role service_role");
  const secureClaim = (await db.query(`select public.claim_notification_jobs('email',10,'worker-run-secure-0001') as r`)).rows[0].r;
  assert(secureClaim.claimed === 1 && secureClaim.jobs[0].payload.secureLinkToken === secureTokenRaw, "The claimed secure-link job did not expose the token to the worker.");
  await db.query(`select public.complete_notification_job('${secureClaim.jobs[0].notificationJobId}','relay','relay-msg-secure-1')`);
  await db.exec("reset role");
  const scrubbed = (await db.query(`select payload ? 'secureLinkToken' as still_there from private.notification_jobs where idempotency_key='document-delivery:${secureDelivery.documentDeliveryId}'`)).rows[0].still_there;
  assert(scrubbed === false, "A terminal job still holds the plaintext secure-link token.");

  // Redemption is anonymous by necessity; every rejection returns one sentinel so the token space
  // cannot be probed for which hashes exist.
  await db.exec("set role anon");
  await expectDatabaseError(() => db.query(`select public.redeem_document_secure_link('short')`), "SECURE_LINK_NOT_REDEEMABLE");
  await expectDatabaseError(() => db.query(`select public.redeem_document_secure_link('${"e".repeat(64)}')`), "SECURE_LINK_NOT_REDEEMABLE");
  // DECISIVE: the STORED HASH must not redeem. Only the plaintext token does, so the column is not a
  // bearer credential for this anon-callable command.
  await expectDatabaseError(() => db.query(`select public.redeem_document_secure_link('${expectedHash}')`), "SECURE_LINK_NOT_REDEEMABLE");
  const redeemed = (await db.query(`select public.redeem_document_secure_link('${secureTokenRaw}') as r`)).rows[0].r;
  assert(redeemed.storageBucket === scanCleanDoc.grant.storageBucket && redeemed.storagePath === scanCleanDoc.grant.storagePath
    && redeemed.documentTitle === "Quiet hours notice",
    "Redeeming a secure link did not return the document's storage coordinates.");
  assert(!Object.keys(redeemed).some((k) => /token|recipient|email|user/i.test(k)), "The secure-link DTO leaked a token or recipient identity.");
  await db.exec("reset role");
  const redeemedRow = (await db.query(`select status,redeemed_at from public.document_deliveries where id='${secureDelivery.documentDeliveryId}'`)).rows[0];
  assert(redeemedRow.status === "delivered" && redeemedRow.redeemed_at !== null, "Redemption did not mark the delivery delivered.");

  // An expired link is dead even though its row still exists.
  await db.exec(`update public.document_deliveries set expires_at=now()-interval '1 hour' where id='${secureDelivery.documentDeliveryId}'`);
  await db.exec("set role anon");
  await expectDatabaseError(() => db.query(`select public.redeem_document_secure_link('${expectedHash}')`), "SECURE_LINK_NOT_REDEEMABLE");
  await db.exec("reset role");

  // A recipient who switched OFF document emails must not silently lose the delivery: the job is
  // canceled and the delivery is marked failed, so the operator can see it never went out and follow
  // up another way. (A legally-significant document quietly vanishing is the failure mode here.)
  await db.exec(`reset role; insert into public.notification_preferences(user_id,category,channel,enabled)
    values ('${invitedResidentUser}','documents','email',false)
    on conflict (user_id,category,channel) do update set enabled=false`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const optedOutDelivery = (await db.query(`select public.deliver_document('${organization.organizationId}','${deliveryVersion}','resident_person','${invitedResidentPerson}','email',null,'doc-deliver-email-0003') as r`)).rows[0].r;
  await db.exec("reset role; set role service_role");
  const optOutClaim = (await db.query(`select public.claim_notification_jobs('email',10,'worker-run-optout-0001') as r`)).rows[0].r;
  assert(optOutClaim.suppressed === 1 && optOutClaim.claimed === 0, "The opted-out document email was not suppressed at claim time.");
  await db.exec("reset role");
  const optedOutRow = (await db.query(`select status,last_error from public.document_deliveries where id='${optedOutDelivery.documentDeliveryId}'`)).rows[0];
  assert(optedOutRow.status === "failed" && optedOutRow.last_error === "RECIPIENT_OPTED_OUT",
    "A preference-suppressed document email left its delivery looking queued — the operator would never know it did not go out.");
  await db.exec(`update public.notification_preferences set enabled=true where user_id='${invitedResidentUser}' and category='documents' and channel='email'`);

  // The legacy 6-argument signature still works and is still portal-only.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const legacyPortal = (await db.query(`select public.deliver_document('${organization.organizationId}','${deliveryVersion}','resident_person','${invitedResidentPerson}','portal','doc-deliver-legacy-0001') as r`)).rows[0].r;
  assert(legacyPortal.deliveryChannel === "portal" && legacyPortal.status === "delivered", "The legacy 6-argument deliver_document signature regressed.");
  await db.exec("reset role");

  // ── Runtime scheduler: per-property time zones (phase_4_runtime_scheduler, v4.2 Batch A2) ────────
  // generate_recurring_charges takes ONE p_run_date and applies it to every due schedule. A scheduler
  // that passed a naive UTC current_date would charge a Los Angeles property on the 1st while it is
  // still the 31st there — wrong due date, wrong journal effective date, every single month. File 27
  // §5.A2 makes the property's own zone binding, so the selector partitions by zone and computes the
  // operational date in each one.
  //
  // Three materially different North American zones, evaluated across UTC midnight and a month
  // boundary. On 2026-09-01 the offsets are EDT -4, PDT -7, HST -10 (Hawaii observes no DST).
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'; set request.jwt.claim.aal='aal2'`);
  const zoneFixtures = [
    { key: "ny", zone: "America/New_York", name: "Hudson Row", city: "Brooklyn", region: "NY", postal: "11201" },
    { key: "la", zone: "America/Los_Angeles", name: "Sunset Terrace", city: "Los Angeles", region: "CA", postal: "90013" },
    { key: "hi", zone: "Pacific/Honolulu", name: "Kalia Court", city: "Honolulu", region: "HI", postal: "96815" },
  ];
  const zoneWorld = {};
  for (const [index, fixture] of zoneFixtures.entries()) {
    const created = (await db.query(`select public.create_property('${organization.organizationId}','${entity.operatingEntityId}','${entity.accountingBookId}','US_NATIONAL','${fixture.name}','multifamily','${100 + index} Zone Street',null,'${fixture.city}','${fixture.region}','${fixture.postal}','US','${fixture.zone}','tz-property-${fixture.key}-01') as result`)).rows[0].result;
    const createdUnit = (await db.query(`select public.create_unit('${organization.organizationId}','${created.propertyId}',null,'TZ-${fixture.key.toUpperCase()}','Apartment',1,1,600,'tz-unit-${fixture.key}-01') as result`)).rows[0].result;
    zoneWorld[fixture.key] = { ...fixture, propertyId: created.propertyId, unitId: createdUnit.unitId };
  }
  // Households, leases, tenancies and schedules are seeded directly: this test is about WHICH schedules
  // the selector considers due in each zone, not about lease activation (covered elsewhere).
  await db.exec("reset role");
  for (const fixture of Object.values(zoneWorld)) {
    const seeded = (await db.query(`
      with household as (
        insert into public.households(organization_id,display_name,status)
        values ('${organization.organizationId}','${fixture.name} household','resident') returning id
      ), receivable as (
        insert into public.receivable_accounts(organization_id,accounting_book_id,public_reference,currency_code,status)
        values ('${organization.organizationId}','${entity.accountingBookId}','TZ-${fixture.key.toUpperCase()}-AR','USD','active') returning id
      ), lease as (
        insert into public.leases(organization_id,property_id,unit_id,household_id,country_profile_id,start_date,rent_amount_minor,currency_code,status,executed_at,created_by)
        select '${organization.organizationId}','${fixture.propertyId}','${fixture.unitId}',h.id,cp.id,'2026-08-01',150000,'USD','active',now(),'${admin}'
        from household h, public.country_profiles cp where cp.code='US_NATIONAL' returning id, household_id
      ), tenancy as (
        insert into public.tenancies(organization_id,property_id,unit_id,household_id,lease_id,receivable_account_id,possession_start,status)
        select '${organization.organizationId}','${fixture.propertyId}','${fixture.unitId}',l.household_id,l.id,r.id,'2026-08-01','active'
        from lease l, receivable r returning id
      )
      insert into public.charge_schedules(organization_id,accounting_book_id,tenancy_id,receivable_account_id,charge_type,amount_minor,currency_code,cadence,due_day,starts_on,next_run_on,status)
      select '${organization.organizationId}','${entity.accountingBookId}',t.id,r.id,'rent',150000,'USD','monthly',1,'2026-08-01','2026-09-01','active'
      from tenancy t, receivable r
      returning id, tenancy_id`)).rows[0];
    fixture.scheduleId = seeded.id;
    fixture.tenancyId = seeded.tenancy_id;
  }

  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  await expectDatabaseError(() => db.query(`select public.list_due_charge_schedule_batches(now(),50)`), "permission denied for function list_due_charge_schedule_batches");
  await expectDatabaseError(() => db.query(`select public.sweep_expired_operational_records(100)`), "permission denied for function sweep_expired_operational_records");
  await db.exec("reset role; set role service_role");
  await expectDatabaseError(() => db.query(`select public.list_due_charge_schedule_batches(now(),0)`), "INVALID_SCHEDULE_BATCH_SIZE");
  await expectDatabaseError(() => db.query(`select public.list_due_charge_schedule_batches(now(),501)`), "INVALID_SCHEDULE_BATCH_SIZE");

  const batchesAt = async (instant) =>
    (await db.query(`select public.list_due_charge_schedule_batches('${instant}'::timestamptz,50) as r`)).rows[0].r;
  const zoneBatch = (result, zone) => result.batches.find((b) => b.timeZone === zone) ?? null;

  // 03:00Z on Sep 1 — still Aug 31 in ALL THREE zones. A naive UTC date would already read 2026-09-01.
  const earlyUtc = await batchesAt("2026-09-01T03:00:00Z");
  for (const fixture of Object.values(zoneWorld)) {
    const batch = zoneBatch(earlyUtc, fixture.zone);
    assert(!batch || !batch.scheduleIds.includes(fixture.scheduleId),
      `A schedule due 2026-09-01 was selected in ${fixture.zone} while it was still 2026-08-31 there.`);
  }

  // 06:00Z — DECISIVE. It is 02:00 on Sep 1 in New York but still 23:00 on Aug 31 in Los Angeles and
  // 20:00 on Aug 31 in Honolulu. A single naive UTC current_date would charge all three.
  const boundaryUtc = await batchesAt("2026-09-01T06:00:00Z");
  const nyBatch = zoneBatch(boundaryUtc, "America/New_York");
  assert(nyBatch && nyBatch.localDate === "2026-09-01" && nyBatch.scheduleIds.includes(zoneWorld.ny.scheduleId),
    "The New York schedule was not due once its own local date reached 2026-09-01.");
  for (const key of ["la", "hi"]) {
    const batch = zoneBatch(boundaryUtc, zoneWorld[key].zone);
    assert(!batch || !batch.scheduleIds.includes(zoneWorld[key].scheduleId),
      `The ${zoneWorld[key].zone} schedule was charged on 2026-09-01 while it was still August there.`);
  }

  // 09:00Z — Sep 1 in New York and Los Angeles, still Aug 31 in Honolulu.
  const pacificUtc = await batchesAt("2026-09-01T09:00:00Z");
  assert(zoneBatch(pacificUtc, "America/Los_Angeles")?.localDate === "2026-09-01", "Los Angeles did not reach its own 2026-09-01.");
  const hawaiiAtNine = zoneBatch(pacificUtc, "Pacific/Honolulu");
  assert(!hawaiiAtNine || !hawaiiAtNine.scheduleIds.includes(zoneWorld.hi.scheduleId), "Honolulu was charged while it was still 2026-08-31 there.");
  // 11:00Z — every zone has crossed into September.
  const allDue = await batchesAt("2026-09-01T11:00:00Z");
  for (const fixture of Object.values(zoneWorld)) {
    const batch = zoneBatch(allDue, fixture.zone);
    assert(batch && batch.localDate === "2026-09-01" && batch.scheduleIds.includes(fixture.scheduleId),
      `${fixture.zone} was still not due once its own local date reached 2026-09-01.`);
  }
  assert(new Set(allDue.batches.map((b) => b.workerRunId)).size === allDue.batchCount,
    "Two zones shared a worker-run id, so one zone's run would replay the other's response.");

  // Repeated and overlapping invocations must be duplicate-safe: an identical due set yields an
  // identical worker-run id, and generate_recurring_charges replays rather than double-charging.
  const allDueAgain = await batchesAt("2026-09-01T11:00:00Z");
  assert(JSON.stringify(allDue.batches.map((b) => b.workerRunId).sort()) === JSON.stringify(allDueAgain.batches.map((b) => b.workerRunId).sort()),
    "The worker-run id was not stable across two evaluations of the same due set.");

  const laBatch = zoneBatch(allDue, "America/Los_Angeles");
  const laRun = (await db.query(`select public.generate_recurring_charges('${laBatch.localDate}'::date, '{${laBatch.scheduleIds.join(",")}}'::uuid[], '${laBatch.workerRunId}') as r`)).rows[0].r;
  assert(laRun.generatedCount === 1 && laRun.replayed === false, "The Los Angeles batch did not generate exactly its own charge.");
  const laReplay = (await db.query(`select public.generate_recurring_charges('${laBatch.localDate}'::date, '{${laBatch.scheduleIds.join(",")}}'::uuid[], '${laBatch.workerRunId}') as r`)).rows[0].r;
  assert(laReplay.replayed === true && JSON.stringify(laReplay.chargeIds) === JSON.stringify(laRun.chargeIds),
    "A repeated scheduler invocation for the same batch double-charged instead of replaying.");
  await db.exec("reset role");
  const laCharge = (await db.query(`select c.due_date::text as due_date, jt.effective_date::text as effective_date, c.tenancy_id
    from public.charges c join public.journal_transactions jt on jt.id=c.journal_transaction_id
    where c.charge_schedule_id='${zoneWorld.la.scheduleId}'`)).rows;
  assert(laCharge.length === 1 && laCharge[0].due_date === "2026-09-01" && laCharge[0].effective_date === "2026-09-01",
    "The Los Angeles charge did not land on its own local operational date.");
  const untouched = (await db.query(`select count(*)::integer as c from public.charges
    where charge_schedule_id in ('${zoneWorld.ny.scheduleId}','${zoneWorld.hi.scheduleId}')`)).rows[0].c;
  assert(untouched === 0, "Running one zone's batch charged another zone's schedules.");
  const laAdvanced = (await db.query(`select next_run_on::text as next_run_on from public.charge_schedules where id='${zoneWorld.la.scheduleId}'`)).rows[0].next_run_on;
  assert(laAdvanced === "2026-10-01", "The charged schedule did not advance to its next monthly run.");
  await db.exec("set role service_role");
  const laAfterRun = zoneBatch(await batchesAt("2026-09-01T11:00:00Z"), "America/Los_Angeles");
  assert(!laAfterRun || !laAfterRun.scheduleIds.includes(zoneWorld.la.scheduleId),
    "An already-charged schedule was still offered as due.");

  // An unrecognized property time zone must not abort the whole evaluation.
  await db.exec(`reset role; update public.properties set time_zone='Mars/Olympus' where id='${zoneWorld.hi.propertyId}'; set role service_role`);
  const withInvalidZone = await batchesAt("2026-09-01T11:00:00Z");
  assert(withInvalidZone.invalidTimeZones.includes("Mars/Olympus"), "An unknown property time zone was not reported.");
  assert(zoneBatch(withInvalidZone, "America/New_York")?.scheduleIds.includes(zoneWorld.ny.scheduleId),
    "One unknown time zone stopped rent generation for every other property.");
  await db.exec(`reset role; update public.properties set time_zone='Pacific/Honolulu' where id='${zoneWorld.hi.propertyId}'; set role service_role`);

  // A paused schedule or an inactive tenancy is never offered, so the scheduler cannot resurrect one.
  await db.exec(`reset role; update public.charge_schedules set status='paused' where id='${zoneWorld.ny.scheduleId}'; set role service_role`);
  const withPaused = await batchesAt("2026-09-01T11:00:00Z");
  assert(!zoneBatch(withPaused, "America/New_York")?.scheduleIds.includes(zoneWorld.ny.scheduleId), "A paused schedule was offered as due.");
  await db.exec(`reset role; update public.charge_schedules set status='active' where id='${zoneWorld.ny.scheduleId}';
    update public.tenancies set status='closed' where id='${zoneWorld.ny.tenancyId}'; set role service_role`);
  const withEndedTenancy = await batchesAt("2026-09-01T11:00:00Z");
  assert(!zoneBatch(withEndedTenancy, "America/New_York")?.scheduleIds.includes(zoneWorld.ny.scheduleId),
    "A schedule on a closed tenancy was offered as due, which generate_recurring_charges would reject with TENANCY_NOT_ACTIVE.");
  await db.exec(`reset role; update public.tenancies set status='active' where id='${zoneWorld.ny.tenancyId}'; set role service_role`);

  // Operational recovery sweep: expired upload grants and expired idempotency records.
  await db.exec("reset role");
  const staleGrants = (await db.query(`update private.upload_grants set expires_at=now()-interval '1 day'
    where status='issued' returning id`)).rows.length;
  await db.exec(`update private.idempotency_records set expires_at=now()-interval '1 day' where route='FinalizeDocument'`);
  const expirableRecords = (await db.query(`select count(*)::integer as c from private.idempotency_records where expires_at<=now()`)).rows[0].c;
  await db.exec("set role service_role");
  await expectDatabaseError(() => db.query(`select public.sweep_expired_operational_records(0)`), "INVALID_SWEEP_LIMIT");
  const swept = (await db.query(`select public.sweep_expired_operational_records(1000) as r`)).rows[0].r;
  assert(swept.expiredUploadGrants === staleGrants && swept.purgedIdempotencyRecords === expirableRecords,
    "The operational sweep did not expire every stale upload grant and purge every expired idempotency record.");
  await db.exec("reset role");
  const sweptState = (await db.query(`select
    (select count(*)::integer from private.upload_grants where status='issued' and expires_at<=now()) as stale_grants,
    (select count(*)::integer from private.idempotency_records where expires_at<=now()) as stale_records`)).rows[0];
  assert(sweptState.stale_grants === 0 && sweptState.stale_records === 0, "The operational sweep left stale rows behind.");
  await db.exec("set role service_role");
  const sweptAgain = (await db.query(`select public.sweep_expired_operational_records(1000) as r`)).rows[0].r;
  assert(sweptAgain.expiredUploadGrants === 0 && sweptAgain.purgedIdempotencyRecords === 0, "The operational sweep was not idempotent.");
  await db.exec("reset role");

  const schedulerTimeZones = {
    zones: zoneFixtures.length,
    boundaryDueZones: boundaryUtc.batches.length,
    expiredUploadGrants: swept.expiredUploadGrants,
    purgedIdempotencyRecords: swept.purgedIdempotencyRecords,
  };

  // ── Canonical active-organization context (phase_8_active_organization_context, v4.2 A3) ─────────
  // The defect: operator ctxSurfaces carried no organization. Collection RPCs returned every row the
  // caller could see ACROSS ALL their organizations, and the two that accepted an organization
  // defaulted it to `order by created_at limit 1`. For an operator in two tenants the dashboard,
  // maintenance queue, payment summary and global search all showed MIXED ROWS.
  //
  // This builds a genuine second organization for the same operator and proves each surface follows
  // the organization it is given — and only that one.
  const secondOperator = admin;
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${secondOperator}'; set request.jwt.claim.aal='aal2'`);
  const ctxOrgB = (await createOrganizationAsServer(db, secondOperator, `'Second Harbor','second-harbor','property_manager','US','en-US','America/Chicago','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef','orgctx-create-0001'`, { aal: "aal2" })).rows[0].result;
  const ctxEntityB = (await db.query(`select public.create_operating_entity_and_book('${ctxOrgB.organizationId}','Second Harbor LLC','Second Harbor','US','company','USD','Operating book','orgctx-book-0001') as result`)).rows[0].result;
  const ctxPropertyB = (await db.query(`select public.create_property('${ctxOrgB.organizationId}','${ctxEntityB.operatingEntityId}','${ctxEntityB.accountingBookId}','US_NATIONAL','Beacon Flats','multifamily','9 Beacon Way',null,'Chicago','IL','60601','US','America/Chicago','orgctx-property-0001') as result`)).rows[0].result;
  await db.query(`select public.create_unit('${ctxOrgB.organizationId}','${ctxPropertyB.propertyId}',null,'B-1','Apartment',1,1,500,'orgctx-unit-0001')`);

  // (1) The switcher's canonical source lists BOTH organizations, and nothing else.
  const operatorOrgs = (await db.query("select public.list_operator_organizations() as r")).rows[0].r.organizations;
  const operatorOrgIds = operatorOrgs.map((o) => o.organizationId);
  assert(operatorOrgIds.includes(organization.organizationId) && operatorOrgIds.includes(ctxOrgB.organizationId) && operatorOrgs.length === 2,
    "list_operator_organizations did not return exactly the operator's two active organizations.");
  assert(operatorOrgs.every((o) => o.displayName && o.roleCode === "org_owner"),
    "The switcher source did not carry the display name and role for each organization.");

  // (2) No unscoped collection surface is reachable any more. This is what makes "a fetcher forgot to
  // pass the organization" a permission error instead of a silent cross-tenant read.
  for (const unscoped of [
    "get_operator_maintenance_workspace","get_operator_announcement_workspace","get_operator_vendor_directory",
    "get_operator_owner_statement_workspace","get_operator_owner_approval_workspace","get_operator_payment_summary",
    "get_operator_receivables_summary","get_settlement_reconciliation_workspace","get_manual_payment_options",
    "get_payment_connection_settings",
  ]) {
    await expectDatabaseError(() => db.query(`select public.${unscoped}()`), `permission denied for function ${unscoped}`);
  }
  await expectDatabaseError(() => db.query("select public.get_operator_global_search('Map',24)"), "permission denied for function get_operator_global_search");

  // (2b) The two invitation "mark as sent" writers are gone. Driven as `service_role` because that is
  // the grant they actually held — they were never browser-callable, the invitation routes reached
  // them through the admin client. Asserting this as `authenticated` would have passed without the
  // contraction existing at all.
  //
  // Their only job was to flip a queued notification job to `sent` after an unrelated provider call
  // returned success — a forged delivery record. `complete_notification_job` owns that transition and
  // only runs after a transport has actually accepted the message.
  await db.exec("reset role; set role service_role");
  for (const retired of ["mark_staff_invitation_email_sent", "mark_relationship_invitation_email_sent"]) {
    await expectDatabaseError(
      () => db.query(`select public.${retired}('00000000-0000-4000-8000-000000000001')`),
      `permission denied for function ${retired}`,
    );
  }
  // The READ side deliberately survives: an operator still needs an honest answer to "did it arrive?",
  // and these now report the job's real status rather than a status something else wrote.
  const deliveryReadable = (await db.query("select public.get_staff_invitation_delivery_status('00000000-0000-4000-8000-000000000001') as status")).rows[0];
  assert(deliveryReadable.status === null, "The staff invitation delivery-status read was revoked along with the writers.");
  // Back to the operator this block runs as, with the MFA claim the scoped surfaces below require.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${secondOperator}'; set request.jwt.claim.aal='aal2'`);

  // (3) DECISIVE: every audited surface follows the organization it is given, with no mixed rows.
  const ctxSurfaces = [
    ["maintenance", "get_operator_maintenance_workspace", (r) => r.items.length],
    ["communications", "get_operator_announcement_workspace", (r) => r.items.length],
    ["owners", "get_operator_owner_statement_workspace", (r) => r.owners.length],
    ["payments", "get_operator_payment_summary", (r) => (r.items ?? []).length],
    ["receivables", "get_operator_receivables_summary", (r) => (r.items ?? []).length],
  ];
  for (const [label, fn, count] of ctxSurfaces) {
    const ctxInA = (await db.query(`select public.${fn}('${organization.organizationId}') as r`)).rows[0].r;
    const ctxInB = (await db.query(`select public.${fn}('${ctxOrgB.organizationId}') as r`)).rows[0].r;
    assert(count(ctxInA) > 0, `The ${label} surface returned nothing for the organization that owns the data.`);
    assert(count(ctxInB) === 0, `The ${label} surface leaked the first organization's rows into the second.`);
  }

  const exportA = (await db.query(
    "select public.get_operator_payment_export_for_organization($1) as result", [organization.organizationId],
  )).rows[0].result;
  const exportB = (await db.query(
    "select public.get_operator_payment_export_for_organization($1) as result", [ctxOrgB.organizationId],
  )).rows[0].result;
  assert(exportA.scope.organizationId === organization.organizationId
    && exportA.items.some((item) => item.paymentId === payment.paymentId)
    && exportA.rowCount === exportA.items.length,
    "The payment export omitted an authorized payment or its count did not match.");
  assert(exportB.scope.organizationId === ctxOrgB.organizationId && exportB.rowCount === 0,
    "The payment export selected something other than the explicitly requested organization.");
  assert(!JSON.stringify(exportA).includes("Check received at the office"),
    "The payment export returned an internal payment reason.");
  const exportOptions = (await db.query(
    "select public.get_operator_payment_export_options($1) as result", [ctxOrgB.organizationId],
  )).rows[0].result;
  assert(exportOptions.organizationId === ctxOrgB.organizationId && exportOptions.properties.length === 1
    && exportOptions.properties[0].id === ctxPropertyB.propertyId,
    "Payment export options crossed organization boundaries.");
  await expectDatabaseError(() => db.query(
    "select public.get_operator_payment_export_for_organization($1,null,null,$2)",
    [ctxOrgB.organizationId, property.propertyId],
  ), "PROPERTY_SCOPE_DENIED");
  await expectDatabaseError(() => db.query(
    "select public.get_operator_payment_export_for_organization($1,null,null,null,$2)",
    [ctxOrgB.organizationId, entity.accountingBookId],
  ), "BOOK_SCOPE_DENIED");
  await expectDatabaseError(() => db.query(
    "select public.get_operator_payment_export_for_organization($1,current_date-366,current_date)",
    [organization.organizationId],
  ), "INVALID_DATE_RANGE");
  await expectDatabaseError(() => db.query("select public.get_operator_payment_export()"), "permission denied");
  await db.exec("set request.jwt.claim.aal='aal1'");
  await expectDatabaseError(() => db.query(
    "select public.get_operator_payment_export_for_organization($1)", [organization.organizationId],
  ), "MFA_REQUIRED");
  await db.exec("set request.jwt.claim.aal='aal2'");

  // An organization-level surface, gated ONLY by private.has_org_permission rather than by property
  // access. The Stripe connection belongs to the first organization's operating entity, so the second
  // organization must see none of it even though the same operator administers both.
  const ctxPaymentsA = (await db.query(`select public.get_payment_connection_settings('${organization.organizationId}') as r`)).rows[0].r;
  const ctxPaymentsB = (await db.query(`select public.get_payment_connection_settings('${ctxOrgB.organizationId}') as r`)).rows[0].r;
  // The invariant that matters is not a count but provenance: EVERY row must belong to the
  // organization that was asked for. Both organizations have operating entities, so both surfaces are
  // non-empty — which makes this a real mixing test rather than an "empty means isolated" one.
  assert(ctxPaymentsA.items.length > 0 && ctxPaymentsB.items.length > 0,
    "The payment-connection surface returned nothing for one of the organizations, so mixing could not be observed.");
  assert(ctxPaymentsA.items.every((item) => item.organizationId === organization.organizationId),
    "The payment-connection surface returned a row belonging to another organization.");
  assert(ctxPaymentsB.items.every((item) => item.organizationId === ctxOrgB.organizationId),
    "The payment-connection surface leaked the first organization's rows into the second.");
  assert(ctxPaymentsA.items.some((item) => item.chargesEnabled !== undefined),
    "The payment-connection surface did not return provider state for the organization that owns the connection.");

  // Global search: the surface that previously could not be steered at all.
  const ctxSearchA = (await db.query(`select public.get_operator_global_search('${organization.organizationId}','Maple',24) as r`)).rows[0].r;
  const ctxSearchB = (await db.query(`select public.get_operator_global_search('${ctxOrgB.organizationId}','Maple',24) as r`)).rows[0].r;
  const ctxSearchBOwn = (await db.query(`select public.get_operator_global_search('${ctxOrgB.organizationId}','Beacon',24) as r`)).rows[0].r;
  assert(ctxSearchA.items.some((i) => i.kind === "property"), "Global search did not find the first organization's property.");
  assert(ctxSearchB.items.length === 0, "Global search leaked the first organization's property into the second.");
  assert(ctxSearchBOwn.items.some((i) => i.kind === "property"), "Global search could not find the SECOND organization's own property — it was still pinned to the first.");

  // The dashboard and team ctxSurfaces already accepted an organization; prove they honor it.
  const ctxDashA = (await db.query(`select public.get_operator_command_center('${organization.organizationId}',null,null,current_date-29,current_date) as r`)).rows[0].r;
  const ctxDashB = (await db.query(`select public.get_operator_command_center('${ctxOrgB.organizationId}',null,null,current_date-29,current_date) as r`)).rows[0].r;
  assert(ctxDashA.scope.organizationId === organization.organizationId && ctxDashB.scope.organizationId === ctxOrgB.organizationId,
    "The dashboard did not follow the organization it was given.");
  assert(ctxDashA.scope.propertyCount > 1 && ctxDashB.scope.propertyCount === 1
    && ctxDashB.filters.properties.length === 1 && ctxDashB.filters.properties[0].propertyId === ctxPropertyB.propertyId,
    "The dashboard mixed properties across the operator's two organizations.");
  const ctxTeamA = (await db.query(`select public.get_staff_management_workspace('${organization.organizationId}') as r`)).rows[0].r;
  const ctxTeamB = (await db.query(`select public.get_staff_management_workspace('${ctxOrgB.organizationId}') as r`)).rows[0].r;
  assert(ctxTeamA.organization.organizationId === organization.organizationId && ctxTeamB.organization.organizationId === ctxOrgB.organizationId,
    "The team workspace did not follow the organization it was given.");

  // (4) A context is never established for an organization the caller is not an active member of, and
  // there is no silent fallback to one they ARE in.
  await expectDatabaseError(() => db.query("select public.get_operator_maintenance_workspace(null)"), "ORGANIZATION_REQUIRED");
  await expectDatabaseError(
    () => db.query(`select public.get_operator_maintenance_workspace('${"f".repeat(8)}-0000-4000-8000-000000000000')`),
    "ORGANIZATION_SCOPE_DENIED",
  );
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${outsider}'`);
  const outsiderOrgs = (await db.query("select public.list_operator_organizations() as r")).rows[0].r.organizations;
  assert(outsiderOrgs.length === 0, "The switcher source listed organizations for a user with no membership.");
  await expectDatabaseError(() => db.query(`select public.get_operator_maintenance_workspace('${organization.organizationId}')`), "ORGANIZATION_SCOPE_DENIED");

  // (5) A revoked membership stops working on the very next call — no cached grant anywhere.
  await db.exec(`reset role;
    insert into public.organization_memberships(organization_id,user_id,role_code,status,starts_at)
    values ('${ctxOrgB.organizationId}','${outsider}','property_manager','active',now()-interval '1 day');`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${outsider}'`);
  const revocableOrgs = (await db.query("select public.list_operator_organizations() as r")).rows[0].r.organizations;
  assert(revocableOrgs.length === 1 && revocableOrgs[0].organizationId === ctxOrgB.organizationId,
    "A newly active membership did not appear in the switcher source.");
  const beforeRevoke = (await db.query(`select public.get_operator_maintenance_workspace('${ctxOrgB.organizationId}') as r`)).rows[0].r;
  assert(Array.isArray(beforeRevoke.items), "An active member could not read their own organization's maintenance surface.");
  await db.exec(`reset role;
    update public.organization_memberships set status='revoked'
    where organization_id='${ctxOrgB.organizationId}' and user_id='${outsider}';
    set role authenticated; set request.jwt.claim.sub='${outsider}';`);
  const afterRevoke = (await db.query("select public.list_operator_organizations() as r")).rows[0].r.organizations;
  assert(afterRevoke.length === 0, "A revoked membership was still offered by the switcher source.");
  await expectDatabaseError(() => db.query(`select public.get_operator_maintenance_workspace('${ctxOrgB.organizationId}')`), "ORGANIZATION_SCOPE_DENIED");
  // An expired membership is refused for the same reason, without anyone revoking it.
  await db.exec(`reset role;
    update public.organization_memberships set status='active', ends_at=now()-interval '1 hour'
    where organization_id='${ctxOrgB.organizationId}' and user_id='${outsider}';
    set role authenticated; set request.jwt.claim.sub='${outsider}';`);
  assert((await db.query("select public.list_operator_organizations() as r")).rows[0].r.organizations.length === 0,
    "An expired membership was still offered by the switcher source.");
  await expectDatabaseError(() => db.query(`select public.get_operator_maintenance_workspace('${ctxOrgB.organizationId}')`), "ORGANIZATION_SCOPE_DENIED");
  await db.exec(`reset role; delete from public.organization_memberships where organization_id='${ctxOrgB.organizationId}' and user_id='${outsider}';`);

  // (6) The context is transaction-local: it must never survive into the next statement.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  await db.query(`select public.get_operator_maintenance_workspace('${ctxOrgB.organizationId}')`);
  await db.exec("reset role");
  const leaked = (await db.query("select private.active_organization_id() as r")).rows[0].r;
  assert(leaked === null, "The active-organization context leaked out of the statement that established it.");
  await db.exec("reset role");

  const organizationContext = {
    switcherOrganizations: operatorOrgs.length,
    unscopedSurfacesClosed: 11,
    auditedSurfaces: ctxSurfaces.length + 3,
  };

  // ── Batch A review corrections (phase_8_batch_a_review_corrections) ──────────────────────────────
  // Three defects the first pass shipped, two of them confirmed by execution rather than by reading.

  // (1) A schedule the command would REFUSE must not be carried into a batch: generate_recurring_charges
  // raises from inside its loop, so one bad row rolled back every healthy schedule beside it, the
  // charge_generation_runs row included — and the next run derived the identical worker-run id and
  // failed identically. Forever.
  await db.exec("reset role");
  const brokenReceivable = (await db.query(`select id from public.receivable_accounts
    where organization_id='${organization.organizationId}' and public_reference='TZ-NY-AR'`)).rows[0].id;
  await db.exec(`update public.receivable_accounts set status='closed' where id='${brokenReceivable}'`);
  await db.exec(`update public.charge_schedules set next_run_on='2026-09-01', status='active'
    where id in ('${zoneWorld.ny.scheduleId}','${zoneWorld.hi.scheduleId}')`);
  // A second, HEALTHY New York schedule that must still be charged despite its broken neighbour.
  const healthyNy = (await db.query(`
    with household as (
      insert into public.households(organization_id,display_name,status)
      values ('${organization.organizationId}','Healthy NY household','resident') returning id
    ), receivable as (
      insert into public.receivable_accounts(organization_id,accounting_book_id,public_reference,currency_code,status)
      values ('${organization.organizationId}','${entity.accountingBookId}','TZ-NY-AR-2','USD','active') returning id
    ), unit as (
      insert into public.units(organization_id,property_id,unit_code,operational_status)
      values ('${organization.organizationId}','${zoneWorld.ny.propertyId}','TZ-NY-2','active') returning id
    ), lease as (
      insert into public.leases(organization_id,property_id,unit_id,household_id,country_profile_id,start_date,rent_amount_minor,currency_code,status,executed_at,created_by)
      select '${organization.organizationId}','${zoneWorld.ny.propertyId}',u.id,h.id,cp.id,'2026-08-01',120000,'USD','active',now(),'${admin}'
      from household h, unit u, public.country_profiles cp where cp.code='US_NATIONAL' returning id, household_id, unit_id
    ), tenancy as (
      insert into public.tenancies(organization_id,property_id,unit_id,household_id,lease_id,receivable_account_id,possession_start,status)
      select '${organization.organizationId}','${zoneWorld.ny.propertyId}',l.unit_id,l.household_id,l.id,r.id,'2026-08-01','active'
      from lease l, receivable r returning id
    )
    insert into public.charge_schedules(organization_id,accounting_book_id,tenancy_id,receivable_account_id,charge_type,amount_minor,currency_code,cadence,due_day,starts_on,next_run_on,status)
    select '${organization.organizationId}','${entity.accountingBookId}',t.id,r.id,'rent',120000,'USD','monthly',1,'2026-08-01','2026-09-01','active'
    from tenancy t, receivable r returning id`)).rows[0].id;

  await db.exec("set role service_role");
  const withBroken = (await db.query(`select public.list_due_charge_schedule_batches('2026-09-01T11:00:00Z'::timestamptz,50) as r`)).rows[0].r;
  const nyBatchAfterBreak = withBroken.batches.find((b) => b.timeZone === "America/New_York");
  assert(nyBatchAfterBreak && nyBatchAfterBreak.scheduleIds.includes(healthyNy),
    "A healthy schedule was dropped from its zone's batch because a neighbour was misconfigured.");
  assert(!nyBatchAfterBreak.scheduleIds.includes(zoneWorld.ny.scheduleId),
    "A schedule whose receivable account is closed was carried into a batch the command would reject.");
  const blockedNy = withBroken.blockedSchedules.find((b) => b.scheduleId === zoneWorld.ny.scheduleId);
  assert(blockedNy && blockedNy.reason === "RECEIVABLE_ACCOUNT_NOT_ACTIVE",
    "The refused schedule was silently dropped instead of being reported with its reason.");
  // DECISIVE: the batch the selector now hands out actually succeeds, where the old one rolled back.
  const brokenZoneRun = (await db.query(`select public.generate_recurring_charges('${nyBatchAfterBreak.localDate}'::date, '{${nyBatchAfterBreak.scheduleIds.join(",")}}'::uuid[], '${nyBatchAfterBreak.workerRunId}') as r`)).rows[0].r;
  assert(brokenZoneRun.generatedCount === nyBatchAfterBreak.scheduleIds.length,
    "The zone still failed to generate rent while one of its schedules was misconfigured.");
  await db.exec("reset role");
  const healthyCharged = (await db.query(`select count(*)::integer as c from public.charges where charge_schedule_id='${healthyNy}'`)).rows[0].c;
  assert(healthyCharged === 1, "The healthy New York schedule was still not charged.");

  // (2) Arrears must clear more than one period per local day. The worker-run id now covers
  // (schedule, next_run_on) PAIRS, so a charged period changes the id and the next run advances.
  //
  // Honolulu is used because it holds exactly ONE healthy schedule: the id set is therefore identical
  // across both runs, which is what makes this a test of the pairs and not of the set changing anyway.
  await db.exec(`update public.charge_schedules set next_run_on='2026-06-01' where id='${zoneWorld.hi.scheduleId}'`);
  await db.exec("set role service_role");
  const hiBatch = async () => (await db.query(`select public.list_due_charge_schedule_batches('2026-09-01T11:00:00Z'::timestamptz,50) as r`))
    .rows[0].r.batches.find((b) => b.timeZone === "Pacific/Honolulu");
  const arrearsOne = await hiBatch();
  assert(arrearsOne && arrearsOne.scheduleIds.length === 1 && arrearsOne.scheduleIds[0] === zoneWorld.hi.scheduleId,
    "The arrears fixture is not the single-schedule batch this test needs.");
  const arrearsRunOne = (await db.query(`select public.generate_recurring_charges('${arrearsOne.localDate}'::date, '{${arrearsOne.scheduleIds.join(",")}}'::uuid[], '${arrearsOne.workerRunId}') as r`)).rows[0].r;
  assert(arrearsRunOne.generatedCount === 1, "The first arrears run did not charge the overdue period.");

  const arrearsTwo = await hiBatch();
  assert(arrearsTwo && JSON.stringify(arrearsTwo.scheduleIds) === JSON.stringify(arrearsOne.scheduleIds),
    "The arrears fixture stopped being a stable single-schedule batch.");
  assert(arrearsTwo.workerRunId !== arrearsOne.workerRunId,
    "An identical schedule ID SET produced an identical worker-run id even though its due date advanced, so arrears would clear at one period per local day.");
  const arrearsRunTwo = (await db.query(`select public.generate_recurring_charges('${arrearsTwo.localDate}'::date, '{${arrearsTwo.scheduleIds.join(",")}}'::uuid[], '${arrearsTwo.workerRunId}') as r`)).rows[0].r;
  assert(arrearsRunTwo.replayed === false && arrearsRunTwo.generatedCount === 1,
    "The second catch-up run replayed instead of charging the next arrears period.");

  // An UNCHANGED due set must still replay — duplicate safety is not traded away for catch-up.
  const arrearsReplay = (await db.query(`select public.generate_recurring_charges('${arrearsTwo.localDate}'::date, '{${arrearsTwo.scheduleIds.join(",")}}'::uuid[], '${arrearsTwo.workerRunId}') as r`)).rows[0].r;
  assert(arrearsReplay.replayed === true && JSON.stringify(arrearsReplay.chargeIds) === JSON.stringify(arrearsRunTwo.chargeIds),
    "An identical repeated invocation no longer replays — it would double-charge.");
  await db.exec("reset role");
  const arrearsCharges = (await db.query(`select count(*)::integer as c from public.charges where charge_schedule_id='${zoneWorld.hi.scheduleId}'`)).rows[0].c;
  assert(arrearsCharges === 2, `Two catch-up runs on one local date produced ${arrearsCharges} charges instead of 2.`);

  // (3) get_privacy_request_workspace is gated by private.is_active_org_member, the one membership
  // helper the first pass left un-narrowed — so it offered BOTH of the caller's organizations while
  // claiming to be scoped to one.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const privacyA = (await db.query(`select public.get_privacy_request_workspace('${organization.organizationId}') as r`)).rows[0].r;
  const privacyB = (await db.query(`select public.get_privacy_request_workspace('${ctxOrgB.organizationId}') as r`)).rows[0].r;
  const privacyOrgIds = (workspace) => (workspace.organizations ?? []).map((o) => o.organizationId ?? o.id);
  assert(privacyOrgIds(privacyA).every((id) => id === organization.organizationId),
    "The privacy workspace offered another organization while scoped to the first.");
  assert(privacyOrgIds(privacyB).every((id) => id === ctxOrgB.organizationId),
    "The privacy workspace offered another organization while scoped to the second.");
  assert(privacyOrgIds(privacyA).length === 1 && privacyOrgIds(privacyB).length === 1,
    "The privacy workspace did not offer exactly the organization it was scoped to.");
  // The old shared form is gone for the browser entirely — that was the escape hatch, since its
  // organization scope was `is_active_org_member OR has a relationship`, so an operator calling it
  // directly unioned every organization they administer.
  await expectDatabaseError(() => db.query("select public.get_privacy_request_workspace()"), "permission denied for function get_privacy_request_workspace");
  await expectDatabaseError(() => db.query("select public.get_conversation_workspace()"), "permission denied for function get_conversation_workspace");
  // The RELATIONSHIP projection replaces it for portal callers, and is structurally incapable of the
  // union: this operator holds memberships in two organizations and relationships in neither.
  const privacyRelationship = (await db.query("select public.get_relationship_privacy_request_workspace() as r")).rows[0].r;
  assert(privacyOrgIds(privacyRelationship).length === 0,
    "The relationship privacy projection offered organizations the caller only has an operator membership in.");
  const conversationsRelationship = (await db.query("select public.get_relationship_conversation_workspace() as r")).rows[0].r;
  assert(!conversationsRelationship.items.some((item) => item.audienceLabel === "Property management"),
    "The relationship conversation projection returned conversations the caller only reaches as an operator.");
  await db.exec("reset role");

  const reviewCorrections = {
    blockedSchedulesReported: withBroken.blockedSchedules.length,
    arrearsPeriodsClearedInOneDay: arrearsCharges,
    privacyOrganizationsWhenScoped: 1,
  };

  // ── A.1: dead-letter scan recovery, and one correlation id per scan state change ────────────────
  // A1 built the retry ladder but no way OUT of a dead letter, so a relay outage lasting longer than
  // the attempt budget left every document uploaded during it permanently unusable — with a manual SQL
  // edit as the only escape, which is precisely what A1 set out to abolish.
  //
  // The scenario end to end: scanner outage -> retries exhausted -> dead-lettered -> document
  // unavailable -> scanner restored -> AUTHORIZED retry -> queued -> scanned clean -> document usable.
  const recoveryDoc = await finalizeScannableDocument("Outage notice", "outage.pdf", "7".repeat(64), "scan-recovr");
  await db.exec("reset role; set role service_role");
  const recoveryClaim = (await db.query(`select public.claim_document_scan_jobs(10,'scan-run-recovery1') as r`)).rows[0].r;
  const recoveryJob = recoveryClaim.jobs.find((j) => j.documentVersionId === recoveryDoc.finalized.versionId);
  assert(recoveryJob, "The recovery fixture was not claimable.");

  // The outage: every attempt fails until the budget is gone.
  await db.exec("reset role");
  await db.exec(`update private.document_scan_jobs set attempts=max_attempts where id='${recoveryJob.documentScanJobId}'`);
  await db.exec("set role service_role");
  const recoveryDead = (await db.query(`select public.fail_document_scan('${recoveryJob.documentScanJobId}','SCANNER_UNREACHABLE',true) as r`)).rows[0].r;
  assert(recoveryDead.status === "dead_letter", "The exhausted scan did not dead-letter.");
  await db.exec("reset role");
  const deadState = (await db.query(`select upload_status from public.document_versions where id='${recoveryDoc.finalized.versionId}'`)).rows[0].upload_status;
  assert(deadState === "quarantined", "A dead-lettered scan left its document somewhere other than quarantine.");
  // The document is unavailable while the job is dead-lettered — that part was always right.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  await expectDatabaseError(
    () => db.query(`select public.deliver_document('${organization.organizationId}','${recoveryDoc.finalized.versionId}','resident_person','${invitedResidentPerson}','portal','scan-dead-deliv-1')`),
    "DOCUMENT_NOT_DELIVERABLE",
  );

  // Recovery is authorization-controlled and requires a reason: this is a human overriding an
  // automated decision, and the next person needs to know who and why.
  await expectDatabaseError(() => db.query(`select public.retry_document_scan('${organization.organizationId}','${recoveryJob.documentScanJobId}',null,'scan-retry-noreason')`), "SCAN_RETRY_REASON_REQUIRED");
  await expectDatabaseError(() => db.query(`select public.retry_document_scan('${organization.organizationId}','${recoveryJob.documentScanJobId}','short','scan-retry-shortrsn')`), "SCAN_RETRY_REASON_REQUIRED");
  await expectDatabaseError(() => db.query(`select public.retry_document_scan('${organization.organizationId}','${recoveryJob.documentScanJobId}','Relay restored after outage','tiny')`), "INVALID_IDEMPOTENCY_KEY");
  // Residents and unrelated users cannot manipulate scan state.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${resident}'`);
  await expectDatabaseError(() => db.query(`select public.retry_document_scan('${organization.organizationId}','${recoveryJob.documentScanJobId}','Relay restored after outage','resident-retry-01')`), "DOCUMENT_SCOPE_DENIED");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${outsider}'`);
  await expectDatabaseError(() => db.query(`select public.retry_document_scan('${organization.organizationId}','${recoveryJob.documentScanJobId}','Relay restored after outage','outsider-retry-1')`), "DOCUMENT_SCOPE_DENIED");
  await db.exec("reset role; set role anon");
  await expectDatabaseError(() => db.query(`select public.retry_document_scan('${organization.organizationId}','${recoveryJob.documentScanJobId}','Relay restored after outage','anon-retry-0001')`), "permission denied for function retry_document_scan");

  // The scanner is restored; an authorized operator retries.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const retried = (await db.query(`select public.retry_document_scan('${organization.organizationId}','${recoveryJob.documentScanJobId}','Scan relay restored after provider outage','scan-retry-0001') as r`)).rows[0].r;
  assert(retried.status === "queued", "The retry did not return the job to a claimable state.");
  // DECISIVE: recovery re-opens the question, it does NOT answer it. The document is still unusable.
  assert(retried.uploadStatus === "quarantined", "The retry made the document usable without a scan verdict.");
  const retryReplay = (await db.query(`select public.retry_document_scan('${organization.organizationId}','${recoveryJob.documentScanJobId}','Scan relay restored after provider outage','scan-retry-0001') as r`)).rows[0].r;
  assert(retryReplay.documentScanJobId === retried.documentScanJobId && retryReplay.correlationId === retried.correlationId,
    "Replaying the retry was not idempotent.");
  await db.exec("reset role");
  const retriedState = (await db.query(`select
    (select status from private.document_scan_jobs where id='${recoveryJob.documentScanJobId}') as job_status,
    (select attempts from private.document_scan_jobs where id='${recoveryJob.documentScanJobId}') as attempts,
    (select upload_status from public.document_versions where id='${recoveryDoc.finalized.versionId}') as version_status,
    (select count(*)::integer from audit.audit_events where action_code='document.scanRetried' and resource_id='${recoveryDoc.finalized.versionId}') as audits,
    (select reason from audit.audit_events where action_code='document.scanRetried' and resource_id='${recoveryDoc.finalized.versionId}' limit 1) as reason`)).rows[0];
  assert(retriedState.job_status === "queued" && retriedState.attempts === 0, "The retry did not reset the attempt budget.");
  assert(retriedState.version_status === "quarantined", "The retry released the document before it was scanned.");
  assert(retriedState.audits === 1 && retriedState.reason === "Scan relay restored after provider outage",
    "The retry was not audited with the operator's reason.");

  // The restored scanner now produces a real verdict, and only THAT makes the document usable.
  await db.exec("set role service_role");
  const recoveryReclaim = (await db.query(`select public.claim_document_scan_jobs(10,'scan-run-recovery2') as r`)).rows[0].r;
  assert(recoveryReclaim.jobs.some((j) => j.documentScanJobId === recoveryJob.documentScanJobId), "The recovered job was not claimable again.");
  const recoveryVerdict = (await db.query(`select public.complete_document_scan('${recoveryJob.documentScanJobId}','clean','${"7".repeat(64)}','test-scanner','ref-recovered') as r`)).rows[0].r;
  assert(recoveryVerdict.uploadStatus === "clean", "The recovered scan did not clean the document.");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'`);
  const recoveredDelivery = (await db.query(`select public.deliver_document('${organization.organizationId}','${recoveryDoc.finalized.versionId}','resident_person','${invitedResidentPerson}','portal','scan-recovered-dl1') as r`)).rows[0].r;
  assert(recoveredDelivery.status === "delivered", "The recovered document was still unusable after a clean verdict.");

  // A retry is not a way to re-decide a finished scan, nor to launder a rejected document.
  await expectDatabaseError(
    () => db.query(`select public.retry_document_scan('${organization.organizationId}','${recoveryJob.documentScanJobId}','Trying to re-open a finished scan','scan-retry-done01')`),
    "DOCUMENT_SCAN_JOB_NOT_DEAD_LETTERED",
  );
  await db.exec("reset role");
  await db.exec(`update private.document_scan_jobs set status='dead_letter' where document_version_id='${scanInfectedDoc.finalized.versionId}'`);
  const infectedJobId = (await db.query(`select id from private.document_scan_jobs where document_version_id='${scanInfectedDoc.finalized.versionId}'`)).rows[0]?.id;
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'`);
  if (infectedJobId) {
    await expectDatabaseError(
      () => db.query(`select public.retry_document_scan('${organization.organizationId}','${infectedJobId}','Trying to launder an infected document','scan-retry-infect1')`),
      "DOCUMENT_VERSION_NOT_SCANNABLE",
    );
  }

  // (7) One logical state change, one correlation id. These were two independent gen_random_uuid()
  // calls, so a scan verdict could not be joined across its audit row and its outbox event.
  await db.exec("reset role");
  const scanTrace = (await db.query(`select
    (select correlation_id from audit.audit_events where action_code='document.scanned' and resource_id='${recoveryDoc.finalized.versionId}') as audit_correlation,
    (select correlation_id from private.outbox_events where event_type='document.scanned' and aggregate_id='${recoveryDoc.finalized.versionId}') as outbox_correlation`)).rows[0];
  assert(scanTrace.audit_correlation && scanTrace.audit_correlation === scanTrace.outbox_correlation,
    "A single scan verdict wrote two different correlation ids, so its audit and outbox halves cannot be joined.");
  assert(scanTrace.audit_correlation === recoveryVerdict.correlationId,
    "The scan response did not return the correlation id it actually wrote.");
  const retryTrace = (await db.query(`select
    (select correlation_id from audit.audit_events where action_code='document.scanRetried' and resource_id='${recoveryDoc.finalized.versionId}') as audit_correlation,
    (select correlation_id from private.outbox_events where event_type='document.scanRetried' and aggregate_id='${recoveryDoc.finalized.versionId}') as outbox_correlation`)).rows[0];
  assert(retryTrace.audit_correlation && retryTrace.audit_correlation === retryTrace.outbox_correlation,
    "The scan retry wrote two different correlation ids.");

  const scanRecovery = {
    deadLetterRetried: 1,
    recoveredToClean: 1,
    unauthorizedRetriesBlocked: 3,
  };

  // ── A.1: the organization-creation write boundary ────────────────────────────────────────────────
  // A4 put the published-document gate in the Next server action. That was not a boundary: a signed-in
  // browser could call public.create_organization directly with ANY p_terms_version — "", "2026-07-20",
  // "I agree" — and record a consent row against a document that was never published or shown.
  const boundaryActor = "e9000000-0000-4000-8000-0000000000c1";
  const boundaryOutsider = "e9000000-0000-4000-8000-0000000000c2";
  await db.exec(`reset role; insert into auth.users(id) values ('${boundaryActor}'),('${boundaryOutsider}')`);

  // (1) Anonymous cannot create, by either surface.
  await db.exec("set role anon");
  await expectDatabaseError(
    () => db.query(`select public.create_organization('Anon Co','anon-co','property_manager','US','en-US','America/New_York','operator_terms@1#0123456789abcdef','anon-create-0001')`),
    "permission denied for function create_organization",
  );
  await expectDatabaseError(
    () => db.query(`select public.create_organization_as_actor('${boundaryActor}','Anon Co','anon-co','property_manager','US','en-US','America/New_York','operator_terms@1#0123456789abcdef','anon-create-0002')`),
    "permission denied for function create_organization_as_actor",
  );

  // (2) DECISIVE: a signed-in browser cannot reach the privileged creation command at all. The trusted
  // actor parameter only means something if the browser can never supply it.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${boundaryActor}'`);
  await expectDatabaseError(
    () => db.query(`select public.create_organization_as_actor('${boundaryActor}','Direct Co','direct-co','property_manager','US','en-US','America/New_York','operator_terms@1#0123456789abcdef','direct-create-0001')`),
    "permission denied for function create_organization_as_actor",
  );
  // Nor can it impersonate someone else through it.
  await expectDatabaseError(
    () => db.query(`select public.create_organization_as_actor('${boundaryOutsider}','Impersonated Co','impersonated-co','property_manager','US','en-US','America/New_York','operator_terms@1#0123456789abcdef','direct-create-0002')`),
    "permission denied for function create_organization_as_actor",
  );

  // (3) An arbitrary consent version cannot create an organization. Two independent reasons, and the
  // test asserts BOTH, because either alone would be a thinner guarantee than it looks.
  //
  // First: after the contract release the browser cannot reach the creation surface at all, whatever
  // version string it carries.
  for (const bogus of ["", "  ", "2026", "short", "operator_terms@1#0123456789abcdef"]) {
    await expectDatabaseError(
      () => db.query(`select public.create_organization('Bogus Co','bogus-co','property_manager','US','en-US','America/New_York','${bogus}','bogus-create-${bogus.length}')`),
      "permission denied for function create_organization",
    );
  }
  // Second: even a trusted service_role caller — the server action itself, if it ever shipped a bug —
  // cannot record consent evidence that names no artifact.
  await db.exec("reset role; set role service_role");
  for (const bogus of ["", "  ", "2026", "short"]) {
    await expectDatabaseError(
      () => db.query(`select public.create_organization_as_actor('${boundaryActor}','Bogus Co','bogus-co','property_manager','US','en-US','America/New_York','${bogus}','bogus-svc-${bogus.length}')`),
      "CONSENT_VERSION_REQUIRED",
    );
  }
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${boundaryActor}'`);
  await db.exec("reset role");
  const bogusOrganizations = (await db.query("select count(*)::integer as c from public.organizations where slug in ('anon-co','direct-co','impersonated-co','bogus-co')")).rows[0].c;
  assert(bogusOrganizations === 0, "A bypass attempt created an organization.");

  // (4) A server-created organization records the exact resolved binding, and (7) a replay of the same
  // server action creates exactly one organization.
  const serverBinding = "operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef";
  await db.exec("set role service_role");
  const serverCreated = (await db.query(`select public.create_organization_as_actor(
    '${boundaryActor}','Boundary Works','boundary-works','property_manager','US','en-US','America/New_York','${serverBinding}','boundary-create-0001'
  ) as r`)).rows[0].r;
  assert(serverCreated.organizationId && serverCreated.roleCode === "org_owner", "The server boundary did not create the organization.");
  const serverReplay = (await db.query(`select public.create_organization_as_actor(
    '${boundaryActor}','Boundary Works','boundary-works','property_manager','US','en-US','America/New_York','${serverBinding}','boundary-create-0001'
  ) as r`)).rows[0].r;
  assert(serverReplay.organizationId === serverCreated.organizationId, "An idempotent replay created a second organization.");
  await db.exec("reset role");
  const boundaryRows = (await db.query(`select
    (select count(*)::integer from public.organizations where slug='boundary-works') as organizations,
    (select count(*)::integer from public.organization_memberships where organization_id='${serverCreated.organizationId}' and user_id='${boundaryActor}' and role_code='org_owner' and status='active') as memberships,
    (select legal_document_version from public.consent_records where organization_id='${serverCreated.organizationId}') as consent_version,
    (select count(*)::integer from audit.audit_events where resource_id='${serverCreated.organizationId}' and action_code='organization.created') as audits,
    (select count(*)::integer from private.outbox_events where aggregate_id='${serverCreated.organizationId}' and event_type='organization.created') as events`)).rows[0];
  assert(boundaryRows.organizations === 1, `A replay produced ${boundaryRows.organizations} organizations.`);
  assert(boundaryRows.memberships === 1, "The creating actor did not become the active owner.");
  assert(boundaryRows.consent_version === serverBinding,
    `Consent recorded "${boundaryRows.consent_version}" instead of the exact resolved binding.`);
  assert(boundaryRows.audits === 1 && boundaryRows.events === 1, "The server boundary lost the audit or outbox trace.");

  // An actor id that resolves to nobody is refused, so a trusted caller still cannot invent an owner.
  await db.exec("set role service_role");
  await expectDatabaseError(
    () => db.query(`select public.create_organization_as_actor('${"c".repeat(8)}-0000-4000-8000-000000000000','Ghost Co','ghost-co','property_manager','US','en-US','America/New_York','${serverBinding}','ghost-create-0001')`),
    "ACTOR_NOT_FOUND",
  );

  // The Growth trial is the 30 days file 11 specifies, not the 14 that shipped.
  await db.exec("reset role");
  const trialRow = (await db.query(`select
    extract(day from (trial_ends_at - created_at))::integer as trial_days,
    extract(day from (current_period_end - current_period_start))::integer as period_days,
    plan_code, status
    from public.organization_subscriptions where organization_id='${serverCreated.organizationId}'`)).rows[0];
  assert(trialRow.plan_code === "growth" && trialRow.status === "trialing", "The new organization did not start a Growth trial.");
  assert(trialRow.trial_days === 30, `The Growth trial expires after ${trialRow.trial_days} days, not the authoritative 30.`);
  assert(trialRow.period_days === 30, `The initial billing period is ${trialRow.period_days} days, not the authoritative 30.`);
  const responseTrialDays = Math.round(
    (new Date(serverCreated.trial.endsAt).getTime() - Date.now()) / 86_400_000,
  );
  assert(serverCreated.trial.planCode === "growth" && responseTrialDays === 30,
    `The command response advertised a ${responseTrialDays}-day trial.`);

  const organizationBoundary = {
    bypassAttemptsBlocked: 13,
    trialDays: trialRow.trial_days,
    consentBoundToBinding: boundaryRows.consent_version === serverBinding,
  };

  // ── A.1: a newly created organization becomes the active one ─────────────────────────────────────
  // Onboarding used to redirect straight to /onboarding/entity without establishing the returned
  // organizationId as context. For an operator who already belongs to another organization that is
  // not cosmetic: the entity, book and first property would have been created inside whichever
  // organization the context already pointed at — silently, in the WRONG tenant.
  //
  // This proves the database half of that journey: with A already active, creating B and then acting
  // under B's context puts every subsequent row in B and none in A.
  const twoOrgOperator = "e9000000-0000-4000-8000-0000000000d9";
  await db.exec(`reset role; insert into auth.users(id) values ('${twoOrgOperator}')`);
  await db.exec("set role service_role");
  const onboardOrgA = (await db.query(`select public.create_organization_as_actor(
    '${twoOrgOperator}','Existing Alpha','existing-alpha','property_manager','US','en-US','America/New_York',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef','onboard-a-0001'
  ) as r`)).rows[0].r;
  const onboardOrgB = (await db.query(`select public.create_organization_as_actor(
    '${twoOrgOperator}','Created Beta','created-beta','property_manager','US','en-US','America/Chicago',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef','onboard-b-0001'
  ) as r`)).rows[0].r;
  assert(onboardOrgA.organizationId !== onboardOrgB.organizationId, "The onboarding fixture did not create two organizations.");

  // The switcher source offers both; nothing has been chosen for the operator.
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${twoOrgOperator}'; set request.jwt.claim.aal='aal2'`);
  const onboardOrgs = (await db.query("select public.list_operator_organizations() as r")).rows[0].r.organizations;
  assert(onboardOrgs.length === 2, "The operator did not end up in both organizations.");

  // Continue onboarding under B — the organization just created, named explicitly, never inferred.
  const onboardEntity = (await db.query(`select public.create_operating_entity_and_book(
    '${onboardOrgB.organizationId}','Created Beta LLC','Created Beta','US','company','USD','Operating book','onboard-entity-0001'
  ) as r`)).rows[0].r;
  const onboardProperty = (await db.query(`select public.create_property(
    '${onboardOrgB.organizationId}','${onboardEntity.operatingEntityId}','${onboardEntity.accountingBookId}','US_NATIONAL',
    'Beta House','single_family','1 Beta Way',null,'Chicago','IL','60601','US','America/Chicago','onboard-property-0001'
  ) as r`)).rows[0].r;

  await db.exec("reset role");
  const onboardRows = (await db.query(`select
    (select count(*)::integer from public.operating_entities where organization_id='${onboardOrgB.organizationId}') as entities_b,
    (select count(*)::integer from public.accounting_books where organization_id='${onboardOrgB.organizationId}') as books_b,
    (select count(*)::integer from public.properties where organization_id='${onboardOrgB.organizationId}') as properties_b,
    (select count(*)::integer from public.operating_entities where organization_id='${onboardOrgA.organizationId}') as entities_a,
    (select count(*)::integer from public.accounting_books where organization_id='${onboardOrgA.organizationId}') as books_a,
    (select count(*)::integer from public.properties where organization_id='${onboardOrgA.organizationId}') as properties_a`)).rows[0];
  assert(onboardRows.entities_b === 1 && onboardRows.books_b === 1 && onboardRows.properties_b === 1,
    "Onboarding did not create the entity, book and property in the organization it just created.");
  // DECISIVE: the organization the operator already belonged to receives nothing.
  assert(onboardRows.entities_a === 0 && onboardRows.books_a === 0 && onboardRows.properties_a === 0,
    "Onboarding leaked rows into the organization the operator already belonged to.");
  assert(onboardProperty.propertyId && onboardEntity.operatingEntityId, "Onboarding did not return its own identifiers.");

  // Acting under A's context cannot reach B's property, and vice versa — the context is what decides.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${twoOrgOperator}'`);
  const betaUnderB = (await db.query(`select public.get_operator_maintenance_workspace('${onboardOrgB.organizationId}') as r`)).rows[0].r;
  const betaUnderA = (await db.query(`select public.get_operator_maintenance_workspace('${onboardOrgA.organizationId}') as r`)).rows[0].r;
  assert(Array.isArray(betaUnderB.items) && Array.isArray(betaUnderA.items),
    "The operator could not read either of their own organizations after onboarding.");
  await db.exec("reset role");

  // And the normal FIRST-organization path is unaffected: an operator with no prior membership gets
  // exactly one organization, which the context selects automatically.
  const firstTimeOperator = "e9000000-0000-4000-8000-0000000000da";
  await db.exec(`insert into auth.users(id) values ('${firstTimeOperator}'); set role service_role`);
  const firstOrg = (await db.query(`select public.create_organization_as_actor(
    '${firstTimeOperator}','First Timer','first-timer','self_managing','CA','en-CA','America/Toronto',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef','onboard-first-0001'
  ) as r`)).rows[0].r;
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${firstTimeOperator}'`);
  const firstOrgs = (await db.query("select public.list_operator_organizations() as r")).rows[0].r.organizations;
  assert(firstOrgs.length === 1 && firstOrgs[0].organizationId === firstOrg.organizationId,
    "The first-organization onboarding path no longer yields exactly one organization.");
  await db.exec("reset role");

  const twoOrgOnboarding = { organizationsForOperator: onboardOrgs.length, rowsLeakedToPriorOrganization: 0 };

  // ── A.1: sanitized runtime diagnostics ───────────────────────────────────────────────────────────
  // Batch A created failure states that live only in private tables or a cron response body: a
  // dead-lettered scan, a dead-lettered notification, a schedule the generator would refuse, a
  // property whose time zone is not a real zone. Each silently stops work and nothing surfaced any of
  // them. This proves the surface reports all four AND leaks none of the underlying data.
  await db.exec("reset role");
  await db.exec(`update public.properties set time_zone='Mars/Olympus' where id='${zoneWorld.hi.propertyId}'`);
  // The earlier support tests ended this agent's session and exercised suspension; diagnostics is a
  // support surface, so it needs its own live session like any other support query.
  await db.exec(`update private.platform_actors set status='active' where user_id='${platformAgent}'`);
  // One active session per actor is an invariant, so end whatever a previous test left open rather
  // than assuming the fixture's state.
  await db.exec(`update private.support_sessions set status='ended', ended_at=now()
    where platform_actor_id in (select id from private.platform_actors where user_id='${platformAgent}') and status='active'`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${platformAgent}'; set request.jwt.claim.aal='aal2'`);
  await db.query(`select public.start_support_session('${organization.organizationId}','Reviewing stuck runtime work for this customer.',60,'support-diagnostics-01')`);
  const diagnostics = (await db.query(`select public.support_get_runtime_diagnostics('${organization.organizationId}',100) as r`)).rows[0].r;

  // All five operational states are distinguished, because the operator's response differs: retrying
  // needs patience, dead_letter needs a human, blocked needs a configuration fix.
  const scanStates = new Set(diagnostics.documentScans.map((s) => s.state));
  assert(diagnostics.counts.deadLetterScans >= 1, "The diagnostics did not report the dead-lettered scan.");
  assert(scanStates.has("dead_letter"), "The diagnostics did not distinguish a dead-lettered scan from a retrying one.");
  assert(diagnostics.counts.blockedSchedules >= 1, "The diagnostics did not report the blocked charge schedule.");
  assert(diagnostics.chargeSchedules.every((s) => s.state === "blocked" && /^[A-Z_]+$/.test(s.reasonCode)),
    "A blocked schedule was reported without a safe reason code.");
  assert(diagnostics.counts.invalidTimeZones === 1 && diagnostics.propertyTimeZones[0].reasonCode === "UNKNOWN_TIME_ZONE",
    "The diagnostics did not report the property whose time zone is not a real zone.");
  assert(Array.isArray(diagnostics.notifications), "The diagnostics did not report notification jobs.");

  // DECISIVE: nothing sensitive travels. A diagnostic surface that leaks is worse than none.
  const diagnosticsText = JSON.stringify(diagnostics);
  for (const [label, needle] of [
    ["a storage bucket", "private-documents"],
    ["a storage path", "organizations/"],
    ["a document title", "Quiet hours notice"],
    ["a content digest", "a".repeat(64)],
    ["a secure-link token", secureTokenRaw],
    ["a recipient address", "@example.com"],
    ["a provider reference", "ref-clean-1"],
  ]) {
    assert(!diagnosticsText.includes(needle), `The runtime diagnostics leaked ${label}.`);
  }
  // Raw provider errors are classified, never echoed: a last_error can contain anything, including a
  // URL with a token in it.
  await db.exec("reset role");
  await db.exec(`update private.document_scan_jobs set last_error='https://relay.example/secret?token=abc123'
    where organization_id='${organization.organizationId}' and status='dead_letter'`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${platformAgent}'; set request.jwt.claim.aal='aal2'`);
  const classified = (await db.query(`select public.support_get_runtime_diagnostics('${organization.organizationId}',100) as r`)).rows[0].r;
  const classifiedText = JSON.stringify(classified);
  assert(!classifiedText.includes("token=abc123") && !classifiedText.includes("relay.example"),
    "The runtime diagnostics echoed a raw provider error verbatim.");
  assert(classified.documentScans.some((s) => s.reasonCode === "UNCLASSIFIED"),
    "An unrecognized failure reason was dropped instead of being reported as unclassified.");

  // Reading diagnostics is itself audited, like every other support query.
  await db.exec("reset role");
  const diagnosticsAudits = (await db.query(`select count(*)::integer as c from audit.audit_events
    where action_code='support.viewed_runtime_diagnostics' and organization_id='${organization.organizationId}'`)).rows[0].c;
  assert(diagnosticsAudits === 2, `Diagnostics reads wrote ${diagnosticsAudits} audit rows instead of 2.`);

  // It is a SUPPORT surface, gated twice. An organization's own administrator is not a platform actor
  // and is refused before any session question is asked; so is a resident.
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'; set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query(`select public.support_get_runtime_diagnostics('${organization.organizationId}',100)`), "NOT_PLATFORM_ACTOR");
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${resident}'`);
  await expectDatabaseError(() => db.query(`select public.support_get_runtime_diagnostics('${organization.organizationId}',100)`), "NOT_PLATFORM_ACTOR");
  // And a platform actor WITHOUT a live session for this organization is refused too, so the session
  // requirement is real rather than implied by the actor check.
  await db.exec("reset role");
  await db.exec(`update private.support_sessions set status='ended', ended_at=now()
    where platform_actor_id in (select id from private.platform_actors where user_id='${platformAgent}') and status='active'`);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${platformAgent}'; set request.jwt.claim.aal='aal2'`);
  await expectDatabaseError(() => db.query(`select public.support_get_runtime_diagnostics('${organization.organizationId}',100)`), "SUPPORT_SESSION_REQUIRED");
  await db.exec("reset role; set role anon");
  await expectDatabaseError(() => db.query(`select public.support_get_runtime_diagnostics('${organization.organizationId}',100)`), "permission denied for function support_get_runtime_diagnostics");

  await db.exec(`reset role; update public.properties set time_zone='Pacific/Honolulu' where id='${zoneWorld.hi.propertyId}'`);

  const runtimeDiagnostics = {
    deadLetterScans: diagnostics.counts.deadLetterScans,
    blockedSchedules: diagnostics.counts.blockedSchedules,
    invalidTimeZones: diagnostics.counts.invalidTimeZones,
  };

  const staffContinuityOrg = (await createOrganizationAsServer(db, admin,
    "'Staff Continuity','staff-continuity','property_manager','US','en-US','America/New_York','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef','staff-continuity-org'",
    { aal: "aal2" },
  )).rows[0].result;
  const currentOwnerId = staffContinuityOrg.membershipId;
  const secondOwnerId = "d6000000-0000-4000-8000-000000000001";
  const successorId = "d6000000-0000-4000-8000-000000000002";
  const successorInviteHash = "e4".repeat(32);
  const handoffAt = "2099-01-01T00:00:00Z";
  await db.exec(`reset role;
    insert into public.organization_memberships(id,organization_id,user_id,role_code,status,starts_at)
    values
      ('${secondOwnerId}','${staffContinuityOrg.organizationId}','${ownerA}','org_owner','active',now()),
      ('${successorId}','${staffContinuityOrg.organizationId}','${ownerB}','org_owner','invited',now());
    insert into public.invitations(
      organization_id,invitation_type,email,membership_id,token_hash,token_prefix,locale,redirect_surface,expires_at
    ) values (
      '${staffContinuityOrg.organizationId}','organization_member','successor@example.invalid','${successorId}',
      '${successorInviteHash}','e4e4e4e4','en-US','crecy_os',now()+interval '1 hour'
    );
    set role authenticated; set request.jwt.claim.sub='${admin}';
  `);
  await db.query(`select public.update_staff_membership(
    '${secondOwnerId}','org_owner','active',null,'${handoffAt}',true,1,'Scheduled owner handoff','owner-continuity-finite'
  )`);
  await db.exec(`set request.jwt.claim.sub='${ownerA}'`);
  await expectDatabaseError(() => db.query(`select public.update_staff_membership(
    '${currentOwnerId}','org_owner','active',null,'${handoffAt}',true,1,'Scheduled owner handoff','owner-continuity-final'
  )`), "SOLE_OWNER_REQUIRED");
  await expectDatabaseError(() => db.query(`select public.revoke_staff_membership(
    '${currentOwnerId}',1,'Transfer current owner privileges','owner-continuity-revoke'
  )`), "SOLE_OWNER_REQUIRED");
  await db.exec(`set request.jwt.claim.sub='${admin}'`);
  await expectDatabaseError(() => db.query(`select public.update_staff_membership(
    '${successorId}','org_owner','active',null,null,true,1,'Activate pending successor','owner-continuity-pending'
  )`), "MEMBERSHIP_INVITATION_PENDING");
  await db.exec(`set request.jwt.claim.sub='${ownerB}'`);
  await db.query(`select public.accept_staff_invitation('${successorInviteHash}')`);
  await db.exec(`set request.jwt.claim.sub='${admin}'`);
  await db.query(`select public.update_staff_membership(
    '${successorId}','org_owner','active','${handoffAt}',null,true,2,'Schedule accepted successor','owner-continuity-succession'
  )`);
  await db.exec(`set request.jwt.claim.sub='${ownerA}'`);
  const continuousHandoff = (await db.query(`select public.update_staff_membership(
    '${currentOwnerId}','org_owner','active',null,'${handoffAt}',true,1,'Scheduled owner handoff','owner-continuity-final'
  ) as result`)).rows[0].result;
  assert(continuousHandoff.version === 2 && Date.parse(continuousHandoff.endsAt) === Date.parse(handoffAt),
    "An accepted successor at the exact handoff did not preserve owner coverage.");

  await validateDocumentSigningBoundary(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId, admin,
    signer: invitedResidentUser, personId: invitedResidentPerson, outsider: deliveryOutsider,
    documentId: deliveryDoc, versionId: deliveryVersion,
  });

  const homeownerRental = await validateHomeownerRental(db, { assert, expectDatabaseError, createOrganizationAsServer });
  const homeownerLease = await validateHomeownerLease(db, { assert, expectDatabaseError, createOrganizationAsServer });
  const sharedListing = await validateSharedListing(db, { assert, expectDatabaseError, createOrganizationAsServer });
  await db.exec(resendNotificationReceiptsSql);
  const resendReceipts = await validateResendNotificationReceipts(db, { assert, expectDatabaseError });
  const rentalInquiry = await validateRentalInquiry(db, { assert, expectDatabaseError, createOrganizationAsServer });
  const rentalTour = await validateRentalTour(db, { assert, expectDatabaseError, createOrganizationAsServer });
  const rentalApplication = await validateRentalApplication(db, { assert, expectDatabaseError });
  await db.exec(rentalApplicationRecoverySql);
  Object.assign(rentalApplication, { accessRecovery: await validateRentalApplicationRecovery(db, { assert, expectDatabaseError }) });
  const rentalMarketplace = await validateRentalMarketplace(db, { assert, expectDatabaseError });
  const tenancyEpisodes = await validateTenancyEpisodes(db, { assert, expectDatabaseError, createOrganizationAsServer });
  const tenancyCloseout = await validateTenancyCloseout(db, { assert, expectDatabaseError, createOrganizationAsServer });
  const tenancyDeposit = await validateTenancyDeposit(db, { assert, expectDatabaseError });
  const rentalAgreements = await validateRentalAgreements(db, { assert, expectDatabaseError });
  await db.exec(await readFile(resolve(root, "supabase/migrations/20261123055219_applicant_agreement_claim_and_binding.sql"), "utf8"));
  await db.exec(await readFile(resolve(root, "supabase/migrations-contract/20261123060522_retire_unapproved_application_agreement_issue.sql"), "utf8"));
  await db.exec(await readFile(resolve(root, "supabase/migrations/20261122144012_queue_attempt_and_runtime_health.sql"), "utf8"));
  await db.exec(await readFile(resolve(root, "supabase/migrations/20261122152304_record_tenancy_move_in_handover.sql"), "utf8"));
  for (const migration of [
    "20261123055428_rental_lifecycle_notifications.sql",
    "20261123055758_rental_tour_changes.sql",
    "20261123060114_private_rental_conversations.sql",
    "20261123061152_rental_unit_activity_timeline.sql",
    "20261123062221_agreement_invitation_delivery_state.sql",
    "20261123125332_rental_application_progress_and_decisions.sql",
    "20261123125342_rental_agreement_invitation_recovery.sql",
    "20261123125349_accelerate_private_rental_evidence_scans.sql",
    "20261123125557_pause_listing_when_applicant_lease_is_executed.sql",
    "20261123125907_maintain_vercel_scanner_signature_snapshot.sql",
    "20261123130410_manage_verified_renter_tours.sql",
    "20261123130423_resident_move_in_checklist.sql",
    "20261123130632_gate_rental_application_document_intake.sql",
  ]) {
    await db.exec(await readFile(resolve(root, "supabase/migrations", migration), "utf8"));
  }
  const { validateRentalWorkflowCommunication } = await import("./validate-rental-workflow-communication.mjs");
  await db.exec("reset role; set role authenticated");
  await expectDatabaseError(() => db.query("select public.get_current_vercel_scanner_snapshot()"), "permission denied");
  await db.exec("reset role; set role service_role");
  const refreshClaim = "d11d6401-020b-4877-a772-031baad52fb5";
  const otherRefresh = "af01196f-6770-4cf6-99f7-bfda6ec906dc";
  const getSnapshot = async () => (await db.query("select public.get_current_vercel_scanner_snapshot() as id")).rows[0].id;
  const claimSnapshot = async (claim) => (await db.query("select public.claim_vercel_scanner_snapshot_refresh($1,'snap_seed_fixture') as id", [claim])).rows[0].id;
  const publishSnapshot = async (claim, old) => (await db.query(`select public.complete_vercel_scanner_snapshot_refresh(
    $1,'snap_current_fixture',now()-make_interval(hours=>$2),now()+interval '6 days') as ok`, [claim,old])).rows[0].ok;
  assert(await getSnapshot() === null && await claimSnapshot(refreshClaim) === "snap_seed_fixture" && await claimSnapshot(otherRefresh) === null,
    "Only one scanner refresh worker may claim the cold image.");
  assert(!await publishSnapshot(otherRefresh,2) && !await publishSnapshot(refreshClaim,52) && await publishSnapshot(refreshClaim,2),
    "Scanner snapshot publication was not fenced by the active worker and signature age.");
  assert(await getSnapshot() === "snap_current_fixture", "The verified scanner snapshot was not selectable.");
  await db.exec("reset role");
  const { validateRentalEvidenceScanAdmission } = await import("./validate-rental-evidence-scan-admission.mjs");
  const { validateRentalProspectTours } = await import("./validate-rental-prospect-tours.mjs");
  Object.assign(rentalInquiry, { workflow: await validateRentalWorkflowCommunication(db, {
    assert, expectDatabaseError, createOrganizationAsServer,
    proveRenterTours: (connection, fixture) => validateRentalProspectTours(connection, { assert, expectDatabaseError }, fixture),
  }) });
  Object.assign(rentalAgreements, await validateFirstTimeAgreementSigning(db, {
    assert, expectDatabaseError, assertNotifications: true, assertActivity: true, assertDelivery: true, assertRecovery: true,
    assertMoveIn: true,
  }));
  Object.assign(rentalApplication, { privateEvidence: await validateRentalEvidence(db, {
    assert, expectDatabaseError,
    proveScanAdmission: (connection, fixture) => validateRentalEvidenceScanAdmission(connection, { assert, expectDatabaseError }, fixture),
    proveSelectedAgreement: (connection, fixture) => proveSelectedApplicationAgreement(connection, fixture, {
      assert, expectDatabaseError, assertListingPaused: true,
    }),
  }) });
  for (const filename of [
    "20261204010300_enforce_listing_availability.sql",
    "20261204010310_release_unstarted_reservation.sql",
    "20261204010320_enable_professional_listing_inboxes.sql",
    "20261204010510_record_tenancy_condition_inspections.sql",
    "20261204020600_share_finalized_condition_inspections.sql",
    "20261204020610_link_inspection_evidence.sql",
    "20261204020640_create_repair_from_inspection.sql",
    "20261204020650_compare_finalized_condition_inspections.sql",
    "20261204020660_share_inspection_deposit_notices.sql",
    "20261204020680_reuse_condition_checklist_templates.sql",
    "20261204020720_use_property_date_for_existing_lease.sql",
    "20261204020730_pin_existing_lease_document_version.sql",
  ]) {
    await db.exec(await readFile(resolve(root, "supabase/migrations", filename), "utf8"));
  }
  await db.exec(await readFile(resolve(root, "supabase/migrations/20261210200400_page_tenancy_move_in_history.sql"), "utf8"));
  const tenancyMoveIn = await validateTenancyMoveIn(db, {
    assert, expectDatabaseError, migrationsApplied: true, assertResidentChecklist: true, assertListingAvailability: true,
    assertConditionInspection: true, assertInspectionDelivery: true, assertInspectionEvidence: true, assertInspectionRepair: true,
    assertInspectionComparison: true, assertDepositNotices: true, assertDirectSignedVersion: true, assertHistoryPage: true,
  });
  const tenancyRenewal = await validateTenancyRenewal(db, { assert, expectDatabaseError, createOrganizationAsServer });
  const signedImport = await validateImportedTenancyAgreement(db, {
    assert, expectDatabaseError, assertReservationRelease: true, assertProfessionalListing: true,
  });
  await db.exec("reset role");
  await db.exec(await readFile(resolve(root, "supabase/migrations/20261204020100_convert_professional_contact_applications.sql"), "utf8"));
  const professionalApplication = await validateFirstTimeAgreementSigning(db, { assert, expectDatabaseError, professional: true });
  await db.exec("reset role");
  await db.exec(await readFile(resolve(root, "supabase/migrations/20261204020110_name_verified_application_co_lessees.sql"), "utf8"));
  const namedCoLesseeAgreement = await validateFirstTimeAgreementSigning(db, { assert, expectDatabaseError, professional: true, namedCoLessee: true });
  await db.exec("reset role");
  await db.exec(await readFile(resolve(root, "supabase/migrations/20261204020120_delegate_professional_lease_preparation.sql"), "utf8"));
  const delegatedAgreement = await validateFirstTimeAgreementSigning(db, {
    assert, expectDatabaseError, professional: true, namedCoLessee: true, delegatedPreparation: true,
  });
  await db.exec("reset role");
  await db.exec(await readFile(resolve(root, "supabase/migrations/20261204020130_claim_joint_first_time_agreement_signers.sql"), "utf8"));
  const jointFirstTimeAgreement = await validateFirstTimeAgreementSigning(db, {
    assert, expectDatabaseError, professional: true, jointFirstTime: true, assertNotifications: true,
  });
  await db.exec("reset role");
  await db.exec(await readFile(resolve(root, "supabase/migrations/20261204020330_fence_workspace_public_leasing_admission.sql"), "utf8"));
  await db.exec(await readFile(resolve(root, "supabase/migrations/20261204020500_page_signed_agreement_choices.sql"), "utf8"));
  const signedImportChoices = await validateImportedTenancyAgreement(db, {
    assert, expectDatabaseError, migrationsApplied: true, assertChoicePages: true, fixtureSlug: "paged-import-agreement-fixture",
  });
  const maintenanceCostApproval = await validateMaintenanceCostApproval(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId,
    propertyId: property.propertyId, tenancyId: activation.tenancyId, admin,
    resident, ownerA, ownerB, ownerEntityA, ownerEntityB, successor: deliveryOutsider,
  });
  await validatePlatformBilling(db);
  await db.exec(organizationClosureDepositsSql);
  await db.exec(workspaceClosureReviewSql);
  await db.exec(await readFile(resolve(root, "supabase/migrations/20261204010610_include_open_operations_in_closure_readiness.sql"), "utf8"));
  await validateOrganizationClosure(db);
  // Exercise the legacy fixture paths before retiring the unfenced worker commands.
  await validateRuntimeReliability(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId, ownerUserId: admin, attemptMigrationApplied: true,
    documentId: deliveryDoc, platformAdmin, platformAgent,
  });
  const privacyRequestContinuity = await validatePrivacyRequestContinuity(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId, otherOrganizationId: ctxOrgB.organizationId,
  });
  const privacyFulfillment = await validatePrivacyFulfillment(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId, otherOrganizationId: ctxOrgB.organizationId,
  });
  const financeContinuity = await validateFinanceContinuity(db, { assert, expectDatabaseError });
  const unappliedRentCash = await validateUnappliedRentCash(db, { assert, expectDatabaseError });
  await db.exec("reset role");
  for (const filename of [
    "20261204020620_record_external_vendor_settlement.sql",
    "20261204020630_include_unapplied_and_vendor_closure_balances.sql",
    "20261204020300_prepare_portfolio_export.sql",
  ]) {
    await db.exec(await readFile(resolve(root, "supabase/migrations", filename), "utf8"));
  }
  const vendorSettlement = await validateVendorSettlement(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId, workOrderId: workOrder.workOrderId, admin, outsider: resident,
  });
  const portfolioExport = await validatePortfolioExport(db);
  await db.exec(await readFile(resolve(root, "supabase/migrations/20261204010500_record_operational_follow_ups.sql"), "utf8"));
  const operationalFollowUps = await validateOperationalFollowUps(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId, otherOrganizationId: ctxOrgB.organizationId,
    propertyId: property.propertyId, admin, resident, workOrderId: costGuardWorkOrder.workOrderId,
    conversationId: residentConversation.conversationId,
  });
  for (const filename of [
    "20261204010100_scope_operational_queues.sql",
    "20261204010101_index_rental_case_queues.sql",
    "20261204010102_page_rental_conversation_history.sql",
    "20260918163000_signup_activation_throttle.sql",
    "20261204010400_signup_pricing_intent.sql",
    "20261204010410_resume_workspace_book_setup.sql",
    "20261204010600_enterprise_assessment_intake.sql",
    "20261204020310_record_assisted_workspace_validation.sql",
    "20261204020320_record_assisted_cutover_review.sql",
    "20261204020400_resume_organization_setup.sql",
    "20261204020410_resume_inventory_setup.sql",
    "20261214141000_record_deferred_rental_setup_choice.sql",
    "20261204020510_record_work_order_visit_recovery.sql",
    "20261204020670_order_resident_visit_updates_by_work_order_version.sql",
    "20261214064500_page_rental_conversation_initial_summary.sql",
  ]) {
    await db.exec(await readFile(resolve(root, "supabase/migrations", filename), "utf8"));
  }
  const operationalQueues = await validateOperationalQueues(db, { assertVisitRecovery: true });
  const enterpriseAssessment = await validateEnterpriseAssessment(db);
  const onboardingSetup = await validateOnboardingSetup(db);
  const onboardingInputDrafts = await validateOnboardingInputDrafts(db);
  const assistedImplementation = await validateAssistedImplementation(db);
  const assistedCutover = await validateAssistedCutover(db);
  await validateInspectionTemplates(db);
  for (const filename of [
    "20261204020800_stage_assisted_scheduled_possession.sql",
    "20261204020900_record_signed_rent_only_renewal.sql",
    "20261204021000_fence_and_share_charge_allocation_preflight.sql",
    "20261204021100_revise_work_order_estimate_approval.sql",
    "20261204021200_preserve_historical_payment_exports.sql",
    "20261204021210_fence_recurring_rent_during_workspace_closure.sql",
    "20261204021300_record_management_agreement_evidence.sql",
    "20261204021310_export_management_agreement_evidence.sql",
    "20261204021400_fence_workspace_inventory_agreement_and_import_admission.sql",
    "20261204021500_include_worker_obligations_in_closure_readiness.sql",
    "20261204021600_fence_workspace_future_leasing_admission.sql",
    "20261204021680_emit_management_agreement_evidence_events.sql",
    "20261204021690_project_operator_owner_workspace.sql",
    "20261204021700_explain_reservation_release_financial_blockers.sql",
    "20261204021750_add_local_workspace_fair_queue_claims.sql",
    "20261204021780_serialize_scheduled_reservation_updates.sql",
    "20261204021800_approve_assisted_import_before_commit.sql",
    "20261204021840_page_operator_owner_directory.sql",
    "20261204021900_record_uncommitted_import_cancellation.sql",
    "20261204021920_preserve_existing_owner_remittance_settlement.sql",
    "20261204021940_serialize_professional_lease_authority.sql",
    "20261204021980_bind_runtime_heartbeats_to_deployment.sql",
    "20261204022000_timestamp_runtime_observations_after_read.sql",
    "20261204022020_dispose_unassigned_maintenance_requests.sql",
    "20261204022100_record_workspace_intake_pause.sql",
    "20261204022210_preserve_privacy_job_holds_on_cancellation.sql",
    "20261204022230_include_restricted_evidence_scans_in_closure_readiness.sql",
    "20261204022260_record_portfolio_archive_generation.sql",
    "20261204022270_fence_terminal_maintenance_assignment_after_workspace_closure.sql",
    "20261204022300_schedule_tenancy_condition_inspections.sql",
    "20261204022320_page_operator_rental_agreements.sql",
    "20261204022330_record_workspace_archive_review.sql",
    "20261204022340_page_workspace_privacy_cases.sql",
    "20261204022350_fence_staff_invitations_after_workspace_closure.sql",
    "20261204022360_fence_restricted_evidence_scan_claims_during_closure.sql",
    "20261204022370_page_operator_owner_approvals.sql",
    "20261204022380_include_verified_tour_requests_in_attention.sql",
    "20261204022390_show_operator_owner_approval_rounds.sql",
    "20261204022400_observe_restricted_evidence_queue.sql",
    "20261204022420_project_assisted_possession_recovery.sql",
    "20261204022440_page_operator_document_register.sql",
    "20261204022450_read_operator_document_delivery_history.sql",
    "20261204022460_page_operator_import_sources.sql",
    "20261204022470_select_scoped_document_delivery_recipients.sql",
    "20261204022480_page_operator_import_register.sql",
    "20261204022490_page_operator_property_register.sql",
    "20261204022500_get_operator_property_workspace.sql",
    "20261204022510_project_property_control_permissions.sql",
    "20261204022520_guard_owner_accounting_staff_authority.sql",
    "20261204022530_link_dashboard_owner_approval_actions.sql",
    "20261204022540_page_workspace_closure_deposit_blockers.sql",
    "20261204022550_list_owner_remittance_statement_series.sql",
    "20261204022600_page_operator_resident_directory.sql",
    "20261204022620_page_workspace_archive_review_history.sql",
    "20261204022630_page_professional_existing_lease_options.sql",
    "20261204022660_page_standalone_agreement_issue_options.sql",
    "20261204022670_page_vendor_settlement_history.sql",
    "20261204022680_page_condition_inspection_evidence.sql",
    "20261204022690_page_operator_finalized_owner_statements.sql",
    "20261204022700_include_inspection_appointments_in_attention.sql",
    "20261204022710_project_manual_payment_reference_correction_history.sql",
    "20261204022720_page_owner_portal_statement_history.sql",
    "20261204022730_page_management_agreement_evidence_options.sql",
    "20261204022740_restore_terminal_application_signing_links.sql",
    "20261217100000_owner_property_occupancy.sql",
    "20261217120000_owner_approval_evidence.sql",
    "20261217130000_show_property_address_line2.sql",
    "20261218070000_make_opening_balances_payable.sql",
    "20261218090000_route_maintenance_and_operational_notifications.sql",
    "20261218100000_post_void_and_reprice_tenancy_charges.sql",
    "20261218110000_tenancy_payment_rules.sql",
    "20261218120000_deposit_deadline_forwarding_address_final_statement.sql",
    "20261218130000_email_first_owner_approval_and_visit_times.sql",
    "20261218140000_share_maintenance_request_photos.sql",
    "20261218150000_work_order_resident_note.sql",
    "20261218160000_revoke_browser_table_maintenance_privileges.sql",
    "20261218170000_owner_approval_limit_setting.sql",
    "20261218180000_rent_roll_and_receivable_aging.sql",
    "20261218190000_property_management_fees.sql",
    "20261218190100_enable_rls_on_management_fee_tables.sql",
    "20261218200000_record_rental_agreement_signing_context.sql",
    "20261218210000_email_standalone_agreement_signers.sql",
    "20261218220000_read_signed_agreement_renters.sql",
    "20261218230000_show_recent_announcements_to_new_recipients.sql",
    "20261219010000_maintenance_technician_role.sql",
    "20261219020000_email_vendor_on_work_order_assignment.sql",
    "20261219030000_scoped_coordinators_see_vendor_directory.sql",
    "20261219040000_invite_renters_before_move_in.sql",
    "20261219050000_friction_fixes.sql",
  ]) {
    await db.exec(await readFile(resolve(root, "supabase/migrations", filename), "utf8"));
  }
  // Browser roles reach tables only through SELECT policies and checked commands. TRUNCATE ignores
  // row-level security, so neither they nor any table created later may hold it (or REFERENCES/TRIGGER).
  await db.exec("reset role");
  const maintenancePrivileges = (await db.query(`select count(*)::int as n from pg_class c
    join pg_namespace n on n.oid=c.relnamespace cross join unnest(array['anon','authenticated']) as r(role_name)
    where n.nspname='public' and c.relkind in ('r','p') and (has_table_privilege(r.role_name,c.oid,'TRUNCATE')
      or has_table_privilege(r.role_name,c.oid,'REFERENCES') or has_table_privilege(r.role_name,c.oid,'TRIGGER'))`)).rows[0].n;
  assert(maintenancePrivileges === 0, `${maintenancePrivileges} public table grants still let a browser role truncate, reference or trigger.`);
  await db.exec("create table public.privilege_probe(id integer)");
  const probe = (await db.query(`select has_table_privilege('anon','public.privilege_probe','TRUNCATE')
    or has_table_privilege('authenticated','public.privilege_probe','TRUNCATE') as leaked`)).rows[0].leaked;
  await db.exec("drop table public.privilege_probe");
  assert(probe === false, "A table created after the migrations would let a browser role truncate it.");
  const openingBalanceCharges = await validateOpeningBalanceCharges(db, {
    admin, tenancyId: activation.tenancyId, evidenceDocumentId,
  });
  await validateOwnerPropertyOccupancy(db, {
    organizationId: organization.organizationId, propertyId: property.propertyId, admin, resident,
  });
  {
    // The property workspace now carries address line 2, exactly as stored.
    const stored = (await db.query("select address_line2 from public.properties where id=$1", [property.propertyId])).rows[0].address_line2;
    await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${admin}'; set request.jwt.claim.aal='aal1'`);
    const workspace = (await db.query("select public.get_operator_property_workspace($1,$2,null,'current',null,10) as result",
      [organization.organizationId, property.propertyId])).rows[0].result;
    await db.exec("reset role");
    assert(Object.hasOwn(workspace.property, "addressLine2") && workspace.property.addressLine2 === stored,
      "Property workspace did not return address line 2 as stored.");
    assert(workspace.property.addressLine1, "Property workspace lost address line 1 after the address line 2 patch.");
  }
  const ownerApprovalEvidence = await validateOwnerApprovalEvidence(db, {
    organizationId: organization.organizationId, propertyId: property.propertyId,
    otherOrganizationId: ctxOrgB.organizationId, otherPropertyId: ctxPropertyB.propertyId,
    admin, resident, coordinator: scopedCoordinator, ownerA, ownerB, ownerEntityA, ownerEntityB,
    approvalA: approvalA.id, approvalB: approvalB.id, evidenceDocumentId: evidenceDocument.documentId,
    workOrderId: highCostWorkOrder.workOrderId, otherWorkOrderId: workOrder.workOrderId,
  });
  await validateFirstTimeAgreementSigning(db, { assert, expectDatabaseError, professional: true, assertTerminalRecovery: true });
  rentalAgreements.terminalApplicationRecovery = true;
  Object.assign(rentalAgreements, await validateRentalAgreementWorkspaceBindingUpgrade(db, { assert, expectDatabaseError }));
  // After the workspace-binding upgrade, as in production: standalone agreements invite renters without accounts.
  await db.exec(await readFile(resolve(root, "supabase/migrations/20261219060000_invite_first_time_standalone_renters.sql"), "utf8"));
  rentalAgreements.firstTimeStandaloneRenters = await validateStandaloneFirstTimeRenters(db, { assert, expectDatabaseError });
  await db.exec("reset role");
  await db.exec(await readFile(resolve(root, "supabase/migrations/20261219070000_recurring_charges_and_late_fees.sql"), "utf8"));
  const recordEdits = await validateRecordEdits(db, { assert, expectDatabaseError });
  const operationalNotifications = await validateOperationalNotifications(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId, propertyId: property.propertyId,
    tenancyId: activation.tenancyId, admin, resident, coordinator: scopedCoordinator,
    coordinatorMembershipId: "c8000000-0000-4000-8000-000000000008", ownerUser: ownerA, ownerEntityId: ownerEntityA,
  });
  const tenancyCharges = await validateTenancyCharges(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId, tenancyId: activation.tenancyId,
    admin, resident, coordinator: scopedCoordinator,
  });
  const tenancyPaymentRules = await validateTenancyPaymentRules(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId, tenancyId: activation.tenancyId,
    admin, resident, coordinator: scopedCoordinator,
  });
  const recurringChargesAndLateFees = await validateRecurringChargesAndLateFees(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId, tenancyId: activation.tenancyId,
    admin, resident, coordinator: scopedCoordinator,
  });
  const moveOutStatement = await validateMoveOutStatement(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId, tenancyId: activation.tenancyId,
    admin, resident, coordinator: scopedCoordinator,
  });
  const requestPhotosAndVisitMail = await validateRequestPhotosAndVisitMail(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId, propertyId: property.propertyId,
    otherOrganizationId: ctxOrgB.organizationId, tenancyId: activation.tenancyId, vendorId: vendor.vendorId,
    admin, resident, coordinator: scopedCoordinator, ownerA, ownerB, ownerEntityA, otherApprovalId: approvalA.id,
  });
  const maintenanceTechnician = await validateMaintenanceTechnician(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId, propertyId: property.propertyId,
    otherOrganizationId: ctxOrgB.organizationId, tenancyId: activation.tenancyId, vendorId: vendor.vendorId,
    resident, coordinator: scopedCoordinator,
  });
  const vendorAssignmentEmail = await validateVendorAssignmentEmail(db, {
    assert, organizationId: organization.organizationId, tenancyId: activation.tenancyId, vendorId: vendor.vendorId,
    resident, coordinator: scopedCoordinator,
  });
  const scopedVendorDirectory = await validateScopedVendorDirectory(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId, otherOrganizationId: ctxOrgB.organizationId,
    propertyId: property.propertyId, vendorId: vendor.vendorId, admin, coordinator: scopedCoordinator,
  });
  const ownerApprovalLimit = await validateOwnerApprovalLimit(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId, otherOrganizationId: ctxOrgB.organizationId,
    tenancyId: activation.tenancyId, vendorId: vendor.vendorId, admin, coordinator: scopedCoordinator, resident, ownerA,
  });
  const rentRoll = await validateRentRoll(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId, otherOrganizationId: ctxOrgB.organizationId,
    tenancyId: activation.tenancyId, admin, coordinator: scopedCoordinator, resident, ownerA,
  });
  const managementFees = await validateManagementFees(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId, otherOrganizationId: ctxOrgB.organizationId,
    bookId: entity.accountingBookId, propertyId: property.propertyId, ownerEntityA, ownerEntityB,
    admin, coordinator: scopedCoordinator, resident, ownerA,
  });
  const agreementSigningContext = await validateAgreementSigningContext(db, { assert, expectDatabaseError });
  const futureRenterInvite = await validateFutureRenterInvite(db, { assert, expectDatabaseError, createOrganizationAsServer });
  const frictionFixes = await validateFrictionFixes(db, { assert, expectDatabaseError, createOrganizationAsServer });
  await db.exec("reset role");
  await db.exec(await readFile(resolve(root, "supabase/migrations/20261219080000_staff_profile_photos.sql"), "utf8"));
  await db.exec(await readFile(resolve(root, "supabase/migrations/20261219090000_set_my_display_name.sql"), "utf8"));
  const staffProfilePhotos = await validateStaffProfilePhotos(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId, propertyId: property.propertyId,
    tenancyId: activation.tenancyId, admin, resident, coordinator: scopedCoordinator,
  });
  await db.exec("reset role");
  await db.exec(await readFile(resolve(root, "supabase/migrations/20261219100000_web_push_notifications.sql"), "utf8"));
  const webPush = await validateWebPush(db, { assert, expectDatabaseError, organizationId: organization.organizationId });
  await db.exec("reset role");
  await db.exec(await readFile(resolve(root, "supabase/migrations/20261219110000_text_message_notifications.sql"), "utf8"));
  const textMessages = await validateTextMessages(db, { assert, expectDatabaseError, organizationId: organization.organizationId });
  await db.exec("reset role");
  await db.exec(await readFile(resolve(root, "supabase/migrations/20261219120000_after_hours_on_call.sql"), "utf8"));
  const afterHours = await validateAfterHours(db, {
    assert, expectDatabaseError, organizationId: organization.organizationId, propertyId: property.propertyId,
    tenancyId: activation.tenancyId, admin, coordinator: scopedCoordinator, resident,
  });
  const lateAnnouncementRecipients = await validateLateAnnouncementRecipients(db, {
    assert, organizationId: organization.organizationId, propertyId: property.propertyId, admin, resident, ownerA,
  });
  await db.exec("reset role");
  await db.query("update public.organizations set status='closed' where id=$1", [organization.organizationId]);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${admin}'; set request.jwt.claim.aal='aal2'`);
  const closureExport = (await db.query(
    "select public.get_operator_payment_export_for_organization($1) as result", [organization.organizationId],
  )).rows[0].result;
  assert(closureExport.items.some((item) => item.paymentId === payment.paymentId),
    "Authorized historical payment disappeared when the workspace closed.");
  const closureWorkerCounts = await validateWorkspaceClosureWorkerCounts(db);
  await db.close();
  return { operationalNotifications, tenancyCharges, tenancyPaymentRules, recurringChargesAndLateFees, staffProfilePhotos, webPush, textMessages, afterHours, moveOutStatement, requestPhotosAndVisitMail, ownerApprovalLimit, rentRoll, managementFees, agreementSigningContext, lateAnnouncementRecipients, maintenanceTechnician, vendorAssignmentEmail, scopedVendorDirectory, futureRenterInvite, frictionFixes, openingBalanceCharges, recordEdits, ownerApprovalEvidence, professionalApplication, namedCoLesseeAgreement, delegatedAgreement, jointFirstTimeAgreement, signedImportChoices, unappliedRentCash, vendorSettlement, portfolioExport, closureWorkerCounts, assistedImplementation, assistedCutover, onboardingInputDrafts, enterpriseAssessment, financeContinuity, operationalFollowUps, operationalQueues, inspectionTemplates: true, onboardingSetup, resendReceipts, tenancyRenewal, signedImport, tenancyDeposit, tenancyMoveIn, privacyFulfillment, privacyRequestContinuity, rentalAgreements, tenancyCloseout, tenancyEpisodes, maintenanceCostApproval, rentalMarketplace, rentalApplication, rentalTour, rentalInquiry, sharedListing, homeownerLease, homeownerRental, generatedCharges: generated.generatedCount, replayedCharge: replay.replayed, manualPayments: 1, paymentCorrections: 3, providerConnections: providerTraces.connections, residentPaymentSessions: 5, persistedRefunds: operatorRefunds, paymentDisputes: 3, settlementBatches: 2, reconciliationExceptions: 2, maintenanceRequests: 1, vendors: 1, workOrders: 2, workOrderTransitions: workOrderTraces.statuschanges, ownerRemittances: workOrderTraces.remittanceevents, conversationMessages: messageTraces.messages, announcements: announcementTraces.announcements, announcementDeliveries: announcementTraces.deliveries, privacyRequests: privacyTraces.requests, privacyRequestJobs: privacyTraces.jobs, staffInvitations: staffTraces.invitations, staffInvitationNotifications: staffTraces.notification_jobs, staffRevocations: staffTraces.revoked_audits, notificationPreferenceUpdates: preferenceTraces.audits, relationshipInvitations: relationshipInviteTraces.invited, relationshipActivations: relationshipInviteTraces.activated, workOrderCostMinor: workOrderCost.amountMinor, receivableWriteOffMinor: writeOff.writtenOffMinor, balanceMinor: residentSummary.items[0].balanceMinor, outsiderCharges, documentDeliveries: 1, documentAcknowledgements: documentDeliveryTrace.acknowledged_audits, documentScanJobs: scanLifecycle.enqueued, scanCleanedVersions: 1, scanRejectedVersions: 1, scanDeadLettered: scanLifecycle.deadLettered, scanStallSwept: scanLifecycle.stallSwept , schedulerZones: schedulerTimeZones.zones, schedulerBoundaryDueZones: schedulerTimeZones.boundaryDueZones, sweptUploadGrants: schedulerTimeZones.expiredUploadGrants, sweptIdempotencyRecords: schedulerTimeZones.purgedIdempotencyRecords , switcherOrganizations: organizationContext.switcherOrganizations, unscopedSurfacesClosed: organizationContext.unscopedSurfacesClosed, auditedScopedSurfaces: organizationContext.auditedSurfaces , blockedSchedulesReported: reviewCorrections.blockedSchedulesReported, privacyOrganizationsWhenScoped: reviewCorrections.privacyOrganizationsWhenScoped , organizationBypassesBlocked: organizationBoundary.bypassAttemptsBlocked, growthTrialDays: organizationBoundary.trialDays , scanDeadLetterRecovered: scanRecovery.recoveredToClean , onboardingRowsLeaked: twoOrgOnboarding.rowsLeakedToPriorOrganization , diagnosticDeadLetters: runtimeDiagnostics.deadLetterScans, diagnosticBlocked: runtimeDiagnostics.blockedSchedules };
}

try {
  const result = {
    authority: await validateAuthority(),
    foundation: await validateFoundation(),
    portfolio: await validatePortfolio(),
    documents: await validateDocuments(),
    imports: await validateImports(),
    leasing: await validateLeasing(),
    finance: await validateRecurringCharges(),
  };
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(
    JSON.stringify({
      message: error instanceof Error ? error.message : String(error),
      code: error?.code,
      detail: error?.detail,
      where: error?.where,
      position: error?.position,
      internalQuery: error?.internalQuery,
      routine: error?.routine,
      stack: error instanceof Error ? error.stack : undefined,
    }),
  );
  process.exitCode = 1;
}
