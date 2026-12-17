import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), assurance: vi.fn(), selectedOrganization: vi.fn(), scope: vi.fn(), record: vi.fn(),
  retrieve: vi.fn(), createAccount: vi.fn(), createLink: vi.fn(),
}));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: mocks.selectedOrganization }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({
  auth: { getUser: mocks.getUser, mfa: { getAuthenticatorAssuranceLevel: mocks.assurance } }, rpc: mocks.scope,
}) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: mocks.record }) }));
vi.mock("stripe", () => ({ default: class {
  accounts = { retrieve: mocks.retrieve, create: mocks.createAccount };
  accountLinks = { create: mocks.createLink };
} }));

const uuid = (value: number) => `c1000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const actorId = uuid(1), organizationId = uuid(2), operatingEntityId = uuid(3), providerConnectionId = uuid(4);
const providerAccountId = "acct_TestVerified", revision = "512";
const input = { organizationId, operatingEntityId };
const snapshot = { id: providerAccountId, type: "standard", charges_enabled: true, payouts_enabled: true,
  capabilities: { card_payments: "active" }, external_accounts: { data: ["private-account-data"] } };
const result = { providerConnectionId, status: "enabled", chargesEnabled: true, payoutsEnabled: true, changed: true };
const request = (body: Record<string, string> = input) => new Request("http://localhost/api/v1/payment-connections/stripe/refresh", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_nonsecret_fixture");
  mocks.getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  mocks.assurance.mockResolvedValue({ data: { currentLevel: "aal2" }, error: null });
  mocks.selectedOrganization.mockResolvedValue(organizationId);
  mocks.scope.mockResolvedValue({ data: { providerConnectionId, providerAccountId, revision }, error: null });
  mocks.retrieve.mockResolvedValue(snapshot);
  mocks.record.mockResolvedValue({ data: result, error: null });
});
afterEach(() => vi.unstubAllEnvs());

it("retrieves the existing Standard account and records only its sanitized eligibility against the exact prior revision", async () => {
  const response = await POST(request());
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(result);
  expect(mocks.scope).toHaveBeenCalledExactlyOnceWith("get_stripe_connection_refresh_context", {
    p_organization_id: organizationId, p_operating_entity_id: operatingEntityId,
  });
  expect(mocks.retrieve).toHaveBeenCalledExactlyOnceWith(providerAccountId);
  expect(mocks.record).toHaveBeenCalledExactlyOnceWith("record_stripe_connection_refresh", {
    p_actor_user_id: actorId, p_actor_aal: "aal2", p_organization_id: organizationId,
    p_operating_entity_id: operatingEntityId, p_provider_connection_id: providerConnectionId, p_provider_account_id: providerAccountId,
    p_expected_revision: revision, p_capabilities: { card_payments: "active" },
    p_requirements: { currentlyDue: [], eventuallyDue: [], pastDue: [], pendingVerification: [], disabledReason: null },
    p_charges_enabled: true, p_payouts_enabled: true,
  });
  expect(mocks.createAccount).not.toHaveBeenCalled();
  expect(mocks.createLink).not.toHaveBeenCalled();
});

it("does not retrieve Stripe for AAL1, an inactive workspace, a missing connection or a supplied account ID", async () => {
  mocks.assurance.mockResolvedValueOnce({ data: { currentLevel: "aal1" } });
  expect((await POST(request())).status).toBe(403);
  mocks.selectedOrganization.mockResolvedValueOnce(uuid(5));
  expect((await POST(request())).status).toBe(403);
  mocks.scope.mockResolvedValueOnce({ data: null, error: { code: "P0002" } });
  expect((await POST(request())).status).toBe(404);
  expect((await POST(request({ ...input, providerAccountId }))).status).toBe(400);
  expect(mocks.retrieve).not.toHaveBeenCalled();
  expect(mocks.record).not.toHaveBeenCalled();
});

it("refuses guided refresh after an actor or workspace change or with Stripe unconfigured", async () => {
  const guided = { ...input, expectedActorId: actorId };
  expect((await POST(request({ ...guided, expectedActorId: uuid(6) }))).status).toBe(409);
  mocks.selectedOrganization.mockResolvedValueOnce(uuid(5));
  expect((await POST(request(guided))).status).toBe(409);
  vi.stubEnv("STRIPE_SECRET_KEY", "");
  expect((await POST(request(guided))).status).toBe(503);
  expect(mocks.scope).not.toHaveBeenCalled();
  expect(mocks.retrieve).not.toHaveBeenCalled();
  expect(mocks.record).not.toHaveBeenCalled();
});

it("uses the existing read-only provider retrieval for an explicit verified guided refresh", async () => {
  expect((await POST(request({ ...input, expectedActorId: actorId }))).status).toBe(200);
  expect(mocks.retrieve).toHaveBeenCalledExactlyOnceWith(providerAccountId);
  expect(mocks.createAccount).not.toHaveBeenCalled();
  expect(mocks.createLink).not.toHaveBeenCalled();
});

it("preserves state when Stripe returns another account or fails to retrieve this account", async () => {
  mocks.retrieve.mockResolvedValueOnce({ ...snapshot, id: "acct_Other" }).mockRejectedValueOnce(new Error("Stripe internal error"));
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "SERVICE_UNAVAILABLE", error: "Stripe status could not be refreshed. Try again." });
  }
  expect(mocks.record).not.toHaveBeenCalled();
});

it("reports stale concurrent state and staff revocation at persistence", async () => {
  mocks.record.mockResolvedValueOnce({ data: null, error: { code: "40001" } })
    .mockResolvedValueOnce({ data: null, error: { code: "42501" } });
  expect((await POST(request())).status).toBe(409);
  expect((await POST(request())).status).toBe(403);
});
