import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import OwnerDocumentsPage from "@/app/owner/documents/page";
import { DocumentAcknowledgeForm } from "./document-acknowledge-form";
import ResidentDocumentsPage from "./page";

const mocks = vi.hoisted(() => ({ config: vi.fn(), auth: vi.fn(), rpc: vi.fn(), refresh: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: mocks.config }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: mocks.auth }, rpc: mocks.rpc }) }));
vi.mock("@/components/living/living-shell", () => ({ LivingShell: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("@/components/owner/owner-shell", () => ({ OwnerShell: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));

const deliveryId = "e2000000-0000-4000-8000-000000000021";
const organizationId = "e2000000-0000-4000-8000-000000000022";
const nextId = "e2000000-0000-4000-8000-000000000023";
const signatureId = "e2000000-0000-4000-8000-000000000024";
const signedAt = "2026-09-01T00:00:00Z";
const pinnedHash = "a".repeat(64);
const receipt = { acknowledgementId: "e2000000-0000-4000-8000-000000000025", documentDeliveryId: deliveryId,
  acknowledgementType: "received", acknowledgedAt: signedAt };
const record = {
  deliveryId, organizationId, expiresAt: null, deliveredAt: "2026-08-01T00:00:00Z",
  status: "delivered", signatureRequested: true, activeRelationship: true,
  title: "Original delivered lease", documentType: "signed_lease", documentStatus: "active",
  versionNumber: 1, sha256Hex: pinnedHash, uploadStatus: "clean", acknowledgements: [], signature: null,
};
const empty = { items: [], total: null, nextId: null, invalidCursor: false };
const result = (data: object) => mocks.rpc.mockResolvedValueOnce({ data, error: null });
const renderResident = async (query: Record<string, string | string[]> = {}) =>
  render(await ResidentDocumentsPage({ searchParams: Promise.resolve(query) }));
const renderOwner = async (query: Record<string, string | string[]> = {}) =>
  render(await OwnerDocumentsPage({ searchParams: Promise.resolve(query) }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.config.mockReturnValue(true);
  mocks.auth.mockResolvedValue({ data: { user: { id: organizationId } }, error: null });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  ["resident_person", "/documents", "1009 delivered documents", renderResident],
  ["owner_entity", "/owner/documents", "1009 delivery records", renderOwner],
])("paginates %s with its full count and exact delivery links", async (kind, path, count, renderPage) => {
  result({ ...empty, items: [record], total: 1009, nextId });
  const firstPage = await renderPage();

  expect(mocks.rpc).toHaveBeenLastCalledWith("get_recipient_document_delivery_page", {
    p_relationship_type: kind, p_limit: 25, p_after_id: null, p_delivery_id: null,
  });
  expect(screen.getByText(count)).toBeVisible();
  expect(screen.getByRole("link", { name: record.title })).toHaveAttribute("href", `${path}?delivery=${deliveryId}`);
  expect(screen.getByRole("link", { name: "Next page" }))
    .toHaveAttribute("href", `${path}?view=${kind}&after=${kind}.${nextId}`);
  firstPage.unmount();

  result({ ...empty, items: [record], total: 1009 });
  await renderPage({ after: `${kind}.${nextId}` });
  expect(screen.getByText(count)).toBeVisible();
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", `${path}?view=${kind}`);
  expect(screen.queryByRole("link", { name: "Next page" })).not.toBeInTheDocument();
  expect(mocks.rpc).toHaveBeenLastCalledWith("get_recipient_document_delivery_page", {
    p_relationship_type: kind, p_limit: 25, p_after_id: nextId, p_delivery_id: null,
  });
});

it("opens the off-page original and retains its download, signature and acknowledgement actions", async () => {
  result({ ...empty, items: [record] });
  const request = vi.fn().mockResolvedValue(Response.json(receipt, { status: 201 }));
  vi.stubGlobal("fetch", request);
  await renderResident({ delivery: deliveryId });

  expect(screen.getByRole("heading", { name: record.title })).toBeVisible();
  expect(screen.getByRole("link", { name: "Back to document register" })).toHaveAttribute("href", "/documents");
  expect(screen.getByRole("link", { name: "Download" })).toHaveAttribute("href", `/api/v1/document-deliveries/${deliveryId}/download`);
  expect(screen.getByRole("link", { name: "Review & sign" })).toHaveAttribute("href", `/documents/${deliveryId}/sign`);
  expect(mocks.rpc).toHaveBeenLastCalledWith("get_recipient_document_delivery_page", {
    p_relationship_type: "resident_person", p_limit: 25, p_after_id: null, p_delivery_id: deliveryId,
  });

  fireEvent.click(screen.getByRole("button", { name: "Acknowledge receipt" }));
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
  expect(request).toHaveBeenCalledWith(`/api/v1/document-deliveries/${deliveryId}/acknowledgements`, expect.objectContaining({
    method: "POST", body: JSON.stringify({ organizationId, acknowledgementType: "received", evidenceHash: pinnedHash }),
  }));
});

it("reuses the exact Mexican Spanish owner acknowledgement after an unconfirmed response", async () => {
  result({ ...empty, items: [record] });
  const request = vi.fn().mockResolvedValueOnce(Response.json({ error: "Gateway did not confirm this request" }, { status: 502 }))
    .mockResolvedValueOnce(Response.json(receipt, { status: 201 }));
  vi.stubGlobal("fetch", request);
  await renderOwner({ delivery: deliveryId, lang: "es-MX" });

  expect(screen.getByRole("heading", { name: "Documentos que te entregaron" }).closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByRole("heading", { name: record.title })).toBeVisible();
  expect(screen.getByText("Contrato de arrendamiento firmado · Versión 1")).toBeVisible();
  expect(screen.getByRole("link", { name: "Volver al registro de documentos" })).toHaveAttribute("href", "/owner/documents?lang=es-MX");
  expect(screen.getByRole("link", { name: "Descargar documento original" })).toHaveAttribute("href", `/api/v1/document-deliveries/${deliveryId}/download`);
  expect(screen.getByRole("link", { name: "Revisar y firmar en inglés" })).toHaveAttribute("href", `/documents/${deliveryId}/sign?from=owner`);
  fireEvent.click(screen.getByRole("button", { name: "Confirmar recepción" }));
  expect(await screen.findByText("No se pudo confirmar el acuse")).toBeVisible();
  expect(mocks.refresh).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Reintentar el mismo acuse de recibo" }));
  expect(await screen.findByText("Recepción confirmada")).toBeVisible();
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[0]).toEqual(request.mock.calls[1]);
  expect(request.mock.calls[0][1].body).toBe(JSON.stringify({ organizationId, acknowledgementType: "received", evidenceHash: pinnedHash }));
  expect(request.mock.calls[0][1].headers["idempotency-key"]).toMatch(/^[\da-f-]{36}$/);
  expect(mocks.refresh).toHaveBeenCalledOnce();
});

it("withholds confirmation for the wrong receipt and prevents sending the captured operation after its scope changes", async () => {
  const request = vi.fn().mockResolvedValue(Response.json({ ...receipt, documentDeliveryId: nextId }, { status: 201 }));
  vi.stubGlobal("fetch", request);
  const form = (hash: string) => <DocumentAcknowledgeForm deliveryId={deliveryId} organizationId={organizationId}
    evidenceHash={hash} acknowledged={false} disabled={false} />;
  const screenView = render(form(pinnedHash));
  fireEvent.click(screen.getByRole("button", { name: "Acknowledge receipt" }));
  expect(await screen.findByText("Acknowledgement could not be confirmed")).toBeVisible();
  screenView.rerender(form("b".repeat(64)));
  fireEvent.click(screen.getByRole("button", { name: "Retry the same acknowledgement" }));
  expect(screen.getByText("Reopen the original delivery to review its receipt.")).toBeVisible();
  expect(request).toHaveBeenCalledOnce();
  expect(mocks.refresh).not.toHaveBeenCalled();
});

it("keeps a coded owner authorization rejection distinct from a lost response", async () => {
  result({ ...empty, items: [record] });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: "Different recipient.", code: "DOCUMENT_DELIVERY_FORBIDDEN" }, { status: 403 })));
  await renderOwner({ delivery: deliveryId, lang: "es-MX" });
  fireEvent.click(screen.getByRole("button", { name: "Confirmar recepción" }));
  expect(await screen.findByText("Este documento se entregó a otro destinatario.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Reintentar el mismo acuse de recibo" })).not.toBeInTheDocument();
  expect(mocks.refresh).not.toHaveBeenCalled();
});

