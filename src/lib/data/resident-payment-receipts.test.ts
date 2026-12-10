import { beforeEach, expect, it, vi } from "vitest";
import { getResidentPaymentReceipts } from "./resident-payment-receipts";

const { config, rpc } = vi.hoisted(() => ({ config: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: config }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const paymentId = "10000000-0000-4000-8000-000000000001";
const receipt = {
  paymentId, receiptDocumentId: "10000000-0000-4000-8000-000000000002", publicReference: "PAY-SYNTHETIC",
  propertyName: "Example", unitCode: "101", amountMinor: 100, currencyCode: "USD",
  status: "returned", receivedAt: "2026-12-03T14:00:00.123456+00:00",
};

beforeEach(() => {
  rpc.mockReset();
  config.mockReset().mockReturnValue({ url: "https://fixture.example.invalid", publishableKey: "fixture" });
});

it("keeps an older returned receipt and projects only portal-safe fields", async () => {
  const payload = { items: [{ ...receipt, manualExternalReference: "not listed" }], nextId: null };
  rpc.mockResolvedValue({ data: payload, error: null });
  await expect(getResidentPaymentReceipts(paymentId)).resolves.toEqual({ mode: "ready", items: [receipt], nextId: null });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_resident_payment_receipt_page", { p_after_id: paymentId, p_limit: 20 });
});

it("offers an explicit reset for an inaccessible cursor", async () => {
  rpc.mockResolvedValue({ data: null, error: { code: "22023", message: "INVALID_RESIDENT_RECEIPT_CURSOR" } });
  await expect(getResidentPaymentReceipts(paymentId)).resolves.toEqual({ mode: "cursorUnavailable" });
});

it("reports a connected failure without revealing demo or unrelated receipts", async () => {
  rpc.mockRejectedValue(new Error("Unavailable"));
  await expect(getResidentPaymentReceipts(null)).resolves.toEqual({ mode: "unavailable" });
});

it("uses the existing demo receipt and omits the failed preview attempt", async () => {
  config.mockReturnValue(null);
  const page = await getResidentPaymentReceipts(null);
  expect(page).toMatchObject({ mode: "setup", items: [{ receiptDocumentId: "60000000-0000-4000-8000-000000000006" }], nextId: null });
  await expect(getResidentPaymentReceipts(paymentId)).resolves.toEqual({ mode: "cursorUnavailable" });
  expect(rpc).not.toHaveBeenCalled();
});
