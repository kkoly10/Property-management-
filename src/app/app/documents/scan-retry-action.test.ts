import { beforeEach, expect, it, vi } from "vitest";
import { retryDocumentScanAction } from "./scan-retry-action";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), context: vi.fn(), createClient: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));

const organizationId = "e2000000-0000-4000-8000-000000000021";
const jobId = "e2000000-0000-4000-8000-000000000022";
const documentVersionId = "e2000000-0000-4000-8000-000000000023";
const otherVersionId = "e2000000-0000-4000-8000-000000000024";
const operationId = "e2000000-0000-4000-8000-000000000025";
const correlationId = "e2000000-0000-4000-8000-000000000026";
const reason = "The scanner connection recovered.";
const request = { organizationId, jobId, documentVersionId, operationId, reason };
const receipt = { documentScanJobId: jobId, documentVersionId, correlationId, status: "queued", uploadStatus: "quarantined" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId } });
  mocks.createClient.mockResolvedValue({ rpc: mocks.rpc });
  mocks.rpc.mockResolvedValue({ data: receipt, error: null });
});

it("uses the authenticated client, current workspace and existing audited retry with exact input", async () => {
  await expect(retryDocumentScanAction({ ...request, reason: ` ${reason} ` })).resolves.toEqual({ status: "queued" });
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("retry_exact_operator_document_scan", {
    p_organization_id: organizationId, p_document_version_id: documentVersionId, p_document_scan_job_id: jobId, p_reason: reason, p_idempotency_key: operationId,
  });
});

it("stops a workspace switch or invalid request before calling the command", async () => {
  mocks.context.mockResolvedValueOnce({ state: "active", active: { organizationId: otherVersionId } });
  await expect(retryDocumentScanAction(request)).resolves.toMatchObject({ status: "error", message: expect.stringMatching(/original workspace/) });
  await expect(retryDocumentScanAction({ ...request, reason: "short" })).resolves.toMatchObject({ status: "error" });
  expect(mocks.createClient).not.toHaveBeenCalled();
});

it("preserves authority and hides raw errors", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "DOCUMENT_SCOPE_DENIED", details: "private control" } });
  await expect(retryDocumentScanAction(request)).resolves.toEqual({
    status: "error", message: "You no longer have permission to retry this document scan.",
  });
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "DOCUMENT_SCAN_RETRY_TARGET_UNAVAILABLE" } });
  await expect(retryDocumentScanAction(request)).resolves.toMatchObject({
    status: "error", message: expect.stringMatching(/version’s retry is unavailable/),
  });
});

it.each([
  { ...receipt, documentVersionId: otherVersionId },
  { ...receipt, documentScanJobId: otherVersionId },
  { ...receipt, uploadStatus: "clean" },
  null,
])("does not confirm an invalid or mismatched receipt", async (badReceipt) => {
  mocks.rpc.mockResolvedValueOnce({ data: badReceipt, error: null });
  await expect(retryDocumentScanAction(request)).resolves.toMatchObject({ status: "unconfirmed" });
});

it("keeps the same requested operation eligible after transport or context lookup failure", async () => {
  mocks.context.mockResolvedValueOnce({ state: "error" });
  await expect(retryDocumentScanAction(request)).resolves.toMatchObject({ status: "unconfirmed" });
  expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.rpc.mockRejectedValueOnce(new Error("Synthetic interrupted response"));
  await expect(retryDocumentScanAction(request)).resolves.toMatchObject({ status: "unconfirmed" });
  await expect(retryDocumentScanAction(request)).resolves.toEqual({ status: "queued" });
  expect(mocks.rpc.mock.calls[0]).toEqual(mocks.rpc.mock.calls[1]);
});
