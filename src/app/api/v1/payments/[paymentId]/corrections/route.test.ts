import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const { activeOrganization, getUser, rpc } = vi.hoisted(() => ({ activeOrganization: vi.fn(), getUser: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: activeOrganization }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, rpc }) }));

const id = (number: number) => `90000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const paymentId = id(1);
const operation = id(2);
const actorId = id(3);
const organizationId = id(5);
const payload = { correctionType: "return", reason: "Bank returned the recorded external check.", expectedStatus: "succeeded", expectedVersion: 3 };

function submit(scope?: { expectedActorId?: string; organizationId?: string }) {
  const request = new Request(`https://app.example.invalid/api/v1/payments/${paymentId}/corrections`, { method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": operation }, body: JSON.stringify({ ...scope, ...payload }) });
  return POST(request, { params: Promise.resolve({ paymentId }) });
}

beforeEach(() => {
  getUser.mockReset().mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  activeOrganization.mockReset().mockResolvedValue(organizationId);
  rpc.mockReset();
});

it.each([null, { code: "PGRST000", message: "Could not connect" }, { code: "08006", message: "Connection lost" }])(
  "returns an unconfirmed outcome when the RPC cannot establish a receipt or rejection (%j)", async (error) => {
    rpc.mockResolvedValue({ data: null, error });
    const response = await submit();
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "The correction outcome could not be confirmed." });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("reverse_or_correct_payment", {
      p_payment_id: paymentId, p_correction_type: payload.correctionType, p_reason: payload.reason,
      p_expected_status: payload.expectedStatus, p_expected_version: payload.expectedVersion,
      p_replacement_allocations: null, p_metadata_correction: null, p_idempotency_key: operation,
    });
    expect(activeOrganization).not.toHaveBeenCalled();
  },
);

it("reports a thrown RPC transport error as unconfirmed", async () => {
  rpc.mockRejectedValue(new Error("Socket closed"));
  const response = await submit();
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({ error: "The correction outcome could not be confirmed." });
});

it("reports command in progress as unconfirmed before handling other SQL rejections", async () => {
  rpc.mockResolvedValue({ data: null, error: { code: "40001", message: "COMMAND_IN_PROGRESS" } });
  const response = await submit();
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({ error: "The correction outcome could not be confirmed." });
});

it.each([
  { expectedActorId: id(6), organizationId },
  { expectedActorId: actorId, organizationId: id(6) },
])("refuses a changed actor or workspace before reading or correcting the payment (%j)", async (claim) => {
  const response = await submit(claim);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "The signed-in account or workspace changed. Reopen this payment before continuing." });
  expect(rpc).not.toHaveBeenCalled();
});

it("requires both context fields for a newer correction caller", async () => {
  expect((await submit({ organizationId })).status).toBe(400);
  expect(rpc).not.toHaveBeenCalled();
});

it("binds the payment to the scoped claim and allows a same-scope replay after its status advances", async () => {
  const receipt = { paymentId, correctionType: "return", paymentStatus: "returned", version: 4,
    correctiveJournalTransactionId: id(4), correctedAt: "2026-12-11T12:00:00+00:00" };
  rpc.mockResolvedValueOnce({ data: { paymentId, organizationId: id(6) }, error: null })
    .mockResolvedValueOnce({ data: { paymentId, organizationId, status: "returned", version: 4, canCorrect: false }, error: null })
    .mockResolvedValueOnce({ data: receipt, error: null });

  const claim = { expectedActorId: actorId, organizationId };
  expect((await submit(claim)).status).toBe(404);
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_payment_detail", { p_organization_id: organizationId, p_payment_id: paymentId });
  const replay = await submit(claim);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toEqual(receipt);
  expect(rpc).toHaveBeenNthCalledWith(3, "reverse_or_correct_payment", expect.objectContaining({ p_payment_id: paymentId,
    p_expected_status: payload.expectedStatus, p_expected_version: payload.expectedVersion, p_idempotency_key: operation }));
});

it("preserves known property and state denials and completed receipt responses", async () => {
  const receipt = { paymentId, correctionType: "return", paymentStatus: "returned", version: 4,
    correctiveJournalTransactionId: id(4), correctedAt: "2026-12-11T12:00:00+00:00" };
  rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "PROPERTY_SCOPE_DENIED" } })
    .mockResolvedValueOnce({ data: null, error: { code: "40001", message: "PAYMENT_VERSION_CONFLICT" } })
    .mockResolvedValueOnce({ data: null, error: { code: "23514", message: "LEDGER_ACCOUNT_CONFLICT" } })
    .mockResolvedValueOnce({ data: receipt, error: null });

  const scope = await submit();
  expect(scope.status).toBe(403);
  expect(await scope.json()).toEqual({ error: "You do not have finance access for this property." });
  const version = await submit();
  expect(version.status).toBe(409);
  expect(await version.json()).toEqual({ error: "This payment changed after you opened it. Refresh before correcting it." });
  const rejected = await submit();
  expect(rejected.status).toBe(422);
  expect(await rejected.json()).toEqual({ error: "The correction could not be posted. No financial rows were committed." });
  const completed = await submit();
  expect(completed.status).toBe(200);
  expect(await completed.json()).toEqual(receipt);
});
