import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: mocks.getUser }, rpc: mocks.rpc }),
}));

const conversationId = "a1000000-0000-4000-8000-000000000001";
const otherActor = "a1000000-0000-4000-8000-000000000004";
const messageId = "a1000000-0000-4000-8000-000000000002";
const key = "a1000000-0000-4000-8000-000000000003";
const bodyText = "A note for the property manager.";
const receipt = { conversationId, messageId, bodyText, sentAt: "2026-12-10T20:00:01+00:00", conversationVersion: 2 };

function send(message: string) {
  return POST(new Request(`http://localhost/api/v1/conversations/${conversationId}/messages`, {
    method: "POST", headers: { "idempotency-key": key, "content-type": "application/json" },
    body: JSON.stringify({ bodyText: message }),
  }), { params: Promise.resolve({ conversationId }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: otherActor } }, error: null });
  mocks.rpc.mockResolvedValue({ data: receipt, error: null });
});

it("retains the canonical send and exact receipt shape", async () => {
  const result = await send(` ${bodyText} `);
  expect(result.status).toBe(201);
  expect(await result.json()).toEqual(receipt);
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("send_conversation_message", {
    p_conversation_id: conversationId, p_body_text: bodyText, p_idempotency_key: key,
  });
});

it.each([
  [{ code: "P0002", message: "resource unavailable" }, 404, "CONVERSATION_NOT_FOUND"],
  [{ code: "23514", message: "CONVERSATION_NOT_OPEN" }, 409, "CONVERSATION_NOT_OPEN"],
  [{ code: "23505", message: "IDEMPOTENCY_CONFLICT" }, 409, "IDEMPOTENCY_CONFLICT"],
  [{ code: "42501", message: "CONVERSATION_SCOPE_DENIED" }, 403, "CONVERSATION_SCOPE_DENIED"],
] as const)("exports a stable rejection code without changing the write for %o", async (rpcError, status, code) => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: rpcError });
  const result = await send(bodyText);
  expect(result.status).toBe(status);
  expect(await result.json()).toMatchObject({ code, error: expect.any(String) });
});

it("keeps a serialization interruption unconfirmed and hides raw backend text", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "40001", message: "COMMAND_IN_PROGRESS" } });
  const result = await send(bodyText);
  expect(result.status).toBe(422);
  expect(await result.json()).toEqual({ error: "The message could not be sent." });
});