it.each([
  { audience: "resident", lang: "en-US", needed: "Signature needed", acknowledged: "Acknowledged" },
  { audience: "owner", lang: "es-MX", needed: "Falta tu firma", acknowledged: "Acuse registrado" },
])("keeps asking a $audience for a signature after they only confirmed receipt", async ({ audience, lang, needed, acknowledged }) => {
  result({ ...empty, items: [{ ...record, acknowledgements: [{ type: "received", acknowledgedAt: signedAt }] }] });
  const query: Record<string, string> = lang === "es-MX" ? { delivery: deliveryId, lang } : { delivery: deliveryId };
  await (audience === "owner" ? renderOwner(query) : renderResident(query));

  expect(screen.getByText(needed, { exact: true })).toBeVisible();
  expect(screen.getByText(acknowledged, { exact: true })).toBeVisible();
  expect(screen.queryByText("Signed", { exact: true })).not.toBeInTheDocument();
});

it("keeps a signed historical owner copy and certificate without offering a new signature", async () => {
  result({ ...empty, items: [{
    ...record, activeRelationship: false, status: "revoked", expiresAt: signedAt,
    signature: { signatureId, verificationCode: "FIXTURE", signedAt },
  }] });
  await renderOwner({ delivery: deliveryId });

  expect(screen.getByText("Signed", { exact: true })).toBeVisible();
  expect(screen.getByRole("link", { name: "Certificate" })).toHaveAttribute("href", `/documents/${deliveryId}/certificate?from=owner`);
  expect(screen.getByRole("link", { name: "Download" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Review & sign" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Acknowledge receipt" })).not.toBeInTheDocument();
});

