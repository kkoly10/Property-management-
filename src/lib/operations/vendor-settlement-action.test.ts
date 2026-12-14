import { beforeEach, expect, it, vi } from "vitest";
import { updateVendorSettlement } from "./vendor-settlement-action";

const { getUser, rpc, active, detail, revalidatePath } = vi.hoisted(() => ({
  getUser: vi.fn(), rpc: vi.fn(), active: vi.fn(), detail: vi.fn(), revalidatePath: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, rpc }) }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: active }));
vi.mock("@/lib/data/maintenance", () => ({ getOperatorWorkOrderDetail: detail }));
const uuid = (n: number) => `99100000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { organizationId: uuid(1), workOrderId: uuid(2), requestId: uuid(3), expectedActorId: uuid(4), operationId: uuid(5) };
const settlementId = uuid(6);
const record = { action: "record", settledOn: "2026-12-01", method: "check", reference: "EXTERNAL-ONE" };
const reverse = { action: "reverse", settlementId, reason: "Synthetic external check voided." };
const detailResult = { mode: "ready", item: { maintenanceRequestId: scope.requestId, organizationId: scope.organizationId,
  workOrder: { workOrderId: scope.workOrderId } } };

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries({ ...scope, ...fields })) data.set(name, value);
  return data;
}

beforeEach(() => {
  vi.resetAllMocks();
  getUser.mockResolvedValue({ data: { user: { id: scope.expectedActorId } }, error: null });
  active.mockResolvedValue(scope.organizationId);
  detail.mockResolvedValue(detailResult);
});

it.each([record, reverse])("returns the validated canonical $action receipt from the existing command", async (data) => {
  rpc.mockResolvedValueOnce({ data: settlementId, error: null });
  expect(await updateVendorSettlement(form(data))).toEqual({ status: "confirmed", receipt: { ...scope, action: data.action, settlementId } });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("record_work_order_vendor_settlement", {
    p_organization_id: scope.organizationId, p_work_order_id: scope.workOrderId, p_operation_id: scope.operationId,
    p_settled_on: data === record ? record.settledOn : null, p_method: data === record ? record.method : null,
    p_reference: data === record ? record.reference : null, p_reverse_id: data === reverse ? settlementId : null,
    p_reversal_reason: data === reverse ? reverse.reason : null,
  });
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith(`/app/maintenance/${scope.requestId}`);
});

it("rejects a changed actor, selected workspace or work order before any financial command", async () => {
  expect(await updateVendorSettlement(form({ ...record, expectedActorId: uuid(7) }))).toMatchObject({ status: "rejected" });
  expect(await updateVendorSettlement(form({ ...record, organizationId: uuid(8) }))).toMatchObject({ status: "rejected" });
  expect(await updateVendorSettlement(form({ ...record, workOrderId: uuid(9) }))).toMatchObject({ status: "rejected" });
  expect(rpc).not.toHaveBeenCalled();
});

it("distinguishes known MFA/book refusals from interrupted or mismatched results", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { message: "MFA_REQUIRED" } })
    .mockResolvedValueOnce({ data: null, error: { message: "ACCOUNTING_BOOK_NOT_OPEN" } })
    .mockResolvedValueOnce({ data: uuid(8), error: null })
    .mockResolvedValueOnce({ data: null, error: { message: "unknown transport error" } });
  expect(await updateVendorSettlement(form(reverse))).toEqual({ status: "rejected", message: "Verify with MFA before updating the settlement." });
  expect(await updateVendorSettlement(form(reverse))).toMatchObject({ status: "rejected" });
  expect(await updateVendorSettlement(form(reverse))).toEqual({ status: "unconfirmed" });
  expect(await updateVendorSettlement(form(reverse))).toEqual({ status: "unconfirmed" });
  expect(revalidatePath).not.toHaveBeenCalled();
});
