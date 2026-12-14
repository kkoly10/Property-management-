import { beforeEach, expect, it, vi } from "vitest";
import { getOrganizationClosureReadiness, recordWorkspaceClosureAction, recordWorkspaceIntakeAction } from "./organization-closure";
import { routeForHost } from "@/lib/runtime/host-routing";

const bindings = vi.hoisted(() => ({ context: vi.fn(), getUser: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: bindings.context }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: bindings.getUser }, rpc: bindings.rpc }),
}));

const organizationId = "10000000-0000-4000-8000-000000000001";
const otherOrganization = "10000000-0000-4000-8000-000000000002";
const caseId = "10000000-0000-4000-8000-000000000003";
const idempotencyKey = "10000000-0000-4000-8000-000000000004";
const actorId = "10000000-0000-4000-8000-000000000005";
const counts = {
  occupiedTenancies: 1, scheduledTenancies: 2, pendingAgreements: 0, pendingDocumentSignatures: 0,
  residentLedgerPositions: 2, openCharges: 1, pendingPayments: 1, unreconciledProviderPayments: 0,
  pendingRefunds: 0, openDisputes: 0, pendingSettlements: 0, reconciliationExceptions: 0, unresolvedDepositTenancies: 1,
  openWorkOrders: 0, pendingOwnerApprovals: 0, ownerLedgerPositions: 1, openPrivacyRequests: 1, privacyCasesWithHolds: 1,
};
const receipt = { organizationId, organizationStatus: "closing", checkedAt: "2026-11-22T15:14:12.184+00:00", counts };

beforeEach(() => {
  vi.resetAllMocks();
  bindings.context.mockResolvedValue({ state: "active", active: { organizationId, displayName: "Selected company" } });
  bindings.getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  bindings.rpc.mockResolvedValue({ data: receipt, error: null });
});

it("uses the selected workspace and returns the same sanitized counts in a closing workspace", async () => {
  bindings.rpc.mockResolvedValueOnce({
    data: { ...receipt, internalReference: "never rendered", counts: { ...counts, claimant: "never rendered" } },
    error: null,
  });
  expect(await getOrganizationClosureReadiness()).toEqual({ state: "ready", workspaceName: "Selected company", readiness: receipt });
  expect(bindings.rpc).toHaveBeenCalledWith("get_organization_closure_readiness", { p_organization_id: organizationId });
});

it("shows current operations counts while preserving an older immutable owner receipt", async () => {
  bindings.context.mockResolvedValue({
    state: "active", active: { organizationId, displayName: "Selected company", roleCode: "org_owner" },
  });
  const current = { ...receipt, counts: { ...counts,
    openMaintenanceRequests: 4, openInspectionAppointments: 2, unfinishedImportJobs: 2, publishedListings: 1,
    openRentalInquiries: 2, openRentalTours: 0, openRentalApplications: 1,
    scheduledRenewals: 1, queuedOrClaimedNotifications: 3, notificationsRequiringReview: 2,
    queuedOrClaimedScans: 1, scansRequiringReview: 0, providerEventsRequiringReview: 1,
    queuedOrClaimedRentalEvidenceScans: 2, rentalEvidenceScansRequiringReview: 1,
  } };
  const review = { organizationId, case: {
    caseId, caseVersion: 2, status: "reviewed", recordedAt: receipt.checkedAt,
    reviewedReadiness: { caseVersion: 2, readiness: receipt },
  } };
  bindings.rpc.mockResolvedValueOnce({ data: current, error: null }).mockResolvedValueOnce({ data: review, error: null });
  const read = await getOrganizationClosureReadiness();
  expect(read).toMatchObject({ state: "ready", readiness: current, review });
  if (read.state === "ready") {
    expect(read.review?.case?.reviewedReadiness?.readiness.counts).not.toHaveProperty("unfinishedImportJobs");
    expect(read.review?.case?.reviewedReadiness?.readiness.counts).not.toHaveProperty("openInspectionAppointments");
    expect(read.review?.case?.reviewedReadiness?.readiness.counts).not.toHaveProperty("queuedOrClaimedScans");
    expect(read.review?.case?.reviewedReadiness?.readiness.counts).not.toHaveProperty("queuedOrClaimedRentalEvidenceScans");
  }

  bindings.rpc.mockResolvedValueOnce({ data: { ...current, counts: { ...current.counts, unfinishedImportJobs: -1 } }, error: null });
  expect((await getOrganizationClosureReadiness()).state).toBe("unavailable");
});

