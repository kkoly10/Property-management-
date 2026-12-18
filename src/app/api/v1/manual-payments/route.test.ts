import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const { getUser, rpc, getContext } = vi.hoisted(() => ({ getUser: vi.fn(), rpc: vi.fn(), getContext: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, rpc }) }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: getContext }));

const id = (number: number) => `90000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const operation = id(4);
const actor = id(5);
const receipt = { paymentId: id(6), publicReference: "PAY-EXACT", receiptDocumentId: id(7), reconciliationStatus: "unreconciled" };
const payload = { organizationId: id(1), tenancyId: id(2), source: "check", amountMinor: 2500,
  currencyCode: "USD", receivedAt: "2026-12-09T12:00:00Z", reason: "Fixture check",
  allocations: [{ chargeId: id(3), amountMinor: 2500 }] };

function request(reviewedActor?: string, key: string | null = operation) {
  return new Request("https://app.example.invalid/api/v1/manual-payments", { method: "POST",
    headers: { "content-type": "application/json", ...(key === null ? {} : { "idempotency-key": key }),
      ...(reviewedActor === undefined ? {} : { "x-crecy-expected-actor-id": reviewedActor }) }, body: JSON.stringify(payload) });
}
const active = (organizationId: string) => ({ state: "active", active: { organizationId } });

beforeEach(() => {
  getUser.mockReset().mockResolvedValue({ data: { user: { id: actor } }, error: null });
  rpc.mockReset();
  getContext.mockReset();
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

it("continues to accept the existing explicit-organization caller without a review header", async () => {
  rpc.mockResolvedValue({ data: receipt, error: null });
  const response = await POST(request());
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual(receipt);
  expect(getContext).not.toHaveBeenCalled();
  expect(rpc).toHaveBeenCalledExactlyOnceWith("record_manual_payment", expect.objectContaining({
    p_organization_id: payload.organizationId, p_idempotency_key: operation,
  }));
});

it("retains automatic operation key generation for headerless callers", async () => {
  rpc.mockResolvedValue({ data: receipt, error: null });
  const response = await POST(request(undefined, null));
  expect(response.status).toBe(201);
  expect(getContext).not.toHaveBeenCalled();
  expect(rpc).toHaveBeenCalledExactlyOnceWith("record_manual_payment", expect.objectContaining({
    p_organization_id: payload.organizationId, p_idempotency_key: expect.stringMatching(/^[0-9a-f-]{36}$/),
  }));
});

it("rejects an invalid or different reviewed actor before resolving the workspace or posting", async () => {
  expect((await POST(request(""))).status).toBe(400);
  const changed = await POST(request(id(11)));
  expect(changed.status).toBe(409);
  expect(await changed.json()).toMatchObject({ code: "REVIEW_SCOPE_CHANGED" });
  expect(getContext).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();
});

it.each([null, "", "unreviewed-key"])("never generates a replacement reviewed key (%j)", async (key) => {
  expect((await POST(request(actor, key))).status).toBe(400);
  expect(getContext).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();
});

it.each(["unselected", "revoked"])("has no organization fallback for a %s review", async (state) => {
  getContext.mockResolvedValue({ state, active: null, organizations: [{ organizationId: payload.organizationId }] });
  expect((await POST(request(actor))).status).toBe(409);
  expect(rpc).not.toHaveBeenCalled();
});

it("treats scope lookup failure and command in progress as unconfirmed", async () => {
  getContext.mockResolvedValueOnce({ state: "error", active: null }).mockRejectedValueOnce(new Error("Workspace read unavailable"))
    .mockResolvedValueOnce(active(payload.organizationId));
  rpc.mockResolvedValue({ data: null, error: { code: "40001", message: "COMMAND_IN_PROGRESS" } });
  for (let attempt = 0; attempt < 2; attempt++) expect((await POST(request(actor))).status).toBe(502);
  expect(rpc).not.toHaveBeenCalled();
  const processing = await POST(request(actor));
  expect(processing.status).toBe(502);
  expect(await processing.json()).toEqual({ error: "The payment outcome could not be confirmed." });
  expect(rpc).toHaveBeenCalledTimes(1);
});

it("refuses a stale dual-workspace review, then passes the original scoped replay and receipt unchanged", async () => {
  const other = { organizationId: id(12) };
  getContext.mockResolvedValueOnce({ ...active(other.organizationId), organizations: [other, { organizationId: payload.organizationId }] })
    .mockResolvedValueOnce(active(payload.organizationId));
  rpc.mockResolvedValue({ data: receipt, error: null });
  const away = await POST(request(actor));
  expect(away.status).toBe(409);
  expect(rpc).not.toHaveBeenCalled();
  const restored = await POST(request(actor));
  expect(restored.status).toBe(201);
  expect(await restored.json()).toEqual(receipt);
  expect(rpc).toHaveBeenCalledExactlyOnceWith("record_manual_payment", {
    p_organization_id: payload.organizationId, p_tenancy_id: payload.tenancyId, p_source: payload.source,
    p_amount_minor: payload.amountMinor, p_currency_code: payload.currencyCode, p_received_at: payload.receivedAt,
    p_reason: payload.reason, p_evidence_document_id: null, p_allocations: payload.allocations,
    p_external_reference: null, p_idempotency_key: operation,
  });
});

it("explains a received time in the future instead of a generic rejection", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { code: "22007", message: "INVALID_RECEIVED_AT" } });
  const response = await POST(request());
  expect(response.status).toBe(422);
  expect(await response.json()).toEqual({ error: "The received date and time can't be in the future." });
});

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
