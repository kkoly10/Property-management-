import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import ResidentReceiptsPage from "./page";

const { getReceipts } = vi.hoisted(() => ({ getReceipts: vi.fn() }));
vi.mock("@/lib/data/resident-payment-receipts", () => ({ getResidentPaymentReceipts: getReceipts }));
vi.mock("@/components/living/living-shell", () => ({
  LivingShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));

const first = "10000000-0000-4000-8000-000000000001";
const next = "20000000-0000-4000-8000-000000000002";
const doc = "30000000-0000-4000-8000-000000000003";
const receipt = { paymentId: next, receiptDocumentId: doc, status: "succeeded", currencyCode: "USD", amountMinor: 100,
  publicReference: "EXACT-01", propertyName: "Mesa", unitCode: "7D", receivedAt: "2026-12-01T15:00:00Z" };

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("preserves locale across the exact same path, receipt and pagination", async () => {
  getReceipts.mockResolvedValue({ mode: "ready", items: [receipt], nextId: next });
  render(await ResidentReceiptsPage({ searchParams: Promise.resolve({ after: `receipts.${first}`, lang: "es-MX" }) }));
  expect(getReceipts).toHaveBeenCalledExactlyOnceWith(first);
  expect(screen.getByRole("heading", { name: "Historial de recibos" }).closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByRole("link", { name: "Volver al inicio" })).toHaveAttribute("href", "/home?lang=es-MX");
  expect(screen.getByRole("link", { name: /EXACT-01/ })).toHaveAttribute("href", `/receipts/${doc}?from=receipt-history&lang=es-MX`);
  expect(screen.getByText("Mesa · Unidad 7D")).toBeVisible();
  expect(screen.getByText("Exitoso")).toBeVisible();
  expect(screen.getByRole("link", { name: "Siguiente página" }))
    .toHaveAttribute("href", `/home/receipts?view=receipts&after=receipts.${next}&lang=es-MX`);
  expect(screen.getByRole("link", { name: "Primera página" })).toHaveAttribute("href", "/home/receipts?view=receipts&lang=es-MX");
});

it("keeps the localized first-page recovery when the cursor is denied", async () => {
  getReceipts.mockResolvedValue({ mode: "cursorUnavailable" });
  render(await ResidentReceiptsPage({ searchParams: Promise.resolve({ after: `receipts.${first}`, lang: "es-MX" }) }));
  expect(getReceipts).toHaveBeenCalledExactlyOnceWith(first);
  expect(screen.getByText("Página de recibos no disponible")).toBeVisible();
  expect(screen.getByRole("link", { name: "Volver a la primera página" })).toHaveAttribute("href", "/home/receipts?lang=es-MX");
  expect(screen.queryByRole("list", { name: "Recibos de pago" })).not.toBeInTheDocument();
});
