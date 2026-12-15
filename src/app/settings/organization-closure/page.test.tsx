import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ClosureCounts } from "@/lib/data/organization-closure";
import OrganizationClosurePage from "./page";

const { readReadiness } = vi.hoisted(() => ({ readReadiness: vi.fn() }));
vi.mock("@/lib/data/organization-closure", () => ({ getOrganizationClosureReadiness: readReadiness }));
vi.mock("./actions", () => ({ saveWorkspaceClosureAction: vi.fn(), saveWorkspaceIntakeAction: vi.fn() }));
afterEach(cleanup);

const organizationId = "10000000-0000-4000-8000-000000000001";
const readiness = {
  organizationId,
  organizationStatus: "closing",
  checkedAt: "2026-12-04T07:00:00.000Z",
  counts: {
    occupiedTenancies: 2,
    scheduledTenancies: 1,
    scheduledRenewals: 3,
    pendingAgreements: 1,
    pendingDocumentSignatures: 1,
    pendingOwnerApprovals: 105,
    unappliedResidentPayments: 2,
    openVendorPayables: 1,
    pendingPayments: 1,
    pendingSettlements: 1,
    reconciliationExceptions: 1,
    pendingRefunds: 1,
    openDisputes: 2,
    unresolvedDepositTenancies: 2,
    openPrivacyRequests: 3,
    privacyCasesWithHolds: 0,
  },
};
const archiveContext = { caseId: "10000000-0000-4000-8000-000000000002", caseVersion: 3, intakeVersion: 1 };
const exportId = "a0000000-0000-4000-8000-000000000003";
const candidate = { exportId, generationAuditId: "10000000-0000-4000-8000-000000000004", recordCount: 8,
  originalCount: 1, originalsRequested: true, generatedAt: "2026-12-04T07:00:00.000Z" };
const archiveFilename = `crecy-portfolio-${exportId}.zip`;

it("finds an exact archive by its original filename and preselects its generation", async () => {
  readReadiness.mockResolvedValueOnce({ state: "ready", workspaceName: "Selected workspace", readiness,
    archiveReview: { organizationId, context: archiveContext, lookup: "found", candidates: [candidate], reviews: [] } });
  render(await OrganizationClosurePage({ searchParams: Promise.resolve({ archiveFilename: archiveFilename.toUpperCase() }) }));
  expect(readReadiness).toHaveBeenLastCalledWith(exportId);
  expect(screen.getByLabelText("Archive filename")).toHaveValue(archiveFilename);
  expect(screen.getByRole("button", { name: "Find archive" })).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Archive" })).toHaveValue(candidate.generationAuditId);
  expect(screen.getByLabelText("Manifest SHA-256")).toHaveValue("");
  expect(screen.getByRole("link", { name: "Return to recent archives" }))
    .toHaveAttribute("href", "/settings/organization-closure#archive-review");
});

