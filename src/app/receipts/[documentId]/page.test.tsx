import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getPaymentReceipt } from "@/lib/data/finance";
import ReceiptPage from "./page";

const { config, rpc } = vi.hoisted(() => ({ config: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: config }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const documentId = "90000000-0000-4000-8000-000000000008";
const receipt = {
  documentId,
  paymentId: "90000000-0000-4000-8000-000000000009",
  publicReference: "PAY-FORMER",
  organizationName: "Fixture operator", propertyName: "Fixture property", unitCode: "101", householdName: "Former household",
  source: "provider", currencyCode: "USD", status: "partially_refunded", amountMinor: 1000,
  receivedAt: "2026-12-01T15:00:00Z", generatedAt: "2026-12-01T15:01:00Z", unappliedMinor: 0,
  allocations: [{ chargeId: "original-charge", description: "December rent", amountMinor: 800, dueDate: "2026-12-01" }],
};
const refund = { kind: "refund", amountMinor: 200, currencyCode: "USD", effectiveOn: "2026-12-03" };
const bankReturn = { kind: "bank_return", amountMinor: 800, currencyCode: "USD", effectiveOn: "2026-12-04" };

async function open(from = "receipt-history", lang?: string | string[]) {
  return render(await ReceiptPage({ params: Promise.resolve({ documentId }), searchParams: Promise.resolve({ from, lang }) }));
}

beforeEach(() => {
  config.mockReset().mockReturnValue({});
  rpc.mockReset();
});
afterEach(cleanup);

it("keeps the original receipt and allocation while showing a booked refund and its exact date", async () => {
  rpc.mockResolvedValue({ data: { ...receipt, postedAdjustments: [refund] }, error: null });
  await open();
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_payment_receipt", { p_document_id: documentId });
  expect(screen.getByText("PAY-FORMER")).toBeVisible();
  expect(screen.getByText("$10.00")).toBeVisible();
  expect(screen.getByText("$8.00")).toBeVisible();
  expect(screen.getByText(/· Online payment/)).toBeVisible();
  expect(screen.getByText("Partly refunded")).toHaveClass("text-warning");
  const adjustments = within(screen.getByRole("region", { name: "Posted payment adjustments" }));
  expect(adjustments.getByText("Refund")).toBeVisible();
  expect(adjustments.getByText("$2.00")).toBeVisible();
  expect(adjustments.getByText("Dec 3, 2026")).toHaveAttribute("datetime", refund.effectiveOn);
  expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute("href", "/home/receipts");
});

it("renders a posted bank return alongside earlier refund history with a truthful status", async () => {
  rpc.mockResolvedValue({ data: { ...receipt, status: "returned", allocations: [], postedAdjustments: [refund, bankReturn] }, error: null });
  await open();
  expect(screen.getByText("Returned")).toHaveClass("text-warning");
  expect(screen.getByText("$10.00")).toBeVisible();
  expect(screen.queryByText("December rent")).not.toBeInTheDocument();
  const adjustments = within(screen.getByRole("region", { name: "Posted payment adjustments" }));
  expect(adjustments.getAllByRole("listitem")).toHaveLength(2);
  expect(adjustments.getByText("Bank return")).toBeVisible();
  expect(adjustments.getByText("Dec 4, 2026")).toHaveAttribute("datetime", bankReturn.effectiveOn);
  expect(adjustments.getByText("$8.00")).toBeVisible();
});

it.each([
  ["returned", "Returned", "manual_payment_return", "Recorded external return"],
  ["reversed", "Reversed", "manual_payment_reversal", "Manual payment reversed"],
])("keeps the original manual receipt and shows its booked %s amount and date", async (status, statusLabel, kind, label) => {
  const adjustment = { kind, amountMinor: 1000, currencyCode: receipt.currencyCode, effectiveOn: "2026-12-05" };
  rpc.mockResolvedValue({ data: { ...receipt, source: "check", status, allocations: [], postedAdjustments: [adjustment] }, error: null });
  await open();

  expect(screen.getByText("PAY-FORMER")).toBeVisible();
  expect(screen.getByText(statusLabel)).toHaveClass("text-warning");
  expect(screen.getAllByText("$10.00")).toHaveLength(2);
  expect(screen.queryByText("December rent")).not.toBeInTheDocument();
  const adjustments = within(screen.getByRole("region", { name: "Posted payment adjustments" }));
  expect(adjustments.getByText(label)).toBeVisible();
  expect(adjustments.getByText("$10.00")).toBeVisible();
  expect(adjustments.getByText("Dec 5, 2026")).toHaveAttribute("datetime", adjustment.effectiveOn);
});

it("projects only approved adjustment fields and preserves a recorded recovery", async () => {
  const recovery = { ...bankReturn, kind: "bank_return_recovery", effectiveOn: "2026-12-05" };
  rpc.mockResolvedValue({ data: { ...receipt, postedAdjustments: [
    { ...refund, internalNote: "internal refund explanation", providerId: "re_Synthetic" },
    bankReturn,
    recovery,
    { ...refund, kind: "pending" },
    { ...refund, currencyCode: "CAD" },
  ] }, error: null });
  const result = await getPaymentReceipt(documentId);
  expect(result.receipt?.postedAdjustments).toEqual([refund, bankReturn, recovery]);
  await open();
  expect(screen.getByText("Bank return recovered")).toBeVisible();
  expect(screen.queryByText("internal refund explanation")).not.toBeInTheDocument();
});

it("keeps a prior summary without the new field and refuses a receipt outside scope", async () => {
  rpc.mockResolvedValueOnce({ data: { ...receipt, status: "succeeded" }, error: null });
  const prior = await open("operator");
  expect(screen.getByText("Paid")).toHaveClass("text-success");
  expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute("href", "/app/payments");
  expect(screen.queryByRole("region", { name: "Posted payment adjustments" })).not.toBeInTheDocument();
  prior.unmount();

  rpc.mockResolvedValueOnce({ data: null, error: { code: "P0002", message: "RECEIPT_NOT_FOUND" } });
  await open();
  expect(screen.getByText("Receipt unavailable")).toBeVisible();
  expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute("href", "/home/receipts");
  expect(screen.queryByText("PAY-FORMER")).not.toBeInTheDocument();
});

it("returns a resident with no return hint to their receipt history, never the operator register", async () => {
  rpc.mockResolvedValue({ data: { ...receipt, postedAdjustments: [] }, error: null });
  await open("", "es-MX");
  expect(screen.getByRole("link", { name: "Volver" })).toHaveAttribute("href", "/home/receipts?lang=es-MX");
});

it("localizes the exact resident receipt and its return link without changing the posted evidence", async () => {
  rpc.mockResolvedValue({ data: { ...receipt, source: "check", externalReference: "EXACT-CHECK", postedAdjustments: [refund] }, error: null });
  await open("receipt-history", "es-MX");
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_payment_receipt", { p_document_id: documentId });
  expect(screen.getByRole("main")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByRole("heading", { name: "Recibo de pago" })).toBeVisible();
  expect(screen.getByText("PAY-FORMER")).toBeVisible();
  expect(screen.getByText("EXACT-CHECK")).toBeVisible();
  expect(screen.getByText(/· Cheque$/)).toBeVisible();
  expect(screen.getByText("Reembolsado parcialmente")).toBeVisible();
  expect(screen.getByText("December rent")).toBeVisible();
  const amount = new Intl.NumberFormat("es-MX", { style: "currency", currency: "USD" }).format(10).replace(/\s/g, " ");
  expect(screen.getByText(amount)).toBeVisible();
  const adjustments = within(screen.getByRole("region", { name: "Ajustes de pago registrados" }));
  expect(adjustments.getByText("Reembolso")).toBeVisible();
  const formatted = new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(refund.effectiveOn));
  expect(adjustments.getByText(formatted)).toHaveAttribute("datetime", refund.effectiveOn);
  expect(screen.getByRole("link", { name: "Volver" })).toHaveAttribute("href", "/home/receipts?lang=es-MX");
});

it("uses the localized denial without rendering another resident's receipt", async () => {
  rpc.mockResolvedValue({ data: null, error: { code: "P0002", message: "RECEIPT_NOT_FOUND" } });
  await open("receipt-history", "es-MX");
  expect(screen.getByRole("main")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByText("Recibo no disponible")).toBeVisible();
  expect(screen.queryByText("PAY-FORMER")).not.toBeInTheDocument();
});

it.each([
  { locale: "en-US", label: "Back", href: "/home" },
  { locale: "es-MX", label: "Volver", href: "/home?lang=es-MX" },
])("returns to the same resident home after opening a recent receipt in $locale", async ({ locale, label, href }) => {
  rpc.mockResolvedValue({ data: { ...receipt, status: "succeeded" }, error: null });
  await open("resident-home", locale);
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_payment_receipt", { p_document_id: documentId });
  expect(screen.getByRole("link", { name: label })).toHaveAttribute("href", href);
});
