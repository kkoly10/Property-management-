import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), assurance: vi.fn(), active: vi.fn(), prepare: vi.fn(),
  configured: vi.fn(), account: vi.fn(), link: vi.fn(), complete: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: mocks.active }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.prepare,
  auth: { getUser: mocks.getUser, mfa: { getAuthenticatorAssuranceLevel: mocks.assurance } } }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: mocks.complete }) }));
vi.mock("@/lib/stripe/connect", () => ({ hasStripeConnectConfiguration: mocks.configured, getOrCreateStandardAccount: mocks.account,
  createStandardAccountOnboardingLink: mocks.link, StripeConnectConfigurationError: class extends Error {} }));

const uuid = (value: number) => `c3000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const actorId = uuid(1), organizationId = uuid(2), operatingEntityId = uuid(3);
const origin = "http://localhost:3227";
const host = `${origin}/settings/payments`;
const scoped = `${host}?workspace=${organizationId}&entity=${operatingEntityId}&lang=es-MX`;
const guided = { organizationId, operatingEntityId, expectedActorId: actorId,
  returnUrl: `${scoped}&stripe=return`, refreshUrl: `${scoped}&stripe=refresh` };
const request = (body: Record<string, string> = guided) => new Request(`${origin}/api/v1/payment-connections/stripe/onboarding-link`, {
  method: "POST", headers: { "content-type": "application/json", "idempotency-key": "guided-fixture-operation" }, body: JSON.stringify(body),
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", origin);
  mocks.getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  mocks.assurance.mockResolvedValue({ data: { currentLevel: "aal2" }, error: null });
  mocks.active.mockResolvedValue(organizationId);
  mocks.configured.mockReturnValue(true);
  mocks.prepare.mockResolvedValue({ data: { organizationId, operatingEntityId, entityDisplayName: "Exact entity", countryCode: "CA" }, error: null });
  mocks.account.mockResolvedValue({ providerAccountId: "acct_TestGuided", capabilities: {}, requirements: {}, chargesEnabled: false, payoutsEnabled: false });
  mocks.link.mockResolvedValue({ url: "https://connect.stripe.com/test-only", expiresAt: "2030-01-01T00:00:00.000Z" });
  mocks.complete.mockResolvedValue({ data: { providerConnectionId: uuid(5), url: "https://connect.stripe.com/test-only" }, error: null });
});
afterEach(() => vi.unstubAllEnvs());

it("prepares only the exact verified Stripe destination and preserves both callbacks", async () => {
  expect((await POST(request())).status).toBe(201);
  expect(mocks.prepare).toHaveBeenCalledExactlyOnceWith("prepare_stripe_onboarding_link", {
    p_organization_id: organizationId, p_operating_entity_id: operatingEntityId, p_return_url: guided.returnUrl,
    p_refresh_url: guided.refreshUrl, p_idempotency_key: "guided-fixture-operation",
  });
  expect(mocks.link).toHaveBeenCalledExactlyOnceWith({ providerAccountId: "acct_TestGuided", returnUrl: guided.returnUrl,
    refreshUrl: guided.refreshUrl, idempotencyKey: "guided-fixture-operation" });
  expect(mocks.complete).toHaveBeenCalledWith("complete_stripe_onboarding_link", expect.objectContaining({
    p_actor_user_id: actorId, p_actor_aal: "aal2", p_organization_id: organizationId, p_operating_entity_id: operatingEntityId,
  }));
});

it("refuses a stale actor, stale workspace, spoofed same-origin callback, or absent Stripe before preparing", async () => {
  expect((await POST(request({ ...guided, expectedActorId: uuid(4) }))).status).toBe(409);
  mocks.active.mockResolvedValueOnce(uuid(4));
  expect((await POST(request())).status).toBe(409);
  expect((await POST(request({ ...guided, returnUrl: guided.returnUrl.replace(operatingEntityId, uuid(4)) }))).status).toBe(400);
  expect((await POST(request({ ...guided, refreshUrl: `${scoped}&stripe=return` }))).status).toBe(400);
  mocks.configured.mockReturnValueOnce(false);
  expect((await POST(request())).status).toBe(503);
  expect(mocks.prepare).not.toHaveBeenCalled();
  expect(mocks.account).not.toHaveBeenCalled();
  expect(mocks.link).not.toHaveBeenCalled();
  expect(mocks.complete).not.toHaveBeenCalled();
});

it("still uses the existing MFA and canonical preparation guards", async () => {
  mocks.assurance.mockResolvedValueOnce({ data: { currentLevel: "aal1" }, error: null });
  expect((await POST(request())).status).toBe(403);
  mocks.prepare.mockResolvedValueOnce({ data: null, error: { message: "OPERATING_ENTITY_NOT_FOUND" } });
  expect((await POST(request())).status).toBe(404);
  expect(mocks.account).not.toHaveBeenCalled();
});

it("preserves the ordinary same-origin caller without an expected guided actor", async () => {
  expect((await POST(request({ organizationId, operatingEntityId, returnUrl: `${host}?stripe=return`,
    refreshUrl: `${host}?stripe=refresh` }))).status).toBe(201);
  expect(mocks.active).not.toHaveBeenCalled();
});
