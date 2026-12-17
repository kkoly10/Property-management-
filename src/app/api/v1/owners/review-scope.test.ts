import { beforeEach, expect, it, vi } from "vitest";
import { ownerReviewActorHeader } from "@/app/app/owners/review-actor-header";
import { POST as addInterest } from "../ownership-interests/route";
import { POST as addOwner } from "./route";

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), workspace: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser }, rpc: mocks.rpc }) }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: mocks.workspace }));

const id = (n: number) => `a1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const actorId = id(1), organizationId = id(2), propertyId = id(3), ownerId = id(4);
const origin = "https://app.crecyos.com";
const idempotencyKey = "fixture-ownership-retry";
const owner = { organizationId, displayName: "Fixture owner", entityType: "person" };
const interest = { organizationId, propertyId, ownerEntityId: ownerId, ownershipFraction: 0.6125,
  effectiveFrom: "2026-01-02", effectiveTo: "2026-11-02" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  mocks.workspace.mockResolvedValue(organizationId);
  mocks.rpc.mockResolvedValue({ data: { ownerEntityId: ownerId, ownershipInterestId: id(5) }, error: null });
});

const cases = [
  { path: "/api/v1/owners", post: addOwner, body: owner, rpc: "create_owner_entity", args: {
    p_display_name: owner.displayName, p_entity_type: owner.entityType, p_email: null, p_phone_e164: null,
  } },
  { path: "/api/v1/ownership-interests", post: addInterest, body: interest, rpc: "create_ownership_interest", args: {
    p_property_id: propertyId, p_owner_entity_id: ownerId, p_ownership_fraction: 0.6125,
    p_effective_from: interest.effectiveFrom, p_effective_to: interest.effectiveTo,
  } },
];

function request(test: typeof cases[number], actor?: string, requestOrigin = origin) {
  return test.post(new Request(origin + test.path, { method: "POST", headers: {
    "content-type": "application/json", "idempotency-key": idempotencyKey, origin: requestOrigin,
    ...(actor !== undefined ? { [ownerReviewActorHeader]: actor } : {}),
  }, body: JSON.stringify(test.body) }));
}

it.each(cases)("rejects a stale actor or selected workspace before $rpc", async (test) => {
  const staleActor = await request(test, id(6));
  expect(staleActor.status).toBe(409);
  expect(await staleActor.json()).toMatchObject({ code: "REVIEW_SCOPE_CHANGED" });
  expect(mocks.workspace).not.toHaveBeenCalled();
  mocks.workspace.mockResolvedValueOnce(id(7)).mockResolvedValueOnce(null);
  expect((await request(test, actorId)).status).toBe(409);
  expect((await request(test, actorId)).status).toBe(409);
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it.each(cases)("accepts the existing call and forwards identical $rpc arguments for a verified review", async (test) => {
  expect((await request(test)).status).toBe(201);
  expect(mocks.workspace).not.toHaveBeenCalled();
  expect((await request(test, actorId)).status).toBe(201);
  const args = { ...test.args, p_organization_id: organizationId, p_idempotency_key: idempotencyKey };
  expect(mocks.rpc.mock.calls).toEqual([[test.rpc, args], [test.rpc, args]]);
});

it.each(cases)("retains authentication and origin checks before $rpc", async (test) => {
  expect((await request(test, "invalid")).status).toBe(400);
  expect((await request(test, actorId, "https://elsewhere.test")).status).toBe(403);
  mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
  expect((await request(test, actorId)).status).toBe(401);
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it.each(cases)("tells a bound $rpc client when the write outcome cannot be confirmed", async (test) => {
  mocks.rpc.mockResolvedValue({ data: null, error: { message: "transport interrupted" } });
  expect((await request(test, actorId)).status).toBe(503);
  expect((await request(test)).status).toBe(422);
});