it("does not request counts without a selected workspace or real session", async () => {
  bindings.context.mockResolvedValueOnce({ state: "revoked" });
  expect((await getOrganizationClosureReadiness()).state).toBe("workspace_required");
  bindings.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
  expect((await getOrganizationClosureReadiness()).state).toBe("sign_in_required");
  expect(bindings.rpc).not.toHaveBeenCalled();
});

it("shows MFA and scope errors as distinct states without counts", async () => {
  bindings.rpc.mockResolvedValueOnce({ error: { message: "MFA_REQUIRED" } });
  expect(await getOrganizationClosureReadiness()).toEqual({ state: "mfa_required", workspaceName: "Selected company" });
  bindings.rpc.mockResolvedValueOnce({ error: { message: "ORGANIZATION_SCOPE_DENIED" } });
  expect(await getOrganizationClosureReadiness()).toEqual({ state: "forbidden" });
});

it("fails closed for a mismatched workspace or missing count", async () => {
  bindings.rpc.mockResolvedValueOnce({ data: { ...receipt, organizationId: otherOrganization }, error: null });
  expect((await getOrganizationClosureReadiness()).state).toBe("unavailable");
  bindings.rpc.mockResolvedValueOnce({ data: { ...receipt, counts: {} }, error: null });
  expect((await getOrganizationClosureReadiness()).state).toBe("unavailable");
});

it("loads an owner review separately from general readiness and rejects mixed snapshot scope", async () => {
  bindings.context.mockResolvedValue({
    state: "active", active: { organizationId, displayName: "Selected company", roleCode: "org_owner" },
  });
  const review = { organizationId, case: {
    caseId, caseVersion: 2, status: "reviewed", recordedAt: receipt.checkedAt,
    reviewedReadiness: { caseVersion: 2, readiness: receipt },
  } };
  bindings.rpc.mockResolvedValueOnce({ data: receipt, error: null }).mockResolvedValueOnce({ data: review, error: null });
  expect(await getOrganizationClosureReadiness()).toMatchObject({ state: "ready", review });
  expect(bindings.rpc).toHaveBeenCalledWith("get_workspace_closure_review", { p_organization_id: organizationId });
  bindings.rpc.mockResolvedValueOnce({ data: receipt, error: null }).mockResolvedValueOnce({ data: {
    ...review, case: { ...review.case, reviewedReadiness: { caseVersion: 2, readiness: { ...receipt, organizationId: otherOrganization } } },
  }, error: null });
  expect(await getOrganizationClosureReadiness()).toMatchObject({ state: "ready", reviewUnavailable: true });
});

it.each([
  { data: null, error: { code: "PGRST202" } },
  { data: { organizationId, context: null, candidates: null, reviews: [] }, error: null },
  { data: { organizationId: otherOrganization, context: null, candidates: [], reviews: [] }, error: null },
])("keeps owner readiness available when the archive overview fails closed (%j)", async (archiveResult) => {
  bindings.context.mockResolvedValue({
    state: "active", active: { organizationId, displayName: "Selected company", roleCode: "org_owner" },
  });
  bindings.rpc.mockResolvedValueOnce({ data: receipt, error: null })
    .mockResolvedValueOnce({ data: { organizationId, case: null }, error: null })
    .mockResolvedValueOnce({ data: null, error: null })
    .mockResolvedValueOnce(archiveResult);

  expect(await getOrganizationClosureReadiness(caseId)).toMatchObject({
    state: "ready", readiness: receipt, review: { organizationId, case: null },
    archiveReview: undefined, archiveReviewUnavailable: true,
  });
  expect(bindings.rpc).toHaveBeenCalledWith("get_workspace_archive_review", { p_organization_id: organizationId });
  expect(bindings.rpc).not.toHaveBeenCalledWith("get_workspace_archive_review_candidate", expect.anything());
});

