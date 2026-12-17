import { beforeEach, expect, it, vi } from "vitest";
import { createClient } from "@/lib/supabase/server";
import { readinessSchema } from "@/lib/validation/workspace-closure-readiness";
import { getWorkspaceArchiveReviewHistory, getWorkspaceArchiveReviewReadiness, readWorkspaceArchiveReview, recordWorkspaceArchiveReview } from "./workspace-archive-review";

const bindings = vi.hoisted(() => ({ context: vi.fn(), getUser: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: bindings.context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: bindings.getUser }, rpc: bindings.rpc }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const otherWorkspace = "10000000-0000-4000-8000-000000000002";
const caseId = "10000000-0000-4000-8000-000000000003";
const generationAuditId = "10000000-0000-4000-8000-000000000004";
const exportId = "10000000-0000-4000-8000-000000000005";
const operationId = "10000000-0000-4000-8000-000000000006";
const reviewId = "10000000-0000-4000-8000-000000000007";
const manifestSha256 = "a".repeat(64);
const context = { caseId, caseVersion: 2, intakeVersion: 1 };
const date = "2026-12-04T07:00:00.000Z";
const receipt = { ...context, reviewId, generationAuditId, exportId, manifestSha256, recordedAt: date };
const candidate = { generationAuditId, exportId, recordCount: 7, originalCount: 1, originalsRequested: true, generatedAt: date };

function form() {
  const value = new FormData();
  for (const [key, field] of Object.entries({ organizationId, ...context, generationAuditId,
    manifestSha256: manifestSha256.toUpperCase(), operationId, confirmed: "on" })) value.set(key, String(field));
  return value;
}

beforeEach(() => {
  vi.resetAllMocks();
  bindings.context.mockResolvedValue({ state: "active", active: { organizationId, roleCode: "org_owner" } });
  bindings.getUser.mockResolvedValue({ data: { user: { id: "owner" } }, error: null });
});

it("tolerates a missing schema during rollout and verifies workspace metadata before displaying archives", async () => {
  const supabase = await createClient();
  bindings.rpc.mockResolvedValueOnce({ error: { code: "PGRST202" } });
  expect(await readWorkspaceArchiveReview(supabase, organizationId)).toBeUndefined();
  const projection = { organizationId, context, candidates: [candidate], reviews: [receipt] };
  bindings.rpc.mockResolvedValueOnce({ data: { ...projection, organizationId: otherWorkspace }, error: null });
  expect(await readWorkspaceArchiveReview(supabase, organizationId)).toBeUndefined();
  bindings.rpc.mockResolvedValueOnce({ data: { ...projection, candidates: [{ ...candidate, storagePath: "omit raw object" }] } });
  expect(await readWorkspaceArchiveReview(supabase, organizationId)).toEqual(projection);
});

it("returns only the requested archive after confirming the same pause and workspace", async () => {
  const supabase = await createClient();
  const recent = { ...candidate, exportId: otherWorkspace, generationAuditId: reviewId };
  const overview = { organizationId, context, candidates: [recent], reviews: [] };
  bindings.rpc.mockResolvedValueOnce({ data: overview, error: null })
    .mockResolvedValueOnce({ data: { organizationId, context, candidate: { ...candidate, manifestSha256, storagePath: "hidden" } }, error: null });
  expect(await readWorkspaceArchiveReview(supabase, organizationId, exportId)).toEqual({ ...overview, lookup: "found", candidates: [candidate] });
  expect(bindings.rpc).toHaveBeenNthCalledWith(2, "get_workspace_archive_review_candidate", {
    p_organization_id: organizationId, p_export_id: exportId,
  });
});

it("does not query an invalid filename or fill its selector with recent archives", async () => {
  const supabase = await createClient();
  const overview = { organizationId, context, candidates: [candidate], reviews: [] };
  bindings.rpc.mockResolvedValue({ data: overview, error: null });
  expect(await readWorkspaceArchiveReview(supabase, organizationId, null)).toEqual({ ...overview, lookup: "invalid", candidates: [] });
  expect(bindings.rpc).toHaveBeenCalledExactlyOnceWith("get_workspace_archive_review", { p_organization_id: organizationId });
});

it.each([
  [{ organizationId, context, candidate: null }, null, "not_found"],
  [{ organizationId, context: { ...context, intakeVersion: 3 }, candidate }, null, "not_found"],
  [{ organizationId, context, candidate: { ...candidate, exportId: otherWorkspace } }, null, "not_found"],
  [{ organizationId: otherWorkspace, context, candidate }, null, "unavailable"],
  [null, { code: "PGRST202" }, "unavailable"],
] as const)("does not fall back when an exact lookup is unsuccessful ($2)", async (data, error, lookup) => {
  const supabase = await createClient();
  const overview = { organizationId, context, candidates: [candidate], reviews: [receipt] };
  bindings.rpc.mockResolvedValueOnce({ data: overview, error: null }).mockResolvedValueOnce({ data, error });
  expect(await readWorkspaceArchiveReview(supabase, organizationId, exportId)).toEqual({ ...overview, lookup, candidates: [] });
});

it("checks confirmation, exact selected workspace, role, checksum and receipt context", async () => {
  const unconfirmed = form();
  unconfirmed.delete("confirmed");
  expect(await recordWorkspaceArchiveReview(unconfirmed)).toBe("invalid");
  const changed = form();
  changed.set("organizationId", otherWorkspace);
  expect(await recordWorkspaceArchiveReview(changed)).toBe("changed");
  bindings.context.mockResolvedValueOnce({ state: "active", active: { organizationId, roleCode: "property_manager" } });
  expect(await recordWorkspaceArchiveReview(form())).toBe("forbidden");
  expect(bindings.rpc).not.toHaveBeenCalled();

  bindings.rpc.mockResolvedValueOnce({ error: { message: "WORKSPACE_ARCHIVE_CHECKSUM_MISMATCH" } });
  expect(await recordWorkspaceArchiveReview(form())).toBe("checksum");
  expect(bindings.rpc).toHaveBeenCalledWith("record_workspace_archive_review", {
    p_organization_id: organizationId, p_case_id: caseId, p_case_version: 2, p_intake_version: 1,
    p_generation_audit_id: generationAuditId, p_manifest_sha256: manifestSha256, p_operation_id: operationId, p_confirmed: true,
  });
  bindings.rpc.mockResolvedValueOnce({ data: { ...receipt, intakeVersion: 3 }, error: null });
  expect(await recordWorkspaceArchiveReview(form())).toBe("unavailable");
  bindings.rpc.mockResolvedValueOnce({ data: receipt, error: null });
  expect(await recordWorkspaceArchiveReview(form())).toBe("saved");
});

it("uses the identical scoped command when an unavailable response is retried", async () => {
  bindings.rpc.mockRejectedValueOnce(new Error("RPC response unavailable"))
    .mockResolvedValueOnce({ data: receipt, error: null });
  await expect(recordWorkspaceArchiveReview(form())).resolves.toBe("unavailable");
  await expect(recordWorkspaceArchiveReview(form())).resolves.toBe("saved");
  expect(bindings.rpc).toHaveBeenCalledTimes(2);
  expect(bindings.rpc.mock.calls[1]).toEqual(bindings.rpc.mock.calls[0]);
});

it("rejects a malformed cursor through the same scoped RPC before requesting any rows", async () => {
  bindings.rpc.mockResolvedValueOnce({ error: { code: "22023", message: "INVALID_ARCHIVE_REVIEW_HISTORY_PAGE" } });
  await expect(getWorkspaceArchiveReviewHistory(null, true)).resolves.toEqual({ mode: "cursor_unavailable" });
  expect(bindings.rpc).toHaveBeenCalledExactlyOnceWith("get_workspace_archive_review_history", {
    p_organization_id: organizationId, p_before_review_id: null, p_limit: 0,
  });
});

it.each([
  { message: "MFA_REQUIRED", mode: "mfa" },
  { message: "ORGANIZATION_SCOPE_DENIED", mode: "forbidden" },
  { message: "WORKSPACE_OWNER_REQUIRED", mode: "forbidden" },
])("preserves the database $message denial for a malformed cursor", async ({ message, mode }) => {
  bindings.rpc.mockResolvedValueOnce({ error: { code: "42501", message } });
  await expect(getWorkspaceArchiveReviewHistory(null, true)).resolves.toEqual({ mode });
});

it("keeps administrator access aggregate-only on a malformed history link", async () => {
  bindings.context.mockResolvedValueOnce({ state: "active", active: { organizationId, roleCode: "org_admin" } });
  await expect(getWorkspaceArchiveReviewHistory(null, true)).resolves.toEqual({ mode: "forbidden" });
  expect(bindings.rpc).not.toHaveBeenCalled();
});

it("discards any unexpected successful payload for a malformed history link", async () => {
  bindings.rpc.mockResolvedValueOnce({ data: { organizationId, context: null, items: [receipt], nextId: null } });
  await expect(getWorkspaceArchiveReviewHistory(null, true)).resolves.toEqual({ mode: "unavailable" });
});

const archivedReadiness = {
  ...context, organizationId, reviewId, exportId, manifestSha256,
  readiness: {
    organizationId, checkedAt: date, organizationStatus: "trial",
    counts: Object.fromEntries(readinessSchema.shape.counts.keyof().options.map((key) => [key, key === "openCharges" ? 4 : 0])),
  },
};

it("returns only the exact saved archive readiness and keeps the observed count", async () => {
  bindings.rpc.mockResolvedValueOnce({ data: archivedReadiness, error: null });
  expect(await getWorkspaceArchiveReviewReadiness(reviewId)).toMatchObject({ mode: "ready", ...archivedReadiness });
  expect(bindings.rpc).toHaveBeenCalledExactlyOnceWith("get_workspace_archive_review_readiness", {
    p_organization_id: organizationId, p_review_id: reviewId,
  });
});

it.each([
  { data: null, error: null, expected: "missing" },
  { data: undefined, error: { code: "42501", message: "MFA_REQUIRED" }, expected: "mfa" },
  { data: undefined, error: { code: "42501", message: "ORGANIZATION_SCOPE_DENIED" }, expected: "forbidden" },
  { data: undefined, error: { code: "PGRST202" }, expected: "unavailable" },
  { data: { ...archivedReadiness, reviewId: otherWorkspace }, error: null, expected: "unavailable" },
  { data: { ...archivedReadiness, readiness: { ...archivedReadiness.readiness, organizationId: otherWorkspace } }, error: null, expected: "unavailable" },
])("never substitutes a live or different archive-readiness record ($expected)", async ({ data, error, expected }) => {
  bindings.rpc.mockResolvedValueOnce({ data, error });
  expect(await getWorkspaceArchiveReviewReadiness(reviewId)).toEqual({ mode: expected });
  expect(bindings.rpc).toHaveBeenCalledOnce();
});

it("keeps nonowners from issuing the saved-readiness read", async () => {
  bindings.context.mockResolvedValueOnce({ state: "active", active: { organizationId, roleCode: "org_admin" } });
  expect(await getWorkspaceArchiveReviewReadiness(reviewId)).toEqual({ mode: "forbidden" });
  expect(bindings.rpc).not.toHaveBeenCalled();
});