it("retains unsigned delivery history when that relationship ends", async () => {
  result({ ...empty, items: [{ ...record, activeRelationship: false }] });
  await renderResident({ delivery: deliveryId });

  expect(screen.getByText("Signing unavailable")).toBeVisible();
  expect(screen.getByRole("link", { name: "Download" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Acknowledge receipt" })).toBeEnabled();
  expect(screen.queryByRole("link", { name: "Review & sign" })).not.toBeInTheDocument();
});

it("does not restart silently for another audience's cursor or an unresolvable cursor", async () => {
  const wrongAudience = await renderOwner({ after: `resident_person.${nextId}` });
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(screen.getByText("Document page unavailable")).toBeVisible();
  expect(screen.getByRole("link", { name: "Return to the first page" })).toHaveAttribute("href", "/owner/documents");
  wrongAudience.unmount();

  result({ ...empty, invalidCursor: true });
  await renderResident({ after: `resident_person.${nextId}` });
  expect(screen.getByText("Document page unavailable")).toBeVisible();
  expect(screen.queryByText("No documents yet")).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Next page" })).not.toBeInTheDocument();
});

it("gives malformed and out-of-scope exact deliveries the same unavailable state", async () => {
  const malformed = await renderResident({ delivery: "not-a-uuid" });
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(screen.getByText("Delivery unavailable")).toBeVisible();
  malformed.unmount();

  result(empty);
  await renderResident({ delivery: deliveryId });
  expect(screen.getByText("Delivery unavailable")).toBeVisible();
  expect(screen.getByRole("link", { name: "Back to document register" })).toBeVisible();
  expect(screen.queryByText("No documents yet")).not.toBeInTheDocument();
});

it("does not render a capped or zero total if the new RPC is unavailable during a rollout", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202" } });
  await renderOwner();

  expect(screen.getByText("Documents unavailable")).toBeVisible();
  expect(screen.queryByText(/\d delivery records/)).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Next page" })).not.toBeInTheDocument();
});

it("keeps the detached preview sample and disabled acknowledgement", async () => {
  mocks.config.mockReturnValue(false);
  await renderResident();

  expect(screen.getByText("Documents preview")).toBeVisible();
  expect(screen.getByText("1 delivered document")).toBeVisible();
  expect(screen.getByText("Signed lease — Unit 101")).toBeVisible();
  expect(screen.getByRole("button", { name: "Acknowledge receipt" })).toBeDisabled();
  expect(screen.queryByRole("link", { name: "Download" })).not.toBeInTheDocument();
  expect(mocks.rpc).not.toHaveBeenCalled();
});
