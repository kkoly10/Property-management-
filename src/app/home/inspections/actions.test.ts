import { beforeEach, expect, it, vi } from "vitest";
import { respondToInspection } from "./actions";

const { getUser, rpc, revalidatePath } = vi.hoisted(() => ({ getUser: vi.fn(), rpc: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, rpc }) }));

const actorId = "10000000-0000-4000-8000-000000000001";
const deliveryId = "20000000-0000-4000-8000-000000000002";
const operationId = "30000000-0000-4000-8000-000000000003";
const receipt = { deliveryId, decision: "disagreed", comment: "Latch was loose.", respondedAt: "2026-12-13T12:03:57.123456+00:00" };

function attempt(decision = "disagreed", comment = " Latch was loose.  ") {
  const form = new FormData();
  for (const [name, value] of Object.entries({ expectedActorId: actorId, deliveryId, operationId, decision, comment })) {
    form.set(name, value);
  }
  return form;
}

beforeEach(() => {
  vi.resetAllMocks();
  getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
});

it("confirms only the exact recipient readback after the existing command or its exact replay", async () => {
  rpc.mockImplementation(async (name) => ({ data: name === "get_my_condition_inspection" ? receipt : null, error: null }));
  const form = attempt();
  expect(await respondToInspection(form)).toEqual({ status: "success", receipt });
  expect(await respondToInspection(form)).toEqual({ status: "success", receipt });
  const command = ["respond_to_condition_inspection", { p_delivery_id: deliveryId, p_decision: "disagreed",
    p_comment: "Latch was loose.", p_operation_id: operationId }];
  const readback = ["get_my_condition_inspection", { p_delivery_id: deliveryId }];
  expect(rpc.mock.calls).toEqual([command, readback, command, readback]);
  expect(revalidatePath).toHaveBeenCalledWith("/home/inspections");
});

it("canonicalizes multipart line endings before writing and checking the readback", async () => {
  const multiline = { ...receipt, comment: "Latch was loose.\nDoor would not close." };
  rpc.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce({ data: multiline, error: null });
  expect(await respondToInspection(attempt("disagreed", " Latch was loose.\r\nDoor would not close. ")))
    .toEqual({ status: "success", receipt: multiline });
  expect(rpc).toHaveBeenCalledWith("respond_to_condition_inspection", expect.objectContaining({ p_comment: multiline.comment }));
});

it("allows an explicit acknowledgment with no optional comment, but requires a disagreement comment", async () => {
  expect(await respondToInspection(attempt("disagreed", " "))).toMatchObject({ status: "error", reason: "invalidResponse" });
  expect(getUser).not.toHaveBeenCalled();
  const acknowledged = { ...receipt, decision: "acknowledged", comment: null };
  rpc.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce({ data: acknowledged, error: null });
  expect(await respondToInspection(attempt("acknowledged", " "))).toEqual({ status: "success", receipt: acknowledged });
  expect(rpc).toHaveBeenCalledWith("respond_to_condition_inspection", expect.objectContaining({
    p_decision: "acknowledged", p_comment: "",
  }));
});

it("fails closed when the actor changes or the intended delivery is unavailable or answered", async () => {
  getUser.mockResolvedValueOnce({ data: { user: { id: operationId } }, error: null });
  expect(await respondToInspection(attempt())).toMatchObject({ status: "blocked", reason: "accountChanged", message: expect.stringContaining("account changed") });
  expect(rpc).not.toHaveBeenCalled();

  rpc.mockResolvedValueOnce({ data: null, error: { code: "P0002", message: "INSPECTION_NOT_FOUND" } })
    .mockResolvedValueOnce({ data: null, error: { code: "23505", message: "INSPECTION_ALREADY_ANSWERED" } });
  expect(await respondToInspection(attempt())).toMatchObject({ status: "blocked", reason: "deliveryUnavailable", message: expect.stringContaining("unavailable") });
  expect(await respondToInspection(attempt())).toMatchObject({ status: "blocked", reason: "alreadyAnswered", message: expect.stringContaining("already recorded") });
  expect(rpc.mock.calls.map(([name]) => name)).toEqual(["respond_to_condition_inspection", "respond_to_condition_inspection"]);
  expect(revalidatePath).not.toHaveBeenCalled();
});

it.each([
  null,
  { ...receipt, deliveryId: operationId },
  { ...receipt, decision: "acknowledged" },
  { ...receipt, comment: "Another answer" },
  { ...receipt, respondedAt: null },
])("holds the attempt unconfirmed for missing or mismatched readback %j", async (readback) => {
  rpc.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce({ data: readback, error: null });
  expect(await respondToInspection(attempt())).toEqual({ status: "uncertain" });
  expect(revalidatePath).not.toHaveBeenCalled();
});

it("keeps an unknown command or readback transport outcome unconfirmed", async () => {
  rpc.mockRejectedValueOnce(new TypeError("Disconnected"));
  expect(await respondToInspection(attempt())).toEqual({ status: "uncertain" });
  rpc.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce({ data: null, error: { code: "" } });
  expect(await respondToInspection(attempt())).toEqual({ status: "uncertain" });
  expect(revalidatePath).not.toHaveBeenCalled();
});
