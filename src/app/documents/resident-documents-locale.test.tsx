import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ResidentDocumentsPage from "./page";

const { config, getUser, rpc } = vi.hoisted(() => ({ config: vi.fn(), getUser: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: config }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, rpc }) }));
vi.mock("@/components/living/living-shell", () => ({ LivingShell: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const deliveryId = "10000000-0000-4000-8000-000000000001";
const organizationId = "10000000-0000-4000-8000-000000000002";
const cursor = "10000000-0000-4000-8000-000000000003";
const record = {
  deliveryId, organizationId, deliveredAt: "2026-12-01T00:00:00Z", expiresAt: null, status: "delivered",
  title: "Operator's original lease title", documentType: "signed_lease", versionNumber: 2, documentStatus: "active",
  uploadStatus: "clean", sha256Hex: "a".repeat(64), signatureRequested: false, activeRelationship: true,
  acknowledgements: [], signature: null,
};
const empty = { items: [], total: null, nextId: null, invalidCursor: false };

async function open(query: { after?: string; delivery?: string } = {}) {
  return render(await ResidentDocumentsPage({ searchParams: Promise.resolve({ ...query, lang: "es-MX" }) }));
}

beforeEach(() => {
  config.mockReturnValue(true);
  getUser.mockResolvedValue({ data: { user: { id: organizationId } }, error: null });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("keeps the Spanish register, exact receipt links and scoped cursor", async () => {
  rpc.mockResolvedValue({ data: { ...empty, items: [record], total: 27, nextId: cursor }, error: null });
  await open();
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_recipient_document_delivery_page", {
    p_relationship_type: "resident_person", p_after_id: null, p_delivery_id: null, p_limit: 25,
  });
  expect(screen.getByRole("heading", { name: "Documentos" }).closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByText("27 documentos entregados")).toBeVisible();
  expect(screen.getByRole("region", { name: "Documentos entregados" })).toBeVisible();
  expect(screen.getByRole("link", { name: record.title })).toHaveAttribute("href", `/documents?delivery=${deliveryId}&lang=es-MX`);
  expect(screen.getByText(/Contrato de renta firmado/)).toHaveTextContent("v2");
  expect(screen.getByRole("link", { name: "Descargar" })).toHaveAttribute("href", `/api/v1/document-deliveries/${deliveryId}/download`);
  expect(screen.getByRole("link", { name: "Contratos de renta para firmar" })).toHaveAttribute("href", "/documents/agreements?lang=es-MX");
  const href = screen.getByRole("link", { name: "Página siguiente" }).getAttribute("href") ?? "";
  const parsed = new URL(href, "http://127.0.0.1");
  expect(parsed.pathname).toBe("/documents");
  expect(parsed.searchParams.get("after")).toBe(`resident_person.${cursor}`);
  expect(parsed.searchParams.get("lang")).toBe("es-MX");
});

it("shows the original exact delivery with a localized return alongside its unchanged private download", async () => {
  rpc.mockResolvedValue({ data: { ...empty, items: [record] }, error: null });
  await open({ delivery: deliveryId });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_recipient_document_delivery_page", {
    p_relationship_type: "resident_person", p_after_id: null, p_delivery_id: deliveryId, p_limit: 25,
  });
  expect(screen.getByRole("heading", { name: record.title })).toBeVisible();
  expect(screen.getByRole("link", { name: "Volver al registro de documentos" })).toHaveAttribute("href", "/documents?lang=es-MX");
  expect(screen.getByRole("link", { name: "Descargar" })).toHaveAttribute("href", `/api/v1/document-deliveries/${deliveryId}/download`);
});

it("retains Spanish for a refused exact delivery, stale cursor and unavailable read", async () => {
  rpc.mockResolvedValueOnce({ data: empty, error: null })
    .mockResolvedValueOnce({ data: { ...empty, invalidCursor: true }, error: null })
    .mockResolvedValueOnce({ data: null, error: { code: "PGRST202" } });

  const denied = await open({ delivery: deliveryId });
  expect(screen.getByText("La entrega no está disponible")).toBeVisible();
  expect(screen.getByRole("link", { name: "Volver al registro de documentos" })).toHaveAttribute("href", "/documents?lang=es-MX");
  expect(screen.queryByRole("link", { name: "Descargar" })).not.toBeInTheDocument();
  denied.unmount();

  const invalid = await open({ after: `resident_person.${cursor}` });
  expect(screen.getByText("Esta página de documentos no está disponible")).toBeVisible();
  expect(screen.getByRole("link", { name: "Volver a la primera página" })).toHaveAttribute("href", "/documents?lang=es-MX");
  expect(screen.queryByRole("region", { name: "Documentos entregados" })).not.toBeInTheDocument();
  invalid.unmount();

  await open();
  expect(screen.getByRole("alert")).toHaveTextContent("Documentos no disponibles");
  expect(screen.queryByRole("region", { name: "Documentos entregados" })).not.toBeInTheDocument();
});
