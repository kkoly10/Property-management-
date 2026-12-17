import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PaymentSummaryItem, ReceivableSummaryItem } from "@/lib/data/finance";
import ResidentHomePage from "./page";

const { getBalance } = vi.hoisted(() => ({ getBalance: vi.fn() }));

vi.mock("@/lib/data/finance", () => ({ getResidentBalance: getBalance }));
vi.mock("@/lib/data/announcements", () => ({
  getRecipientAnnouncementPreview: async () => ({ mode: "ready", items: [], total: 0 }),
}));
vi.mock("@/lib/data/living-community", () => ({
  getResidentLivingCommunityPresentations: async () => ({ items: [] }),
}));
vi.mock("@/lib/data/maintenance", () => ({
  getResidentMaintenanceWorkspace: async () => ({ mode: "ready", summary: { open: 1 } }),
}));
vi.mock("@/lib/data/messaging", () => ({
  getConversationWorkspace: async () => ({ mode: "ready", items: [{ status: "open" }, { status: "open" }] }),
}));
vi.mock("@/lib/data/resident-move-in", () => ({ getResidentMoveInChecklist: async () => [] }));
vi.mock("@/components/living/living-shell", () => ({
  LivingShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));

const current: ReceivableSummaryItem = {
  tenancyId: "current-rental",
  tenancyStatus: "active",
  propertyName: "Parkside",
  unitCode: "302",
  currencyCode: "CAD",
  balanceMinor: 126050,
  nextDueDate: "2027-03-06",
  nextDueAmountMinor: 87500,
  nextDueStatus: "open",
};

const past: ReceivableSummaryItem = {
  ...current,
  tenancyId: "past-rental",
  tenancyStatus: "closed",
  propertyName: "West Court",
  unitCode: "104",
  currencyCode: "USD",
  balanceMinor: 0,
  nextDueDate: null,
  nextDueAmountMinor: null,
  nextDueStatus: null,
};

const failedPayment: PaymentSummaryItem = {
  paymentId: "recorded-failed-payment",
  publicReference: "PAY-EXAMPLE",
  propertyName: current.propertyName,
  unitCode: current.unitCode,
  source: "provider",
  amountMinor: 87500,
  currencyCode: "CAD",
  status: "failed",
  receivedAt: null,
  receiptDocumentId: null,
};

async function open(lang?: string | string[]) {
  render(await ResidentHomePage({ searchParams: Promise.resolve({ lang }) }));
}

beforeEach(() => {
  getBalance.mockReset().mockResolvedValue({ mode: "ready", items: [], payments: [] });
});

afterEach(cleanup);

it("localizes the ready home while rendering the current unit, exact currency, and original actions", async () => {
  getBalance.mockResolvedValue({ mode: "ready", items: [past, current], payments: [failedPayment] });
  await open("es-MX");

  const title = screen.getByRole("heading", { name: "Te damos la bienvenida a casa." });
  expect(title.closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByRole("heading", { name: current.propertyName })).toBeVisible();
  expect(screen.getByText("Unidad 302")).toBeVisible();
  const pastBalances = screen.getByRole("region", { name: "Saldos de contratos anteriores" });
  expect(within(pastBalances).getByText("West Court · Unidad 104")).toBeVisible();
  const balance = screen.getByRole("region", { name: "Saldo actual" });
  expect(within(balance).getByText("CAD", { exact: true })).toBeVisible();
  expect(balance.querySelector("[data-financial-value]")?.textContent).toBe(
    new Intl.NumberFormat("es-MX", { style: "currency", currency: "CAD" }).format(1260.5),
  );
  const dueDate = new Intl.DateTimeFormat("es-MX", {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  }).format(new Date("2027-03-06T12:00:00.000Z"));
  expect(within(balance).getByText(`Vence el ${dueDate}`)).toBeVisible();
  expect(screen.getByRole("link", { name: "Hacer un pago" })).toHaveAttribute("href", "/payments/new?lang=es-MX");
  expect(screen.getByRole("link", { name: "Inspecciones del estado de la vivienda" })).toHaveAttribute("href", "/home/inspections?lang=es-MX");
  expect(screen.getByRole("link", { name: /^Documentos$/ })).toHaveAttribute("href", "/documents?lang=es-MX");
  expect(screen.getByRole("link", { name: /1 solicitud abierta/ })).toHaveAttribute("href", "/maintenance?lang=es-MX");
  expect(screen.getByRole("link", { name: /2 conversaciones abiertas/ })).toHaveAttribute("href", "/messages?lang=es-MX");
  expect(screen.getByText("Fallido")).toBeVisible();
  expect(screen.getByRole("link", { name: "Intentar de nuevo" })).toHaveAttribute("href", "/payments/new?retry=recorded-failed-payment&lang=es-MX");
  expect(getBalance).toHaveBeenCalledExactlyOnceWith();
});

it.each([
  { lang: "en-US", awaiting: "Awaiting provider confirmation", failed: "Failed", retry: "Try again", receipt: "Receipt" },
  { lang: "es-MX", awaiting: "En espera de confirmación del proveedor", failed: "Fallido", retry: "Intentar de nuevo", receipt: "Recibo" },
])("separates a terminal failed payment from unsettled attempts in $lang", async ({ lang, awaiting, failed, retry, receipt }) => {
  const receivedAt = "2026-12-08T15:00:00Z";
  const posted: PaymentSummaryItem = { ...failedPayment, paymentId: "posted-payment", publicReference: "PAY-POSTED",
    status: "succeeded", receivedAt, receiptDocumentId: "posted-receipt" };
  const pending: PaymentSummaryItem = { ...failedPayment, paymentId: "pending-payment", publicReference: "PAY-PENDING", status: "pending" };
  const created: PaymentSummaryItem = { ...failedPayment, paymentId: "created-payment", publicReference: "PAY-CREATED", status: "created" };
  getBalance.mockResolvedValue({ mode: "ready", items: [current], payments: [failedPayment, pending, created, posted] });
  await open(lang);

  expect(screen.getByText(failedPayment.publicReference, { exact: true })).toBeVisible();
  expect(screen.getByText(failed, { exact: true })).toBeVisible();
  for (const attempt of [pending, created]) {
    expect(screen.getByText(attempt.publicReference, { exact: false })).toHaveTextContent(awaiting);
  }
  expect(screen.getByText(posted.publicReference, { exact: false })).toHaveTextContent(new Date(receivedAt).toLocaleDateString(lang));
  expect(screen.getByRole("link", { name: retry })).toHaveAttribute("href", `/payments/new?retry=${failedPayment.paymentId}${lang === "es-MX" ? "&lang=es-MX" : ""}`);
  const language = lang === "es-MX" ? "&lang=es-MX" : "";
  expect(screen.getByRole("link", { name: receipt })).toHaveAttribute("href", `/receipts/${posted.receiptDocumentId}?from=resident-home${language}`);
  expect(screen.getByRole("link", { name: lang === "es-MX" ? "Historial de recibos" : "Receipt history" }))
    .toHaveAttribute("href", lang === "es-MX" ? "/home/receipts?lang=es-MX" : "/home/receipts");
});

it("shows the Spanish empty state without inventing a current tenancy", async () => {
  await open("es-MX");

  expect(screen.getByRole("alert")).toHaveTextContent("No se encontró una vivienda activa");
  expect(screen.getByText("Todavía no hay pagos.")).toBeVisible();
  expect(screen.queryByRole("region", { name: "Saldo actual" })).not.toBeInTheDocument();
});

it("distinguishes a failed lookup from absence of a home or payment history", async () => {
  getBalance.mockResolvedValue({ mode: "error", items: [], payments: [], requestId: "lookup-001" });
  await open("es-MX");

  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent("El inicio no está disponible");
  expect(alert).toHaveTextContent("Actualiza la página e inténtalo de nuevo.");
  expect(alert).toHaveTextContent("lookup-001");
  expect(screen.getByText("El historial de pagos no está disponible por el momento.")).toBeVisible();
  expect(screen.queryByText("No se encontró una vivienda activa")).not.toBeInTheDocument();
  expect(screen.queryByText("Todavía no hay pagos.")).not.toBeInTheDocument();
});

it("keeps disconnected sample data clearly identified in Spanish", async () => {
  getBalance.mockResolvedValue({ mode: "setup", items: [current], payments: [] });
  await open("es-MX");

  expect(screen.getByRole("alert")).toHaveTextContent("Vista previa del portal de residentes");
  expect(screen.getByRole("region", { name: "Saldo actual" })).toBeVisible();
});

it.each([
  { lang: undefined },
  { lang: "es" },
  { lang: ["es-MX", "en-US"] },
])("defaults to English for language value $lang", async ({ lang }) => {
  await open(lang);

  const title = screen.getByRole("heading", { name: "Welcome home." });
  expect(title.closest("[lang]")).toHaveAttribute("lang", "en-US");
  expect(screen.getByRole("alert")).toHaveTextContent("No active home found");
});
