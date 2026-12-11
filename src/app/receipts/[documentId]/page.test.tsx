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

async function open(from = "receipt-history") {
  return render(await ReceiptPage({ params: Promise.resolve({ documentId }), searchParams: Promise.resolve({ from }) }));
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
  expect(screen.getByText("partially refunded")).toHaveClass("text-warning");
  const adjustments = within(screen.getByRole("region", { name: "Posted payment adjustments" }));
  expect(adjustments.getByText("Refund")).toBeVisible();
  expect(adjustments.getByText("$2.00")).toBeVisible();
  expect(adjustments.getByText("Dec 3, 2026")).toHaveAttribute("datetime", refund.effectiveOn);
  expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute("href", "/home/receipts");
});

it("renders a posted bank return alongside earlier refund history with a truthful status", async () => {
  rpc.mockResolvedValue({ data: { ...receipt, status: "returned", allocations: [], postedAdjustments: [refund, bankReturn] }, error: null });
  await open();
  expect(screen.getByText("returned")).toHaveClass("text-warning");
  expect(screen.getByText("$10.00")).toBeVisible();
  expect(screen.queryByText("December rent")).not.toBeInTheDocument();
  const adjustments = within(screen.getByRole("region", { name: "Posted payment adjustments" }));
  expect(adjustments.getAllByRole("listitem")).toHaveLength(2);
  expect(adjustments.getByText("Bank return")).toBeVisible();
  expect(adjustments.getByText("Dec 4, 2026")).toHaveAttribute("datetime", bankReturn.effectiveOn);
  expect(adjustments.getByText("$8.00")).toBeVisible();
});

it.each([
  ["returned", "manual_payment_return", "Recorded external return"],
  ["reversed", "manual_payment_reversal", "Manual payment reversed"],
])("keeps the original manual receipt and shows its booked %s amount and date", async (status, kind, label) => {
  const adjustment = { kind, amountMinor: 1000, currencyCode: receipt.currencyCode, effectiveOn: "2026-12-05" };
  rpc.mockResolvedValue({ data: { ...receipt, source: "check", status, allocations: [], postedAdjustments: [adjustment] }, error: null });
  await open();

  expect(screen.getByText("PAY-FORMER")).toBeVisible();
  expect(screen.getByText(status)).toHaveClass("text-warning");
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
  expect(screen.getByText("succeeded")).toHaveClass("text-success");
  expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute("href", "/app/payments");
  expect(screen.queryByRole("region", { name: "Posted payment adjustments" })).not.toBeInTheDocument();
  prior.unmount();

  rpc.mockResolvedValueOnce({ data: null, error: { code: "P0002", message: "RECEIPT_NOT_FOUND" } });
  await open();
  expect(screen.getByText("Receipt unavailable")).toBeVisible();
  expect(screen.queryByText("PAY-FORMER")).not.toBeInTheDocument();
});
