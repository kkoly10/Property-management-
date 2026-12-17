import { webcrypto } from "node:crypto";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MaintenanceRequestForm } from "./maintenance-request-form";

const { push, refresh, upload } = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), upload: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh }) }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ storage: { from: () => ({ uploadToSignedUrl: upload }) } }) }));

const tenancy = { tenancyId: "10000000-0000-4000-8000-000000000001", organizationId: "10000000-0000-4000-8000-000000000002",
  propertyName: "Waterfront Court", unitCode: "101" };
const receipt = { maintenanceRequestId: "70000000-0000-4000-8000-000000000010", publicReference: "MR-700000000000", status: "new" };
const draftKey = "crecy:maintenance-request-draft:v1";

beforeEach(() => { localStorage.clear(); push.mockClear(); refresh.mockClear(); upload.mockReset(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function fillRequest() {
  render(<MaintenanceRequestForm tenancies={[tenancy]} disabled={false} />);
  const title = screen.getByRole("textbox", { name: "What needs attention?" });
  fireEvent.change(title, { target: { value: "Kitchen tap leaking" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Describe the issue" }), { target: { value: "Water is dripping from the kitchen tap." } });
  return title;
}

it("confirms a lost final response using the original prepared photo, body, and request key", async () => {
  const documentId = "10000000-0000-4000-8000-000000000003";
  const grantId = "10000000-0000-4000-8000-000000000004";
  const storagePath = "synthetic/private/leak.jpg";
  const pendingPhoto = new Uint8Array([37, 35, 5]);
  class FixtureFile extends File {
    async arrayBuffer() { return pendingPhoto.buffer; }
  }
  const photo = new FixtureFile([pendingPhoto], "leak.png", { type: "image/png" });
  class PhotoFormData extends FormData {
    constructor(form?: HTMLFormElement) {
      super(form);
      this.set("evidence", photo);
    }
  }
  vi.stubGlobal("File", FixtureFile);
  vi.stubGlobal("FormData", PhotoFormData);
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 400, height: 300, close: vi.fn() }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ fillRect: vi.fn(), drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((ready) => ready(new Blob([pendingPhoto], { type: "image/jpeg" })));
  upload.mockResolvedValue({ error: null });
  const fetchRequest = vi.fn()
    .mockResolvedValueOnce(Response.json({ uploadUrl: "http://127.0.0.1:65530/private?token=synthetic", grantId, storagePath }))
    .mockResolvedValueOnce(Response.json({ documentId }))
    .mockRejectedValueOnce(new Error("Connection lost after the server committed."))
    .mockResolvedValueOnce(Response.json(receipt, { status: 201 }));
  vi.stubGlobal("fetch", fetchRequest);

  const title = fillRequest();
  const draft = localStorage.getItem(draftKey);
  fireEvent.click(screen.getByRole("button", { name: "Submit request" }));

  expect(await screen.findByText("Submission unconfirmed")).toBeVisible();
  expect(title).toBeDisabled();
  expect(title).toHaveValue("Kitchen tap leaking");
  expect(screen.getByLabelText("Photos (optional)")).toBeDisabled();
  expect(localStorage.getItem(draftKey)).toBe(draft);
  expect(draft).toContain("Kitchen tap leaking");
  expect(push).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Confirm submission" }));
  expect(await screen.findByText("Request submitted")).toBeVisible();
  expect(fetchRequest.mock.calls.map(([url]) => url)).toEqual([
    "/api/v1/documents/upload-grants", "/api/v1/documents/finalize", "/api/v1/maintenance-requests", "/api/v1/maintenance-requests",
  ]);
  expect(upload).toHaveBeenCalledExactlyOnceWith(storagePath, "synthetic", expect.any(FixtureFile), { contentType: "image/jpeg", upsert: false });
  const outgoing = fetchRequest.mock.calls[2][1];
  expect(JSON.parse(outgoing.body)).toMatchObject({ tenancyId: tenancy.tenancyId, title: "Kitchen tap leaking", evidenceDocumentIds: [documentId] });
  expect(outgoing.headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
  expect(fetchRequest.mock.calls[3]).toEqual(fetchRequest.mock.calls[2]);
  expect(localStorage.getItem(draftKey)).toBeNull();
  expect(push).toHaveBeenCalledExactlyOnceWith(`/maintenance/${receipt.maintenanceRequestId}`);
  expect(refresh).toHaveBeenCalledOnce();
});

it("keeps an invalid receipt unconfirmed even if the first confirmation is rejected after the original send", async () => {
  const fetchRequest = vi.fn()
    .mockResolvedValueOnce(Response.json({ ...receipt, publicReference: "MR-111111111111" }, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ error: "You cannot submit a request for that home.", code: "TENANCY_SCOPE_DENIED" }, { status: 403 }))
    .mockResolvedValueOnce(Response.json(receipt, { status: 201 }));
  vi.stubGlobal("fetch", fetchRequest);
  const title = fillRequest();
  fireEvent.click(screen.getByRole("button", { name: "Submit request" }));
  expect(await screen.findByText("Submission unconfirmed")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Confirm submission" }));

  expect(await screen.findByText(/The original request is still unconfirmed/)).toBeVisible();
  expect(localStorage.getItem(draftKey)).toContain("Kitchen tap leaking");
  expect(title).toBeDisabled();
  expect(push).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Confirm submission" }));
  expect(await screen.findByText("Request submitted")).toBeVisible();
  expect(fetchRequest.mock.calls).toEqual(Array(3).fill(fetchRequest.mock.calls[0]));
  expect(push).toHaveBeenCalledExactlyOnceWith(`/maintenance/${receipt.maintenanceRequestId}`);
});

it("keeps the draft editable after a known first refusal and uses a new key for the follow-up", async () => {
  const fetchRequest = vi.fn()
    .mockResolvedValueOnce(Response.json({ error: "A photo is unavailable.", code: "EVIDENCE_NOT_AVAILABLE" }, { status: 422 }))
    .mockResolvedValueOnce(Response.json(receipt, { status: 201 }));
  vi.stubGlobal("fetch", fetchRequest);
  const title = fillRequest();
  fireEvent.click(screen.getByRole("button", { name: "Submit request" }));

  expect(await screen.findByText("Request not sent")).toBeVisible();
  expect(screen.getByText("A photo is unavailable.")).toBeVisible();
  expect(title).toBeEnabled();
  expect(localStorage.getItem(draftKey)).toContain("Kitchen tap leaking");

  fireEvent.change(title, { target: { value: "Kitchen sink tap leaking" } });
  fireEvent.click(screen.getByRole("button", { name: "Submit request" }));
  expect(await screen.findByText("Request submitted")).toBeVisible();
  const [first, corrected] = fetchRequest.mock.calls.map(([, request]) => request);
  expect(corrected.headers["idempotency-key"]).not.toBe(first.headers["idempotency-key"]);
  expect(JSON.parse(corrected.body)).toHaveProperty("title", "Kitchen sink tap leaking");
});

it("localizes safe refusals and retries the exact Spanish request after an uncertain send", async () => {
  const serverError = "Raw server response that should not appear in Spanish.";
  const fetchRequest = vi.fn()
    .mockResolvedValueOnce(Response.json({ error: serverError, code: "EVIDENCE_NOT_AVAILABLE" }, { status: 422 }))
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockResolvedValueOnce(Response.json(receipt, { status: 201 }));
  vi.stubGlobal("fetch", fetchRequest);
  render(<MaintenanceRequestForm tenancies={[tenancy]} disabled={false} locale="es-MX" />);
  const title = screen.getByRole("textbox", { name: "¿Qué necesita atención?" });
  fireEvent.change(title, { target: { value: "Fuga en el fregadero" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Describe el problema" }), { target: { value: "El fregadero de la cocina tiene una fuga." } });
  fireEvent.change(screen.getByRole("combobox", { name: "¿Qué tan urgente te parece?" }), { target: { value: "high" } });
  expect(screen.getByRole("option", { name: "Plomería" })).toHaveValue("plumbing");

  fireEvent.click(screen.getByRole("button", { name: "Enviar solicitud" }));
  expect(await screen.findByText("Una foto no está disponible. Revisa los archivos adjuntos e inténtalo de nuevo.")).toBeVisible();
  expect(screen.queryByText(serverError)).not.toBeInTheDocument();
  expect(title).toBeEnabled();

  fireEvent.click(screen.getByRole("button", { name: "Enviar solicitud" }));
  expect(await screen.findByText("Envío sin confirmar")).toBeVisible();
  expect(title).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Confirmar el envío" }));
  expect(await screen.findByText("Solicitud enviada")).toBeVisible();
  const [rejected, submitted, replayed] = fetchRequest.mock.calls;
  expect(rejected[1].headers["idempotency-key"]).not.toBe(submitted[1].headers["idempotency-key"]);
  expect(replayed).toEqual(submitted);
  expect(JSON.parse(submitted[1].body)).toMatchObject({
    tenancyId: tenancy.tenancyId, title: "Fuga en el fregadero", category: "plumbing", priorityRequested: "high",
  });
  expect(push).toHaveBeenCalledExactlyOnceWith(`/maintenance/${receipt.maintenanceRequestId}?lang=es-MX`);
});
