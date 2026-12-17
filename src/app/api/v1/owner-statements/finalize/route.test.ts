import { beforeEach, expect, it, vi } from "vitest";
import { paymentReviewActorHeader } from "@/lib/validation/finance";
import { ownerPayableBelowRemittedCode } from "@/lib/validation/owner-statements";
import { POST } from "./route";

const { getUser, getOrganizationContext, rpc } = vi.hoisted(() => ({ getUser: vi.fn(), getOrganizationContext: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, rpc }) }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext }));
const uuid = (n: number) => `99100000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const input = { organizationId: uuid(1), accountingBookId: uuid(2), ownerEntityId: uuid(3), propertyId: uuid(4),
  periodStart: "2026-12-01", periodEnd: "2026-12-31", expectedCalculationHash: "f".repeat(64), correctionReason: "Include the posted expense" };
const key = uuid(5);
const actorId = uuid(6);
const receipt = { statementSnapshotId: uuid(7), statementSeriesId: uuid(8), versionNumber: 2,
  sha256Hex: input.expectedCalculationHash, currencyCode: "USD", netOwnerPositionMinor: 55000 };
const request = (reviewedActor?: string, idempotencyKey = key) => new Request("http://127.0.0.1:3000/api/v1/owner-statements/finalize",
  { method: "POST", body: JSON.stringify(input), headers: { "content-type": "application/json", "idempotency-key": idempotencyKey,
    ...(reviewedActor === undefined ? {} : { [paymentReviewActorHeader]: reviewedActor }) } });

beforeEach(() => {
  vi.resetAllMocks();
  getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  getOrganizationContext.mockResolvedValue({ state: "active", active: { organizationId: input.organizationId } });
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

it("binds an opted-in finalization to its verified actor, selected workspace and original key", async () => {
  const changedActor = await POST(request(uuid(9)));
  expect(changedActor.status).toBe(409);
  expect(await changedActor.json()).toMatchObject({ code: "REVIEW_SCOPE_CHANGED" });
  expect(getOrganizationContext).not.toHaveBeenCalled();

  const missingKey = await POST(request(actorId, ""));
  expect(missingKey.status).toBe(400);
  expect((await POST(request(actorId, "not-a-reviewed-key"))).status).toBe(400);
  getOrganizationContext.mockResolvedValueOnce({ state: "active", active: { organizationId: uuid(10) } });
  const changedWorkspace = await POST(request(actorId));
  expect(changedWorkspace.status).toBe(409);
  expect(await changedWorkspace.json()).toMatchObject({ code: "REVIEW_SCOPE_CHANGED" });
  getOrganizationContext.mockResolvedValueOnce({ state: "error" });
  expect((await POST(request(actorId))).status).toBe(502);
  expect(rpc).not.toHaveBeenCalled();

  rpc.mockResolvedValue({ data: receipt, error: null });
  const confirmed = await POST(request(actorId));
  expect(confirmed.status).toBe(201);
  expect(await confirmed.json()).toEqual(receipt);
  expect(rpc).toHaveBeenCalledExactlyOnceWith("finalize_owner_statement",
    expect.objectContaining({ p_organization_id: input.organizationId, p_idempotency_key: key,
      p_expected_calculation_hash: input.expectedCalculationHash, p_correction_reason: input.correctionReason }));
});

it("keeps headerless finalization on the explicit organization and legacy response contract", async () => {
  const legacyReceipt = { statementSnapshotId: uuid(7) };
  rpc.mockResolvedValue({ data: legacyReceipt, error: null });
  const response = await POST(request(undefined, "existing-client-key"));
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual(legacyReceipt);
  expect(getOrganizationContext).not.toHaveBeenCalled();
  expect(rpc).toHaveBeenCalledExactlyOnceWith("finalize_owner_statement",
    expect.objectContaining({ p_organization_id: input.organizationId, p_idempotency_key: "existing-client-key" }));
});

it("distinguishes uncertain transport, an in-progress command and mismatched acknowledgements from transactional refusals", async () => {
  rpc.mockRejectedValueOnce(new Error("connection closed"))
    .mockResolvedValueOnce({ data: null, error: { code: "40001", message: "COMMAND_IN_PROGRESS" } })
    .mockResolvedValueOnce({ data: null, error: { code: "08007", message: "TRANSACTION_RESOLUTION_UNKNOWN" } })
    .mockResolvedValueOnce({ data: { ...receipt, sha256Hex: "e".repeat(64) }, error: null })
    .mockResolvedValueOnce({ data: null, error: { code: "23514", message: ownerPayableBelowRemittedCode } });
  for (let response = 0; response < 4; response++) expect((await POST(request(actorId))).status).toBe(502);
  const refused = await POST(request(actorId));
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ code: ownerPayableBelowRemittedCode });
});
