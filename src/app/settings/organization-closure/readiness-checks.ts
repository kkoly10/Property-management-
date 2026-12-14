import type { ClosureCounts } from "@/lib/validation/workspace-closure-readiness";

export const readinessSections: { title: string; items: [keyof ClosureCounts, string][] }[] = [
  { title: "Occupancy and signing", items: [
    ["occupiedTenancies", "Active or ending tenancies"],
    ["scheduledTenancies", "Scheduled tenancies"],
    ["scheduledRenewals", "Signed renewals awaiting application"],
    ["pendingAgreements", "Open rental agreements"],
    ["pendingDocumentSignatures", "Pending document signatures"],
  ] },
  { title: "Financial obligations", items: [
    ["residentLedgerPositions", "Nonzero resident ledger positions"],
    ["unappliedResidentPayments", "Resident payments awaiting allocation"],
    ["openVendorPayables", "Vendor costs awaiting settlement"],
    ["openCharges", "Open or partially paid charges"],
    ["pendingPayments", "Pending payments"],
    ["unreconciledProviderPayments", "Unreconciled provider payments"],
    ["pendingRefunds", "Pending refunds"],
    ["openDisputes", "Open disputes"],
    ["pendingSettlements", "Pending or unreconciled settlements"],
    ["reconciliationExceptions", "Open reconciliation exceptions"],
    ["unresolvedDepositTenancies", "Tenancies with unresolved recorded deposits"],
    ["ownerLedgerPositions", "Nonzero owner ledger positions"],
  ] },
  { title: "Open operations", items: [
    ["openMaintenanceRequests", "Maintenance requests awaiting closure"],
    ["openInspectionAppointments", "Inspection appointments awaiting disposition"],
    ["openWorkOrders", "Work orders awaiting closure"],
    ["pendingOwnerApprovals", "Pending owner approvals"],
    ["unfinishedImportJobs", "Unfinished import jobs"],
    ["publishedListings", "Listings marked published"],
    ["openRentalInquiries", "Open verified inquiries"],
    ["openRentalTours", "Requested tours and confirmed tours awaiting action"],
    ["openRentalApplications", "Open verified applications"],
  ] },
  { title: "Delivery and provider work", items: [
    ["queuedOrClaimedNotifications", "Notifications queued or claimed"],
    ["notificationsRequiringReview", "Failed notifications to review"],
    ["queuedOrClaimedScans", "Document scans queued or claimed"],
    ["scansRequiringReview", "Unresolved document scan failures"],
    ["queuedOrClaimedRentalEvidenceScans", "Restricted application evidence scans pending or claimed"],
    ["rentalEvidenceScansRequiringReview", "Restricted application evidence files awaiting replacement or removal"],
    ["providerEventsRequiringReview", "Unresolved payment-provider events"],
  ] },
  { title: "Privacy", items: [
    ["openPrivacyRequests", "Active privacy requests"],
    ["privacyCasesWithHolds", "Privacy cases with a recorded hold"],
  ] },
];


const readinessItems = readinessSections.flatMap(({ items }) => items);

export function readinessCoverage(counts: ClosureCounts) {
  return {
    missingChecks: readinessItems.some(([key]) => counts[key] === undefined),
    blockers: readinessItems.filter(([key]) => (counts[key] ?? 0) > 0),
  };
}