it("distinguishes an available empty owner archive view from an aggregate-only role", async () => {
  const active = { organizationId, displayName: "Selected company", roleCode: "org_owner" };
  const archiveReview = { organizationId, context: null, candidates: [], reviews: [] };
  bindings.context.mockResolvedValueOnce({ state: "active", active });
  bindings.rpc.mockResolvedValueOnce({ data: receipt, error: null })
    .mockResolvedValueOnce({ data: { organizationId, case: null }, error: null })
    .mockResolvedValueOnce({ data: null, error: null })
    .mockResolvedValueOnce({ data: archiveReview, error: null });
  const owner = await getOrganizationClosureReadiness();
  expect(owner).toMatchObject({ state: "ready", archiveReview });
  expect(owner).not.toHaveProperty("archiveReviewUnavailable");

  bindings.rpc.mockClear();
  bindings.context.mockResolvedValueOnce({ state: "active", active: { ...active, roleCode: "org_admin" } });
  const admin = await getOrganizationClosureReadiness(caseId);
  expect(admin).toMatchObject({ state: "ready", readiness: receipt });
  expect(admin).not.toHaveProperty("archiveReviewUnavailable");
  expect(bindings.rpc).toHaveBeenCalledExactlyOnceWith("get_organization_closure_readiness", { p_organization_id: organizationId });
});

it("rejects a stale workspace form without running a command", async () => {
  const form = new FormData();
  form.set("organizationId", otherOrganization);
  form.set("caseId", caseId);
  form.set("caseVersion", "1");
  form.set("closureAction", "review");
  form.set("idempotencyKey", idempotencyKey);
  expect(await recordWorkspaceClosureAction(form)).toBe("changed");
  expect(bindings.rpc).not.toHaveBeenCalled();

  form.set("organizationId", organizationId);
  bindings.rpc.mockResolvedValueOnce({ data: { caseId, caseVersion: 2, status: "reviewed" }, error: null });
  expect(await recordWorkspaceClosureAction(form)).toBe("saved");
  expect(bindings.rpc).toHaveBeenCalledWith("record_workspace_closure_action", {
    p_organization_id: organizationId, p_expected_case_id: caseId, p_expected_case_version: 1,
    p_action: "review", p_idempotency_key: idempotencyKey,
  });
});

it("serves closure readiness on the operator and development hosts", () => {
  expect(routeForHost("app.crecyos.com", "/settings/organization-closure").type).toBe("continue");
  expect(routeForHost("localhost:3000", "/settings/organization-closure").type).toBe("continue");
  expect(routeForHost("owner.crecyos.com", "/settings/organization-closure").type).toBe("reject");
});

function intakeForm(action: "pause" | "resume" = "pause") {
  const form = new FormData();
  for (const [field, value] of Object.entries({
    organizationId, expectedActorId: actorId, intakeVersion: "1", caseId: action === "pause" ? caseId : "",
    caseVersion: action === "pause" ? "2" : "", intakeAction: action, operationId: idempotencyKey, confirmed: "on",
  })) form.set(field, value);
  return form;
}

function prepareIntakeOwner() {
  bindings.context.mockResolvedValue({ state: "active", active: { organizationId, roleCode: "org_owner" } });
}

const intakeReceipt = { organizationId, action: "pause", version: 2,
  organizationStatus: "closing", recordedAt: "2026-12-11T08:00:00+00:00", replayed: true };

