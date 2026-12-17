import { beforeEach, expect, it, vi } from "vitest";
import { getPaymentDetail } from "./finance";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const paymentId = "10000000-0000-4000-8000-000000000002";
const correction = {
  correctionId: "10000000-0000-4000-8000-000000000003",
  correctionType: "metadata_correction",
  reason: "Review the synthetic check reference",
  paymentStatus: "succeeded",
  version: 2,
  correctiveJournalTransactionId: null,
  correctedAt: "2026-12-01T12:00:00Z",
};

function paymentDetail(item: Record<string, unknown>, source = "check") {
  rpc.mockImplementation(async (name: string) => ({
    data: name === "get_payment_detail"
      ? { paymentId, organizationId, currencyCode: "USD", source, corrections: [item] }
      : {},
    error: null,
  }));
  return getPaymentDetail(organizationId, paymentId);
}

beforeEach(() => rpc.mockReset());

it.each([
  { before: "CHECK-ORIGINAL", after: "CHECK-CORRECTED" },
  { before: "CHECK-ORIGINAL", after: null },
  { before: null, after: "CHECK-CORRECTED" },
])("keeps the audited reference values, including explicit null ($before to $after)", async (referenceChange) => {
  const { payment } = await paymentDetail({ ...correction, referenceChange: { ...referenceChange, privateAuditData: "omitted" } });
  expect(payment?.corrections).toEqual([{ ...correction, referenceChange }]);
  expect(rpc).toHaveBeenCalledWith("get_payment_detail", { p_organization_id: organizationId, p_payment_id: paymentId });
});

it.each([
  undefined,
  { after: null },
  { before: "CHECK-ORIGINAL" },
  { before: { secret: "never stringify objects as references" }, after: null },
  { before: "CHECK-UNCHANGED", after: "CHECK-UNCHANGED" },
])("preserves the existing timeline when complete changed values are unavailable (%j)", async (referenceChange) => {
  const { payment } = await paymentDetail({ ...correction, referenceChange });
  expect(payment?.corrections).toEqual([correction]);
});

it("leaves provider and other correction shapes unchanged", async () => {
  const referenceChange = { before: "CHECK-ORIGINAL", after: "CHECK-CORRECTED" };
  const provider = await paymentDetail({ ...correction, referenceChange }, "provider");
  const allocationCorrection = { ...correction, correctionType: "allocation_correction" };
  const manual = await paymentDetail({ ...allocationCorrection, referenceChange });
  expect(provider.payment?.corrections).toEqual([correction]);
  expect(manual.payment?.corrections).toEqual([allocationCorrection]);
});
