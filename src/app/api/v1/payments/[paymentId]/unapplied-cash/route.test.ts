import { beforeEach, expect, it, vi } from "vitest";
import { cashApplicationActorHeader } from "@/lib/validation/finance";
import { POST } from "./route";

const { active, getUser, rpc } = vi.hoisted(() => ({ active: vi.fn(), getUser: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: active }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, rpc }) }));

const uuid = (n: number) => `99500000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const actorId = uuid(1);
const organizationId = uuid(2);
const paymentId = uuid(3);
const applicationJournalId = uuid(4);
const params = { params: Promise.resolve({ paymentId }) };
const operationKey = uuid(5);
const allocations = [{ chargeId: uuid(6), amountMinor: 1000 }];

function request(action: "apply" | "reverse", reviewedActor?: string) {
  const body = { organizationId, expectedVersion: 1, operationKey, reason: "Reviewed rent", action,
    ...(action === "apply" ? { allocations } : { applicationJournalId }) };
  return new Request(`http://127.0.0.1:3000/api/v1/payments/${paymentId}/unapplied-cash`, { method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...(reviewedActor && { [cashApplicationActorHeader]: reviewedActor }) } });
}

beforeEach(() => {
  vi.resetAllMocks();
  getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  active.mockResolvedValue(organizationId);
});

it.each(["apply", "reverse"] as const)("returns the exact authorized %s receipt via the existing command", async (action) => {
  const receipt = { paymentId, action, journalTransactionId: uuid(7), amountMinor: 1000, unappliedMinor: action === "apply" ? 0 : 1000, version: 2 };
  rpc.mockResolvedValueOnce({ data: receipt, error: null });
  const response = await POST(request(action, action === "apply" ? actorId : undefined), params);
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual(receipt);
  expect(rpc).toHaveBeenCalledExactlyOnceWith("transition_unapplied_rent_cash", {
    p_organization_id: organizationId, p_payment_id: paymentId, p_expected_version: 1, p_action: action,
    p_allocations: action === "apply" ? allocations : null, p_application_journal_id: action === "reverse" ? applicationJournalId : null,
    p_reason: "Reviewed rent", p_operation_key: operationKey,
  });
  expect(active).toHaveBeenCalledTimes(action === "apply" ? 1 : 0);
});

it("refuses a changed actor or workspace before sending the exact application", async () => {
  expect((await POST(request("apply", uuid(8)), params)).status).toBe(409);
  active.mockResolvedValueOnce(uuid(9));
  expect((await POST(request("apply", actorId), params)).status).toBe(409);
  expect(rpc).not.toHaveBeenCalled();
});

it("distinguishes known domain rejection from an unconfirmed outcome", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { message: "PAYMENT_CASH_SCOPE_DENIED" } })
    .mockResolvedValueOnce({ data: null, error: { code: "40001", message: "COMMAND_IN_PROGRESS" } })
    .mockResolvedValueOnce({ data: null, error: null }).mockRejectedValueOnce(new Error("transport interrupted"));
  const known = await POST(request("apply", actorId), params);
  expect(known.status).toBe(403);
  expect(await known.json()).toMatchObject({ code: "CASH_APPLICATION_REJECTED" });
  for (let i = 0; i < 3; i++) {
    const uncertain = await POST(request("apply", actorId), params);
    expect(uncertain.status).toBe(503);
    expect(await uncertain.json()).toMatchObject({ code: "CASH_APPLICATION_UNCONFIRMED" });
  }
});


it("returns a definitive refusal when the accounting book is not open", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { code: "23514", message: "ACCOUNTING_BOOK_NOT_OPEN" } });
  const response = await POST(request("apply", actorId), params);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ code: "CASH_APPLICATION_REJECTED",
    error: "The accounting book must be open to change this allocation." });
});
