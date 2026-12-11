import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const { getUser, rpc } = vi.hoisted(() => ({ getUser: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, rpc }) }));

const id = (number: number) => `90000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const operation = id(4);
const payload = { organizationId: id(1), tenancyId: id(2), source: "check", amountMinor: 2500,
  currencyCode: "USD", receivedAt: "2026-12-09T12:00:00Z", reason: "Fixture check",
  allocations: [{ chargeId: id(3), amountMinor: 2500 }] };

function request() {
  return new Request("https://app.example.invalid/api/v1/manual-payments", { method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": operation }, body: JSON.stringify(payload) });
}

beforeEach(() => {
  getUser.mockReset().mockResolvedValue({ data: { user: { id: id(5) } }, error: null });
  rpc.mockReset();
});

it.each([null, { code: "PGRST000", message: "Could not connect" }, { code: "08006", message: "Connection lost" }])(
  "reports an unconfirmed result for an RPC response without a definitive domain rejection (%j)", async (error) => {
    rpc.mockResolvedValue({ data: null, error });
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "The payment outcome could not be confirmed." });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("record_manual_payment", expect.objectContaining({
      p_organization_id: payload.organizationId, p_tenancy_id: payload.tenancyId, p_idempotency_key: operation,
    }));
  },
);

it("preserves the existing confirmed validation failure and domain message", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { code: "23514", message: "PAYMENT_EVIDENCE_NOT_READY" } })
    .mockResolvedValueOnce({ data: null, error: { code: "23514", message: "ACCOUNTING_BOOK_NOT_OPEN" } });
  const evidence = await POST(request());
  expect(evidence.status).toBe(422);
  expect(await evidence.json()).toEqual({ error: "The selected evidence is unavailable or has not passed scanning." });
  const book = await POST(request());
  expect(book.status).toBe(422);
  expect(await book.json()).toEqual({ error: "The payment could not be recorded. No financial rows were committed." });
});