it("binds a confirmed intake pause to the selected workspace, actor, review and observed control version", async () => {
  prepareIntakeOwner();
  const form = intakeForm();
  form.delete("confirmed");
  expect(await recordWorkspaceIntakeAction(form)).toBe("invalid");

  form.set("confirmed", "on");
  form.set("organizationId", otherOrganization);
  expect(await recordWorkspaceIntakeAction(form)).toBe("changed");
  expect(bindings.rpc).not.toHaveBeenCalled();

  form.set("organizationId", organizationId);
  form.set("expectedActorId", otherOrganization);
  expect(await recordWorkspaceIntakeAction(form)).toBe("changed");
  expect(bindings.rpc).not.toHaveBeenCalled();

  form.set("expectedActorId", actorId);
  bindings.rpc.mockResolvedValueOnce({ error: { message: "WORKSPACE_INTAKE_OCCUPANCY_BLOCKED" } });
  expect(await recordWorkspaceIntakeAction(form)).toBe("blocked");
  expect(bindings.rpc).toHaveBeenCalledWith("record_workspace_intake_action", {
    p_organization_id: organizationId, p_expected_version: 1, p_review_case_id: caseId,
    p_review_case_version: 2, p_action: "pause", p_operation_id: idempotencyKey, p_confirmed: true,
  });
});

it.each([
  ["pause", "closing"], ["resume", "trial"], ["resume", "active"],
] as const)("confirms exact %s receipts for status %s", async (action, organizationStatus) => {
  prepareIntakeOwner();
  bindings.rpc.mockResolvedValueOnce({ data: { ...intakeReceipt, action, organizationStatus }, error: null });
  expect(await recordWorkspaceIntakeAction(intakeForm(action))).toEqual({ operationId: idempotencyKey });
  expect(bindings.rpc).toHaveBeenCalledExactlyOnceWith("record_workspace_intake_action", {
    p_organization_id: organizationId, p_expected_version: 1, p_review_case_id: action === "pause" ? caseId : null,
    p_review_case_version: action === "pause" ? 2 : null, p_action: action, p_operation_id: idempotencyKey, p_confirmed: true,
  });
});

it.each([
  { version: 1 }, { version: 3 }, { organizationStatus: "trial" }, { organizationId: otherOrganization },
  { action: "resume" }, { recordedAt: "invalid" }, { replayed: undefined },
])("treats an inexact pause receipt as unconfirmed (%j)", async (wrong) => {
  prepareIntakeOwner();
  bindings.rpc.mockResolvedValueOnce({ data: { ...intakeReceipt, ...wrong }, error: null });
  expect(await recordWorkspaceIntakeAction(intakeForm())).toBe("unconfirmed");
});

it.each([
  [{ code: "PGRST000", message: "Upstream unavailable" }, 503, "unconfirmed"],
  [{ code: "P0002", message: "Not found" }, 500, "unavailable"],
  [{ code: "42501", message: "MFA_REQUIRED" }, 403, "mfa"],
  [{ code: "40001", message: "WORKSPACE_INTAKE_VERSION_CONFLICT" }, 409, "changed"],
] as const)("distinguishes intake transport uncertainty from a database refusal (%j)", async (error, status, outcome) => {
  prepareIntakeOwner();
  bindings.rpc.mockResolvedValueOnce({ data: null, error, status });
  expect(await recordWorkspaceIntakeAction(intakeForm())).toBe(outcome);
});

it("keeps existing closure readiness available when the intake projection is unavailable or from a different workspace", async () => {
  bindings.context.mockResolvedValue({
    state: "active", active: { organizationId, displayName: "Selected company", roleCode: "org_owner" },
  });
  const review = { organizationId, case: null };
  bindings.rpc.mockResolvedValueOnce({ data: receipt, error: null })
    .mockResolvedValueOnce({ data: review, error: null })
    .mockResolvedValueOnce({ error: { code: "PGRST202" } });
  expect(await getOrganizationClosureReadiness()).toMatchObject({ state: "ready", review, intake: undefined });

  const intake = { organizationId, version: 1, action: "pause", recordedAt: receipt.checkedAt, activeRentSchedules: 0 };
  for (const result of [intake, { ...intake, organizationId: otherOrganization }]) {
    bindings.rpc.mockResolvedValueOnce({ data: receipt, error: null })
      .mockResolvedValueOnce({ data: review, error: null })
      .mockResolvedValueOnce({ data: result, error: null });
    expect(await getOrganizationClosureReadiness()).toMatchObject({
      state: "ready", review, intake: result.organizationId === organizationId ? intake : undefined,
    });
  }
});
