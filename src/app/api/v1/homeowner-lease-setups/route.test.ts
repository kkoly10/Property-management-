import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), getUser: vi.fn(), context: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc, auth: { getUser: mocks.getUser } }) }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
import { GET, POST } from "./route";
import { POST as activate } from "./activate/route";
import { activationFixture, leaseActor, leaseFixture, leaseOrg, leaseUnit } from "@/lib/validation/homeowner-lease.fixture";
import { leaseActivationActorHeader, leaseActivationReceiptHeader, leaseActivationRejectionHeader } from "@/lib/validation/homeowner-lease";
const setupId = leaseFixture().setupId;
const activationBody = { organizationId: leaseOrg, unitId: leaseUnit, setupId, expectedRevision: 4, openingConfirmed: true, agreementConfirmed: true };
const request = (body: unknown, extraHeaders: Record<string, string> = {}) => new Request("https://app.crecyos.com/api/v1/homeowner-lease-setups", { method: "POST", headers: { "content-type": "application/json", "idempotency-key": "90000000-0000-4000-8000-000000000009", ...extraHeaders }, body: JSON.stringify(body) });
beforeEach(() => { vi.clearAllMocks(); mocks.getUser.mockResolvedValue({ data: { user: { id: leaseActor } }, error: null });
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId: leaseOrg, customerPath: "self_managing" } }); mocks.rpc.mockResolvedValue({ data: leaseFixture(), error: null }); });
describe("homeowner saved-lease boundary", () => {
  it("reads only the explicit organization/unit with private no-store responses", async () => {
    const response = await GET(new Request(`https://app.crecyos.com/api/v1/homeowner-lease-setups?organizationId=${leaseOrg}&unitId=${leaseUnit}`));
    expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledWith("get_homeowner_lease_episode", { p_organization_id: leaseOrg, p_unit_id: leaseUnit, p_setup_id: null, p_application_id: null, p_new: false });
  });
  it("rejects conflicting episode selectors before dispatch", async () => {
    const response = await GET(new Request(`https://app.crecyos.com/api/v1/homeowner-lease-setups?organizationId=${leaseOrg}&unitId=${leaseUnit}&setupId=${setupId}&new=1`));
    expect(response.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("dispatches a professional application-bound setup to its exact SQL authority", async () => {
    mocks.context.mockResolvedValue({ state: "active", active: { organizationId: leaseOrg, customerPath: "property_manager" } });
    const url = `https://app.crecyos.com/api/v1/homeowner-lease-setups?organizationId=${leaseOrg}&unitId=${leaseUnit}&setupId=${setupId}`;
    expect((await GET(new Request(url))).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("get_homeowner_lease_episode", {
      p_organization_id: leaseOrg, p_unit_id: leaseUnit, p_setup_id: setupId, p_application_id: null, p_new: false,
    });
    expect((await POST(request({ organizationId: leaseOrg, unitId: leaseUnit, setupId, expectedRevision: 3, draft: leaseFixture().draft }))).status).toBe(200);
    expect(mocks.rpc).toHaveBeenLastCalledWith("save_homeowner_lease_episode", expect.objectContaining({ p_setup_id: setupId }));
    expect((await activate(request({ organizationId: leaseOrg, unitId: leaseUnit, setupId, expectedRevision: 4,
      openingConfirmed: true, agreementConfirmed: true }))).status).toBe(201);
    expect(mocks.rpc).toHaveBeenLastCalledWith("activate_homeowner_lease_episode", expect.objectContaining({ p_setup_id: setupId }));
  });
  it("does not write after the selected workspace changes", async () => {
    mocks.context.mockResolvedValue({ state: "active", active: { organizationId: "different", customerPath: "self_managing" } });
    expect((await POST(request({ organizationId: leaseOrg, unitId: leaseUnit, setupId, expectedRevision: 3, draft: leaseFixture().draft }))).status).toBe(409);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("requires authentication before draft reads", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    expect((await GET(new Request(`https://app.crecyos.com/api/v1/homeowner-lease-setups?organizationId=${leaseOrg}&unitId=${leaseUnit}`))).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("activation accepts saved revision and confirmations, never replacement financial payloads", async () => {
    expect((await activate(request({ ...activationBody, rentAmount: 1 }))).status).toBe(400); expect(mocks.rpc).not.toHaveBeenCalled();
    const result = { ...activationFixture(), extraLegacyField: "retained" };
    mocks.rpc.mockResolvedValue({ data: result, error: null });
    const legacy = await activate(request(activationBody));
    expect(legacy.status).toBe(201);
    expect(await legacy.json()).toEqual(result);
    expect(legacy.headers.get(leaseActivationReceiptHeader)).toBeNull();
    expect(mocks.rpc).toHaveBeenCalledWith("activate_homeowner_lease_episode", { p_organization_id: leaseOrg, p_unit_id: leaseUnit, p_setup_id: setupId, p_expected_revision: 4, p_opening_confirmed: true, p_agreement_confirmed: true });

    const scoped = await activate(request(activationBody, { [leaseActivationActorHeader]: leaseActor }));
    expect(scoped.status).toBe(201);
    expect(scoped.headers.get("cache-control")).toBe("private, no-store");
    expect(scoped.headers.get(leaseActivationReceiptHeader)).toBe(`${setupId}.4`);
    expect(await scoped.json()).toEqual(result);
  });
  it("refuses an activation from a tab bound to a different operator before any command", async () => {
    const response = await activate(request(activationBody, { [leaseActivationActorHeader]: leaseUnit }));
    expect(response.status).toBe(401);
    expect(response.headers.get(leaseActivationRejectionHeader)).toBe("true");
    expect(response.headers.get(leaseActivationReceiptHeader)).toBeNull();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("reports an invalid scoped command receipt as unconfirmed and marks only a definite rejection", async () => {
    const headers = { [leaseActivationActorHeader]: leaseActor };
    const invalidReceipt = await activate(request(activationBody, headers));
    expect(invalidReceipt.status).toBe(502);
    expect(invalidReceipt.headers.get(leaseActivationRejectionHeader)).toBeNull();
    expect(invalidReceipt.headers.get(leaseActivationReceiptHeader)).toBeNull();
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "P0002", message: "SETUP_REQUIRED" } });
    const rejected = await activate(request(activationBody, headers));
    expect(rejected.status).toBe(404);
    expect(rejected.headers.get(leaseActivationRejectionHeader)).toBe("true");
    expect(await rejected.json()).toEqual({ error: "Save this rental setup before activating it." });
  });
  it("keeps uncertain failures distinguishable from transactional refusals", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "08006", message: "connection lost" } });
    expect((await POST(request({ organizationId: leaseOrg, unitId: leaseUnit, setupId, expectedRevision: 3, draft: leaseFixture().draft }))).status).toBe(502);
  });
});
