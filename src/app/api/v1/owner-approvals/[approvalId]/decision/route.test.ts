import { beforeEach, expect, it, vi } from "vitest";
import {
  ownerApprovalExpectedActorHeader, ownerApprovalOperationReceiptHeader, ownerApprovalRejectionHeader,
} from "@/lib/validation/owner-approval-recovery";
import { POST } from "./route";

const { getUser, rpc } = vi.hoisted(() => ({ getUser: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, rpc }) }));

const approvalId = "d0000000-0000-4000-8000-000000000001";
const workOrderId = "d1000000-0000-4000-8000-000000000001";
const actorId = "d2000000-0000-4000-8000-000000000001";
const otherActor = "d2000000-0000-4000-8000-000000000002";
const key = "d3000000-0000-4000-8000-000000000001";
const decision = { decision: "approved", reason: "Reviewed.", expectedVersion: 9 };
const receipt = {
  approvalRequestId: approvalId, approvalRequestVersion: 10, approvalRequestStatus: "approved", decision: "approved",
  workOrderId, workOrderStatus: "assigned", workOrderApprovalStatus: "pending", workOrderVersion: 3,
};

function submit(expectedActorId?: string, operationKey = key) {
  const request = new Request(`http://127.0.0.1/api/v1/owner-approvals/${approvalId}/decision`, {
    method: "POST",
    headers: {
      "content-type": "application/json", "idempotency-key": operationKey,
      ...(expectedActorId ? { [ownerApprovalExpectedActorHeader]: expectedActorId } : {}),
    },
    body: JSON.stringify(decision),
  });
  return POST(request, { params: Promise.resolve({ approvalId }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  rpc.mockResolvedValue({ data: receipt, error: null });
});

it("preserves the canonical legacy JSON and accepts the established non-UUID key without an actor marker", async () => {
  const response = await submit(undefined, "existing-owner-approval-key");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(receipt);
  expect(response.headers.get(ownerApprovalOperationReceiptHeader)).toBeNull();
  expect(rpc).toHaveBeenCalledExactlyOnceWith("respond_to_owner_approval", {
    p_approval_request_id: approvalId, p_decision: "approved", p_reason: "Reviewed.",
    p_expected_version: 9, p_idempotency_key: "existing-owner-approval-key",
  });
});

it("echoes the exact operation only with the independently verified actor and complete receipt", async () => {
  const response = await submit(actorId);
  expect(response.status).toBe(200);
  expect(response.headers.get(ownerApprovalOperationReceiptHeader)).toBe(key);
  expect(await response.json()).toEqual(receipt);
  expect(getUser).toHaveBeenCalledExactlyOnceWith();
  expect(rpc).toHaveBeenCalledExactlyOnceWith("respond_to_owner_approval", {
    p_approval_request_id: approvalId, p_decision: "approved", p_reason: "Reviewed.",
    p_expected_version: 9, p_idempotency_key: key,
  });
});

it("rejects an account change before calling the decision command", async () => {
  const response = await submit(otherActor);
  expect(response.status).toBe(409);
  expect(response.headers.get(ownerApprovalRejectionHeader)).toBe("true");
  expect(getUser).toHaveBeenCalledExactlyOnceWith();
  expect(rpc).not.toHaveBeenCalled();
});

it.each(["MFA_STEP_UP_REQUIRED", "VERSION_CONFLICT", "OWNER_APPROVAL_SCOPE_DENIED"])(
  "marks the exact %s native refusal as definitive", async (message) => {
    rpc.mockResolvedValueOnce({ data: null, error: { message } });
    const response = await submit(actorId);
    expect(response.headers.get(ownerApprovalRejectionHeader)).toBe("true");
    expect(response.headers.get(ownerApprovalOperationReceiptHeader)).toBeNull();
  },
);

it.each([
  { data: { ...receipt, approvalRequestVersion: 9 }, error: null },
  { data: null, error: { message: "COMMAND_IN_PROGRESS" } },
  { data: null, error: { message: "IDEMPOTENCY_CONFLICT" } },
  { data: null, error: { message: "Unknown transport failure" } },
])("does not treat an unproven command outcome as a refusal or receipt", async (result) => {
  rpc.mockResolvedValueOnce(result);
  const response = await submit(actorId);
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(response.headers.get(ownerApprovalRejectionHeader)).toBeNull();
  expect(response.headers.get(ownerApprovalOperationReceiptHeader)).toBeNull();
});
