import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { DocumentCenterItem, DocumentCenterState } from "@/lib/data/documents";
import DocumentsPage from "./page";

const mocks = vi.hoisted(() => ({ readCenter: vi.fn(), activeOrganization: vi.fn(), retryScan: vi.fn(), refresh: vi.fn() }));
vi.mock("@/lib/data/documents", () => ({
  documentRegisterViews: ["all", "clean", "pending", "rejected"], getDocumentCenterState: mocks.readCenter,
}));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: mocks.activeOrganization }));
vi.mock("./document-upload-form", () => ({ DocumentUploadForm: () => null }));
vi.mock("./document-deliver-form", () => ({ DocumentDeliverForm: () => <button>Deliver document</button> }));
vi.mock("./scan-retry-action", () => ({ retryDocumentScanAction: mocks.retryScan }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const organizationId = "e2000000-0000-4000-8000-000000000021";
const documentId = "e2000000-0000-4000-8000-000000000022";
const versionId = "e2000000-0000-4000-8000-000000000023";
const nextId = "e2000000-0000-4000-8000-000000000024";
const record: DocumentCenterItem = {
  id: documentId, versionId, title: "Original property record", documentType: "property_record", propertyId: null,
  propertyName: null, source: "operator_supplied", status: "active", createdAt: "2026-11-01T00:00:00Z",
  versionNumber: 3, originalFilename: "current-file.pdf", mimeType: "application/pdf", sizeBytes: 4096,
  uploadStatus: "clean", canManage: true,
};
const center: DocumentCenterState = {
  mode: "ready", organizationId, properties: [], documents: [record], recipients: [],
  summary: { stored: 1202, clean: 302, pending: 600, rejected: 300 }, nextId, invalidCursor: false,
};

it("shows the full scope totals, a bound cursor and exact document destinations", async () => {
  mocks.activeOrganization.mockResolvedValue(organizationId);
  mocks.readCenter.mockResolvedValueOnce(center);
  render(await DocumentsPage({ searchParams: Promise.resolve({ view: "clean" }) }));

  expect(mocks.readCenter).toHaveBeenLastCalledWith(organizationId, "clean", null, null);
  expect(within(screen.getByText("Stored records").parentElement!).getByText("1202")).toBeVisible();
  expect(screen.getByRole("link", { name: "Clean (302)" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `/app/documents?view=clean&after=clean.${nextId}`);
  expect(screen.getByRole("link", { name: record.title })).toHaveAttribute("href", `/app/documents?view=clean&documentId=${documentId}`);
  expect(screen.getByRole("link", { name: "Download" })).toHaveAttribute("href", `/api/v1/documents/${documentId}/download?versionId=${versionId}`);
  expect(screen.getByRole("link", { name: `Delivery history for ${record.title}` })).toHaveAttribute("href", `/app/documents/${documentId}/deliveries`);
});

it("shows the clean sample without offering a download in the preview", async () => {
  const sample = { ...record, id: "preview-document-clean", versionId: "preview-version-clean", title: "Resident pet policy" };
  mocks.activeOrganization.mockResolvedValue(null);
  mocks.readCenter.mockResolvedValueOnce({ ...center, mode: "setup", documents: [sample], nextId: null });
  render(await DocumentsPage({ searchParams: Promise.resolve({}) }));

  expect(screen.getByText("Document center preview")).toBeVisible();
  const sampleRow = screen.getByRole("listitem");
  expect(within(sampleRow).getByText(sample.title)).toBeVisible();
  expect(within(sampleRow).getByText("Clean")).toBeVisible();
  expect(within(sampleRow).queryByRole("link", { name: "Download" })).not.toBeInTheDocument();
  expect(within(sampleRow).queryByRole("button", { name: "Download" })).not.toBeInTheDocument();
});

it("offers a restart for a stale cursor without treating the register as empty", async () => {
  mocks.activeOrganization.mockResolvedValue(organizationId);
  mocks.readCenter.mockResolvedValueOnce({ ...center, documents: [], nextId: null, invalidCursor: true });
  render(await DocumentsPage({ searchParams: Promise.resolve({ view: "pending", after: `pending.${documentId}` }) }));

  expect(mocks.readCenter).toHaveBeenLastCalledWith(organizationId, "pending", documentId, null);
  expect(screen.getByText("Document page unavailable")).toBeVisible();
  expect(screen.getByRole("link", { name: "Return to the first page" })).toHaveAttribute("href", "/app/documents?view=pending");
  expect(screen.queryByText("No documents yet")).not.toBeInTheDocument();
});

it("opens a read-only record independently of the filter and keeps quarantined actions gated", async () => {
  mocks.activeOrganization.mockResolvedValue(organizationId);
  mocks.readCenter.mockResolvedValueOnce({ ...center, documents: [{ ...record, uploadStatus: "quarantined", canManage: false }] });
  render(await DocumentsPage({ searchParams: Promise.resolve({ view: "clean", documentId }) }));

  expect(mocks.readCenter).toHaveBeenLastCalledWith(organizationId, "all", null, documentId);
  expect(screen.getByText(record.title)).toBeVisible();
  expect(screen.getByRole("link", { name: "Back to document register" })).toHaveAttribute("href", "/app/documents?view=clean");
  expect(screen.getByRole("button", { name: "Await scan" })).toBeDisabled();
  expect(screen.queryByRole("link", { name: "Download" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Deliver document" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /Delivery history/ })).not.toBeInTheDocument();
});

const retryJobId = "e2000000-0000-4000-8000-000000000025";
const scanFailed: DocumentCenterItem = {
  ...record, uploadStatus: "quarantined", scanFailure: { reasonCode: "SCANNER_TIMEOUT", retryJobId },
};

it("distinguishes a scan failure in the register and keeps the write on the exact record", async () => {
  mocks.activeOrganization.mockResolvedValue(organizationId);
  mocks.readCenter.mockResolvedValueOnce({ ...center, documents: [scanFailed] });
  render(await DocumentsPage({ searchParams: Promise.resolve({ view: "pending" }) }));

  expect(screen.getByText("Scan failed")).toBeVisible();
  expect(screen.getByRole("link", { name: record.title })).toHaveAttribute("href", `/app/documents?view=pending&documentId=${documentId}`);
  expect(screen.queryByRole("button", { name: "Retry scan" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Await scan" })).not.toBeInTheDocument();
});

it("keeps terminal diagnosis visible to a reader without allowing a retry or download", async () => {
  mocks.activeOrganization.mockResolvedValue(organizationId);
  mocks.readCenter.mockResolvedValueOnce({
    ...center, documents: [{ ...scanFailed, canManage: false, scanFailure: { reasonCode: "SCANNER_TIMEOUT", retryJobId: null } }],
  });
  render(await DocumentsPage({ searchParams: Promise.resolve({ documentId }) }));

  expect(screen.getByText("Scan failed")).toBeVisible();
  expect(screen.getByText("The scanner timed out. This file remains quarantined.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Retry scan" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Download" })).not.toBeInTheDocument();
});

it("reuses the exact version, job, reason and operation ID after a lost submission response", async () => {
  mocks.activeOrganization.mockResolvedValue(organizationId);
  mocks.readCenter.mockResolvedValueOnce({ ...center, documents: [scanFailed] });
  mocks.retryScan.mockRejectedValueOnce(new Error("Synthetic connection interrupted")).mockResolvedValueOnce({ status: "queued" });
  render(await DocumentsPage({ searchParams: Promise.resolve({ documentId }) }));

  const retry = screen.getByRole("button", { name: "Retry scan" });
  const reason = screen.getByRole("textbox", { name: "Reason for retry" });
  fireEvent.change(reason, { target: { value: "   Scanner service recovered   " } });
  fireEvent.click(retry);
  expect(await screen.findByRole("alert")).toHaveTextContent("Submit the same request again.");
  expect(reason).toHaveAttribute("readonly");
  expect(mocks.refresh).not.toHaveBeenCalled();
  expect(mocks.retryScan).toHaveBeenLastCalledWith({
    organizationId, jobId: retryJobId, documentVersionId: versionId,
    operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), reason: "Scanner service recovered",
  });

  fireEvent.click(screen.getByRole("button", { name: "Confirm retry" }));
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
  expect(mocks.retryScan).toHaveBeenCalledTimes(2);
  expect(mocks.retryScan.mock.calls[1]).toEqual(mocks.retryScan.mock.calls[0]);
  expect(screen.getByRole("status")).toHaveTextContent("The file stays quarantined until a scan passes.");
  expect(screen.queryByRole("link", { name: "Download" })).not.toBeInTheDocument();
});

it("rejects a too-short reason before submitting scan recovery", async () => {
  mocks.activeOrganization.mockResolvedValue(organizationId);
  mocks.readCenter.mockResolvedValueOnce({ ...center, documents: [scanFailed] });
  render(await DocumentsPage({ searchParams: Promise.resolve({ documentId }) }));

  fireEvent.change(screen.getByRole("textbox", { name: "Reason for retry" }), { target: { value: "      Short    " } });
  fireEvent.click(screen.getByRole("button", { name: "Retry scan" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Enter a reason between 8 and 500 characters.");
  expect(mocks.retryScan).not.toHaveBeenCalled();
});