it("makes malformed archive filenames recoverable without a selectable fallback", async () => {
  readReadiness.mockResolvedValueOnce({ state: "ready", workspaceName: "Selected workspace", readiness,
    archiveReview: { organizationId, context: archiveContext, lookup: "invalid", candidates: [], reviews: [] } });
  render(await OrganizationClosurePage({ searchParams: Promise.resolve({ archiveFilename: [archiveFilename, "invalid"] }) }));
  expect(readReadiness).toHaveBeenLastCalledWith(null);
  expect(screen.getByLabelText("Archive filename")).toHaveValue("");
  expect(screen.getByText("Enter the full filename of your portfolio archive ZIP.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Record archive review" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Return to recent archives" })).toBeVisible();
});

function expectExactArchiveRetry() {
  const form = screen.getByRole("button", { name: "Try archive review again" }).closest("form");
  if (!form) throw new Error("The archive retry has no form.");
  expect(form).toHaveAttribute("method", "get");
  expect(form).toHaveAttribute("action", "/settings/organization-closure");
  expect(new FormData(form).get("archiveFilename")).toBe(archiveFilename);
  expect(screen.queryByRole("combobox", { name: "Archive" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Record archive review" })).not.toBeInTheDocument();
}

it("keeps live readiness available and retries the same filename after the archive overview fails", async () => {
  readReadiness.mockResolvedValueOnce({ state: "ready", workspaceName: "Selected workspace", readiness, archiveReviewUnavailable: true });
  render(await OrganizationClosurePage({ searchParams: Promise.resolve({ archiveFilename: archiveFilename.toUpperCase() }) }));
  expect(screen.getByText("Archive review is temporarily unavailable")).toBeVisible();
  expect(screen.getByText("Pending owner approvals")).toBeVisible();
  expectExactArchiveRetry();
});

it("retains the exact filename and saved reviews when only the archive lookup fails", async () => {
  readReadiness.mockResolvedValueOnce({ state: "ready", workspaceName: "Selected workspace", readiness,
    archiveReview: { organizationId, context: archiveContext, lookup: "unavailable", candidates: [], reviews: [{
      ...archiveContext, exportId: "10000000-0000-4000-8000-000000000006", generationAuditId: candidate.generationAuditId,
      reviewId: "10000000-0000-4000-8000-000000000005", manifestSha256: "a".repeat(64), recordedAt: readiness.checkedAt,
    }] } });
  render(await OrganizationClosurePage({ searchParams: Promise.resolve({ archiveFilename }) }));
  expect(screen.getByText("Archive lookup unavailable")).toBeVisible();
  expect(screen.getByLabelText("Archive filename")).toHaveValue(archiveFilename);
  expect(screen.getByRole("link", { name: "View archive review history" })).toBeVisible();
  expectExactArchiveRetry();
});

it("carries the exact lookup through MFA without displaying archive candidates", async () => {
  readReadiness.mockResolvedValueOnce({ state: "mfa_required", workspaceName: "Selected workspace" });
  render(await OrganizationClosurePage({ searchParams: Promise.resolve({ archiveFilename }) }));
  expect(screen.getByRole("link", { name: "Continue to security check" })).toHaveAttribute("href", `/settings/security/mfa?returnTo=${encodeURIComponent(
    `/settings/organization-closure?archiveFilename=${archiveFilename}#archive-review`,
  )}`);
  expect(screen.queryByRole("button", { name: "Record archive review" })).not.toBeInTheDocument();
});

it("takes the owner from live blockers to the existing scoped review surfaces", async () => {
  readReadiness.mockResolvedValueOnce({
    state: "ready", workspaceName: "Selected workspace", readiness, review: { organizationId, case: null },
  });
  render(await OrganizationClosurePage({ searchParams: Promise.resolve({}) }));

  expect(screen.getByRole("link", { name: "Active or ending tenancies" })).toHaveAttribute("href", "/app/residents?view=current");
  expect(screen.getByRole("link", { name: "Scheduled tenancies" })).toHaveAttribute("href", "/app/residents?view=scheduled");
  expect(screen.getByRole("link", { name: "Signed renewals awaiting application" })).toHaveAttribute("href", "/settings/organization-closure/renewals");
  expect(screen.getByRole("link", { name: "Open rental agreements" })).toHaveAttribute("href", "/app/agreements?view=open");
  expect(screen.getByRole("link", { name: "Pending document signatures" })).toHaveAttribute("href", "/settings/organization-closure/signatures");
  expect(screen.getByRole("link", { name: "Pending owner approvals" })).toHaveAttribute("href", "/app/owner-approvals?view=open");
  expect(screen.getByRole("link", { name: "Resident payments awaiting allocation" }))
    .toHaveAttribute("href", "/app/payments#allocation-review");
  expect(screen.getByRole("link", { name: "Vendor costs awaiting settlement" })).toHaveAttribute("href", "/settings/organization-closure/vendor-payables");
  expect(screen.getByRole("link", { name: "Pending payments" })).toHaveAttribute("href", "/settings/organization-closure/payments");
  expect(screen.getByRole("link", { name: "Pending refunds" })).toHaveAttribute("href", "/settings/organization-closure/refunds");
  expect(screen.getByRole("link", { name: "Open disputes" })).toHaveAttribute("href", "/settings/organization-closure/disputes");
  for (const name of ["Pending or unreconciled settlements", "Open reconciliation exceptions"]) {
    expect(screen.getByRole("link", { name })).toHaveAttribute("href", "/app/payments#settlement-reconciliation");
  }
  expect(screen.getByRole("link", { name: "Tenancies with unresolved recorded deposits" }))
    .toHaveAttribute("href", "/settings/organization-closure/deposits");
  expect(screen.getByRole("link", { name: "Active privacy requests" }))
    .toHaveAttribute("href", "/settings/privacy?view=workspace&returnTo=%2Fsettings%2Forganization-closure&queue=open");
  expect(screen.queryByRole("link", { name: "Privacy cases with a recorded hold" })).not.toBeInTheDocument();
});

it("keeps the same live counts visible when the review action is unavailable", async () => {
  readReadiness.mockResolvedValueOnce({ state: "ready", workspaceName: "Selected workspace", readiness });
  render(await OrganizationClosurePage({ searchParams: Promise.resolve({}) }));

  expect(screen.getByText("Signed renewals awaiting application")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Signed renewals awaiting application" })).not.toBeInTheDocument();
  expect(screen.getByText("Pending document signatures")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Pending document signatures" })).not.toBeInTheDocument();
  expect(screen.getByText("Resident payments awaiting allocation")).toBeVisible();
  expect(screen.getByText("Active privacy requests")).toBeVisible();
  expect(screen.getByText("Tenancies with unresolved recorded deposits")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Resident payments awaiting allocation" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Active privacy requests" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Tenancies with unresolved recorded deposits" })).not.toBeInTheDocument();
});

it("shows unavailable live checks separately from completed checks returning zero", async () => {
  const zeroCounts: Required<ClosureCounts> = {
    occupiedTenancies: 0, scheduledTenancies: 0, scheduledRenewals: 0,
    pendingAgreements: 0, pendingDocumentSignatures: 0,
    residentLedgerPositions: 0, unappliedResidentPayments: 0, openVendorPayables: 0,
    openCharges: 0, pendingPayments: 0, unreconciledProviderPayments: 0, pendingRefunds: 0,
    openDisputes: 0, pendingSettlements: 0, reconciliationExceptions: 0,
    unresolvedDepositTenancies: 0, ownerLedgerPositions: 0,
    openMaintenanceRequests: 0, openInspectionAppointments: 0, openWorkOrders: 0,
    pendingOwnerApprovals: 0, unfinishedImportJobs: 0, publishedListings: 0,
    openRentalInquiries: 0, openRentalTours: 0, openRentalApplications: 0,
    queuedOrClaimedNotifications: 0, notificationsRequiringReview: 0,
    queuedOrClaimedScans: 0, scansRequiringReview: 0, queuedOrClaimedRentalEvidenceScans: 0,
    rentalEvidenceScansRequiringReview: 0, providerEventsRequiringReview: 0,
    openPrivacyRequests: 0, privacyCasesWithHolds: 0,
  };
  const partialCounts = { ...zeroCounts, queuedOrClaimedRentalEvidenceScans: undefined };
  readReadiness.mockResolvedValueOnce({
    state: "ready", workspaceName: "Selected workspace", readiness: { ...readiness, counts: partialCounts },
  });
  const page = render(await OrganizationClosurePage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByText("Some readiness checks are unavailable")).toBeVisible();
  expect(screen.getByText("Awaiting current check")).toBeVisible();
  expect(screen.queryByText("No blockers found in tracked records")).not.toBeInTheDocument();

  readReadiness.mockResolvedValueOnce({
    state: "ready", workspaceName: "Selected workspace", readiness: { ...readiness, counts: zeroCounts },
  });
  page.rerender(await OrganizationClosurePage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByText("No blockers found in tracked records")).toBeVisible();
  expect(screen.queryByText("Awaiting current check")).not.toBeInTheDocument();
});
