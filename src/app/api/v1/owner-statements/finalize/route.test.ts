import { beforeEach, expect, it, vi } from "vitest";
import { ownerPayableBelowRemittedCode } from "@/lib/validation/owner-statements";
import { POST } from "./route";

const { getUser, rpc } = vi.hoisted(() => ({ getUser: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, rpc }) }));
const uuid = (n: number) => `99100000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const input = { organizationId: uuid(1), accountingBookId: uuid(2), ownerEntityId: uuid(3), propertyId: uuid(4),
  periodStart: "2026-12-01", periodEnd: "2026-12-31", expectedCalculationHash: "f".repeat(64), correctionReason: "Include the posted expense" };
const key = uuid(5);
const request = () => new Request("http://127.0.0.1:3000/api/v1/owner-statements/finalize", { method: "POST", body: JSON.stringify(input),
  headers: { "content-type": "application/json", "idempotency-key": key } });

beforeEach(() => {
  vi.resetAllMocks();
  getUser.mockResolvedValue({ data: { user: { id: uuid(6) } }, error: null });
});

it("reports the exact transactional payable refusal without exposing database details", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { code: "23514", message: ownerPayableBelowRemittedCode, details: "fixture internal detail" } });
  const response = await POST(request());
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ code: ownerPayableBelowRemittedCode,
    error: "Recorded remittances leave too little owner payable for this correction." });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("finalize_owner_statement", {
    p_organization_id: input.organizationId, p_accounting_book_id: input.accountingBookId, p_owner_entity_id: input.ownerEntityId,
    p_property_id: input.propertyId, p_period_start: input.periodStart, p_period_end: input.periodEnd,
    p_expected_calculation_hash: input.expectedCalculationHash, p_idempotency_key: key, p_correction_reason: input.correctionReason,
  });
});

it("keeps other constraint errors generic and scope refusals inaccessible", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { code: "23514", message: "OTHER_CONSTRAINT" } })
    .mockResolvedValueOnce({ data: null, error: { code: "42501", message: "OWNER_STATEMENT_SCOPE_DENIED" } });
  const general = await POST(request());
  expect(general.status).toBe(422);
  expect(await general.json()).toEqual({ error: "The owner statement could not be finalized." });
  const scope = await POST(request());
  expect(scope.status).toBe(403);
  expect(await scope.json()).toEqual({ error: "You need owner and finance management access for this property." });
});
