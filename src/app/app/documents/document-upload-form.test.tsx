import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), refresh: vi.fn(), upload: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ storage: { from: () => ({ uploadToSignedUrl: mocks.upload }) } }) }));

import { DocumentUploadForm } from "./document-upload-form";

const organizationId = "ab000000-0000-4000-8000-000000000001";
const documentId = "ab000000-0000-4000-8000-000000000002";
const uploadPath = "organization/synthetic-upload";
const bytes = new Uint8Array([1, 2, 3]);

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", mocks.fetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function submitFile(name: string, mimeType: string, titleLabel: string, buttonLabel: string) {
  const file = new File([bytes], name, { type: mimeType });
  const formData = globalThis.FormData;
  // jsdom does not populate the native file input's submitted File from fireEvent.change.
  vi.stubGlobal("FormData", class extends formData {
    constructor(form?: HTMLFormElement) {
      super(form);
      this.set("file", file);
    }
  });
  fireEvent.change(screen.getByLabelText(titleLabel), { target: { value: "Synthetic source" } });
  fireEvent.submit(screen.getByRole<HTMLButtonElement>("button", { name: buttonLabel }).form!);
  return file;
}

function mockVerifiedUpload() {
  mockChecksum();
  mocks.fetch
    .mockResolvedValueOnce(new Response(JSON.stringify({ uploadUrl: "http://127.0.0.1/upload?token=synthetic", grantId: documentId, storagePath: uploadPath })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ documentId })));
  mocks.upload.mockResolvedValue({ error: null });
}

function mockChecksum() {
  vi.stubGlobal("crypto", { randomUUID: () => documentId, subtle: { digest: async () => new Uint8Array(32).fill(0x1a).buffer } });
}

it("uploads the Spanish spreadsheet at workspace scope and keeps its quarantine receipt on the same page", async () => {
  mockVerifiedUpload();
  render(<DocumentUploadForm organizationId={organizationId} properties={[]} spreadsheetLocale="es-MX" disabled={false} />);
  const file = submitFile("portfolio.csv", "text/csv", "Título de la hoja de cálculo", "Sube la hoja de cálculo de forma segura");
  await screen.findByText(/permanece en cuarentena/);
  expect(mocks.fetch.mock.calls.map(([path]) => path)).toEqual(["/api/v1/documents/upload-grants", "/api/v1/documents/finalize"]);
  expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toEqual({
    organizationId, parent: { type: "organization", id: organizationId }, documentType: "portfolio_import",
    title: "Synthetic source", originalFilename: "portfolio.csv", mimeType: "text/csv", sizeBytes: bytes.length,
  });
  expect(mocks.upload).toHaveBeenCalledExactlyOnceWith(uploadPath, "synthetic", file, { contentType: "text/csv", upsert: false });
  expect(JSON.parse(mocks.fetch.mock.calls[1][1].body)).toEqual({ grantId: documentId, sha256Hex: "1a".repeat(32) });
  expect(mocks.refresh).not.toHaveBeenCalled();
});

it("keeps a PDF out of the spreadsheet upload", async () => {
  render(<DocumentUploadForm organizationId={organizationId} properties={[]} spreadsheetLocale="es-MX" disabled={false} />);
  submitFile("lease.pdf", "application/pdf", "Título de la hoja de cálculo", "Sube la hoja de cálculo de forma segura");
  expect(await screen.findByRole("alert")).toHaveTextContent("Elige un archivo CSV o Excel.");
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.upload).not.toHaveBeenCalled();
});

it("shows localized upload denial from the existing grant without storing or finalizing the file", async () => {
  mockChecksum();
  mocks.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: "You do not have document access for that location." }), { status: 403 }));
  render(<DocumentUploadForm organizationId={organizationId} properties={[]} spreadsheetLocale="es-MX" disabled={false} />);
  submitFile("portfolio.csv", "text/csv", "Título de la hoja de cálculo", "Sube la hoja de cálculo de forma segura");
  expect(await screen.findByRole("alert")).toHaveTextContent("Pide a un administrador del espacio que suba el archivo.");
  expect(mocks.fetch.mock.calls.map(([path]) => path)).toEqual(["/api/v1/documents/upload-grants"]);
  expect(mocks.upload).not.toHaveBeenCalled();
});

it("still submits an ordinary signed lease PDF and shows its exact document link", async () => {
  mockVerifiedUpload();
  render(<DocumentUploadForm organizationId={organizationId} properties={[]} disabled={false} showRegisterLink />);
  expect(screen.getByLabelText("Document type")).toHaveValue("signed_lease");
  submitFile("lease.pdf", "application/pdf", "Title", "Upload securely");
  expect(await screen.findByRole("link", { name: "View document record" })).toHaveAttribute("href", `/app/documents?documentId=${documentId}`);
  expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toMatchObject({ documentType: "signed_lease", mimeType: "application/pdf" });
  expect(mocks.refresh).toHaveBeenCalledOnce();
});

function mockScanningUpload(...statuses: string[]) {
  mockChecksum();
  mocks.fetch
    .mockResolvedValueOnce(new Response(JSON.stringify({ uploadUrl: "http://127.0.0.1/upload?token=synthetic", grantId: documentId, storagePath: uploadPath })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ documentId, scanStatus: "pending" })));
  for (const uploadStatus of statuses) {
    mocks.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ versions: [{ documentId, filename: "lease.pdf", uploadStatus }] })));
  }
  mocks.upload.mockResolvedValue({ error: null });
}

it("checks the file right after upload and reports it ready once the scan clears it", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mockScanningUpload("quarantined", "clean");
    render(<DocumentUploadForm organizationId={organizationId} properties={[]} disabled={false} showRegisterLink />);
    submitFile("lease.pdf", "application/pdf", "Title", "Upload securely");
    expect(await screen.findByText("Checking file…")).toBeVisible();
    expect(screen.queryByText(/quarantined while malware scanning completes/)).toBeNull();
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await screen.findByText("File ready")).toBeVisible();
    expect(mocks.fetch.mock.calls.slice(2).map(([path]) => path)).toEqual([
      `/api/v1/documents/scan-status?ids=${documentId}`, `/api/v1/documents/scan-status?ids=${documentId}`,
    ]);
    expect(mocks.refresh).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("tells a Spanish operator when the scan rejects the spreadsheet", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mockScanningUpload("rejected");
    render(<DocumentUploadForm organizationId={organizationId} properties={[]} spreadsheetLocale="es-MX" disabled={false} />);
    submitFile("portfolio.csv", "text/csv", "Título de la hoja de cálculo", "Sube la hoja de cálculo de forma segura");
    expect(await screen.findByText("Revisando el archivo…")).toBeVisible();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await screen.findByText("Archivo rechazado")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("no se puede importar");
  } finally {
    vi.useRealTimers();
  }
});

it("falls back to the quarantine notice when the scan has not finished after two minutes", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mockScanningUpload(...Array.from({ length: 40 }, () => "scanning"));
    render(<DocumentUploadForm organizationId={organizationId} properties={[]} disabled={false} />);
    submitFile("lease.pdf", "application/pdf", "Title", "Upload securely");
    expect(await screen.findByText("Checking file…")).toBeVisible();
    await vi.advanceTimersByTimeAsync(40 * 3_000);
    expect(await screen.findByText(/quarantined while malware scanning completes/)).toBeVisible();
    expect(mocks.fetch).toHaveBeenCalledTimes(42);
  } finally {
    vi.useRealTimers();
  }
});
