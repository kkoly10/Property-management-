import { z } from "zod";

const count = z.number().int().nonnegative();
export const readinessSchema = z.object({
  organizationId: z.uuid(),
  organizationStatus: z.enum(["trial", "active", "suspended", "closing", "closed"]),
  checkedAt: z.iso.datetime({ offset: true }),
  counts: z.object({
    occupiedTenancies: count, scheduledTenancies: count, pendingAgreements: count, pendingDocumentSignatures: count,
    residentLedgerPositions: count, openCharges: count, pendingPayments: count, unreconciledProviderPayments: count, pendingRefunds: count,
    openDisputes: count, pendingSettlements: count, reconciliationExceptions: count, unresolvedDepositTenancies: count,
    openWorkOrders: count, pendingOwnerApprovals: count, ownerLedgerPositions: count,
    openPrivacyRequests: count, privacyCasesWithHolds: count,
    // Historical saved review receipts and an older release during rollout lack these measurements.
    scheduledRenewals: count.optional(),
    unappliedResidentPayments: count.optional(), openVendorPayables: count.optional(),
    openMaintenanceRequests: count.optional(), unfinishedImportJobs: count.optional(), publishedListings: count.optional(),
    openInspectionAppointments: count.optional(),
    openRentalInquiries: count.optional(), openRentalTours: count.optional(), openRentalApplications: count.optional(),
    queuedOrClaimedNotifications: count.optional(), notificationsRequiringReview: count.optional(),
    queuedOrClaimedScans: count.optional(), scansRequiringReview: count.optional(), providerEventsRequiringReview: count.optional(),
    queuedOrClaimedRentalEvidenceScans: count.optional(), rentalEvidenceScansRequiringReview: count.optional(),
  }),
});

export type ClosureCounts = z.infer<typeof readinessSchema>["counts"];
