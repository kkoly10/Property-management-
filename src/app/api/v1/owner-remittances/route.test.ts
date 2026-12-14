import { beforeEach, expect, it, vi } from "vitest";
import { ownerRemittanceActorHeader } from "@/lib/validation/owner-remittances";
import { POST } from "./route";

const { active, getUser, rpc } = vi.hoisted(() => ({ active: vi.fn(), getUser: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: active }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, rpc }) }));

const uuid = (suffix: number) => `99000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const actorId = uuid(1);
const organizationId = uuid(2);
const data = { organizationId, ownerEntityId: uuid(3), propertyId: uuid(4), amountMinor: 110000, currencyCode: "USD",
  paidOn: "2026-11-01", externalReference: "SYNTHETIC-ONE", evidenceDocumentId: uuid(5) };

function request(statementSnapshotId: string | null, reviewedActor?: string) {
  return new Request("http://127.0.0.1:3000/api/v1/owner-remittances", { method: "POST", body: JSON.stringify({ ...data, statementSnapshotId }),
    headers: { "content-type": "application/json", "idempotency-key": "request-fixture-one", ...(reviewedActor && { [ownerRemittanceActorHeader]: reviewedActor }) },
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  active.mockResolvedValue(organizationId);
});

it.each([null, uuid(6)])("returns the canonical receipt with its exact linked or unlinked statement %s", async (statementSnapshotId) => {
  const receipt = { remittanceId: uuid(7), publicReference: "REM-ORIGINAL", journalTransactionId: uuid(8), statementSnapshotId,
    amountMinor: data.amountMinor, currencyCode: data.currencyCode, paidOn: data.paidOn, availableOwnerPayableMinor: 0 };
  rpc.mockResolvedValueOnce({ data: receipt, error: null });
  const response = await POST(request(statementSnapshotId, statementSnapshotId ? actorId : undefined));
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual(receipt);
  expect(rpc).toHaveBeenCalledExactlyOnceWith("record_owner_remittance", {
    p_organization_id: data.organizationId, p_owner_entity_id: data.ownerEntityId, p_property_id: data.propertyId,
    p_statement_snapshot_id: statementSnapshotId, p_amount_minor: data.amountMinor, p_currency_code: data.currencyCode,
    p_paid_on: data.paidOn, p_external_reference: data.externalReference, p_evidence_document_id: data.evidenceDocumentId,
    p_idempotency_key: "request-fixture-one",
  });
  expect(active).toHaveBeenCalledTimes(statementSnapshotId ? 1 : 0);
});

it("refuses a reviewed actor or workspace change before calling the recording command", async () => {
  expect((await POST(request(uuid(6), uuid(9)))).status).toBe(409);
  active.mockResolvedValueOnce(uuid(10));
  expect((await POST(request(uuid(6), actorId))).status).toBe(409);
  expect(rpc).not.toHaveBeenCalled();
});

it("distinguishes known authority rejection from an unconfirmed command result", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { message: "OWNER_REMITTANCE_MFA_REQUIRED" } })
    .mockResolvedValueOnce({ data: null, error: { message: "COMMAND_IN_PROGRESS" } })
    .mockRejectedValueOnce(new Error("Synthetic response interrupted"));
  const rejected = await POST(request(uuid(6), actorId));
  expect(rejected.status).toBe(403);
  expect(await rejected.json()).toMatchObject({ code: "OWNER_REMITTANCE_REJECTED" });
  for (let i = 0; i < 2; i++) {
    const unconfirmed = await POST(request(uuid(6), actorId));
    expect(unconfirmed.status).toBe(503);
    expect(await unconfirmed.json()).toMatchObject({ code: "OWNER_REMITTANCE_UNCONFIRMED" });
  }
});
