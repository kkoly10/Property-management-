import { afterEach, beforeEach, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));

import { POST } from "./route";

const secret = "an-sms-relay-secret-for-tests";
const call = (body: unknown, auth = `Bearer ${secret}`) => POST(new Request("https://app.crecyos.com/api/internal/sms/inbound", {
  method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: JSON.stringify(body),
}));

beforeEach(() => vi.stubEnv("CRECY_SMS_RELAY_SECRET", secret));
afterEach(() => { vi.unstubAllEnvs(); rpc.mockReset(); });

it("refuses a caller without the relay secret", async () => {
  expect((await call({ from: "+15125550142", text: "STOP" }, "Bearer wrong-secret-value-here")).status).toBe(401);
  expect(rpc).not.toHaveBeenCalled();
});

it("records carrier opt-out and opt-in words and ignores everything else", async () => {
  rpc.mockResolvedValue({ data: { profiles: 1 }, error: null });
  expect(await (await call({ from: "+15125550142", text: "unsubscribe please" })).json()).toMatchObject({ handled: true, keyword: "STOP" });
  expect(rpc).toHaveBeenLastCalledWith("record_sms_keyword", { p_phone: "+15125550142", p_keyword: "STOP" });
  expect(await (await call({ from: "+15125550142", text: "Start" })).json()).toMatchObject({ handled: true, keyword: "START" });
  expect(await (await call({ from: "+15125550142", text: "thanks!" })).json()).toEqual({ handled: false });
  expect(rpc).toHaveBeenCalledTimes(2);
});

it("asks the relay to retry when an opt-out could not be saved", async () => {
  rpc.mockResolvedValue({ data: null, error: { message: "down" } });
  expect((await call({ from: "+15125550142", text: "STOP" })).status).toBe(503);
});
