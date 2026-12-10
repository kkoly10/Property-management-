import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST as accept } from "./accept/route";
import { POST } from "./route";

const mock = vi.hoisted(() => ({
  rpc: vi.fn(),
  adminRpc: vi.fn(),
  createUser: vi.fn(),
  deleteUser: vi.fn(),
  generate: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "fixture-operator" } }, error: null }) },
    rpc: mock.rpc,
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: mock.adminRpc,
    auth: { admin: { createUser: mock.createUser, deleteUser: mock.deleteUser } },
  }),
}));
vi.mock("@/lib/auth/invitation-link", () => ({ generateInvitationAuthToken: mock.generate }));

const organizationId = "91000000-0000-4000-8000-000000000091";
const invitedId = "91000000-0000-4000-8000-000000000092";
const inviteId = "91000000-0000-4000-8000-000000000093";
const key = "91000000-0000-4000-8000-000000000094";
const recorded = { invitationId: inviteId, organizationId, status: "invited", version: 1 };

function workspace(canInviteStaff: boolean) {
  return {
    data: { organization: { organizationId, canInviteStaff }, staffSeatLimit: 5,
      staffSeatCount: canInviteStaff ? 1 : 5, invitations: [{ invitationId: inviteId, deliveryState: "sent" }] },
    error: null,
  };
}

function request() {
  return new Request("https://app.crecyos.com/api/v1/staff/invitations", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({ organizationId, email: "staff@example.invalid", roleCode: "read_only_auditor",
      propertyIds: [], mfaRequired: false, locale: "en-US" }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("STAFF_INVITATION_TOKEN_SECRET", "disposable-staff-invitation-route-fixture");
  mock.adminRpc.mockResolvedValue({ data: invitedId, error: null });
});
afterEach(() => vi.unstubAllEnvs());

it("rejects a fresh closed workspace invitation without provisioning an identity", async () => {
  mock.rpc.mockResolvedValue(workspace(false));
  mock.adminRpc.mockResolvedValue({ data: null, error: null });
  const response = await POST(request());
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ code: "STAFF_INVITATION_WORKSPACE_CLOSED" });
  expect(mock.rpc).toHaveBeenCalledTimes(1);
  expect(mock.createUser).not.toHaveBeenCalled();
  expect(mock.generate).not.toHaveBeenCalled();
});

it("returns the exact prior closed workspace receipt and delivery without generating a credential", async () => {
  mock.rpc.mockResolvedValueOnce(workspace(false)).mockResolvedValueOnce({ data: { ...recorded, idempotentReplay: true }, error: null });
  const response = await POST(request());
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ...recorded, idempotentReplay: true, workspaceClosed: true, deliveryState: "sent" });
  expect(mock.rpc).toHaveBeenLastCalledWith("invite_staff_member", expect.objectContaining({
    p_invited_user_id: invitedId, p_idempotency_key: key, p_organization_id: organizationId,
  }));
  expect(mock.rpc.mock.calls[1][1]).not.toHaveProperty("p_activation_token");
  expect(mock.adminRpc.mock.calls.map(([name]) => name)).toEqual(["resolve_auth_user_by_email"]);
  expect(mock.createUser).not.toHaveBeenCalled();
  expect(mock.generate).not.toHaveBeenCalled();
});

it("preserves the native denial for an existing identity and a fresh closed key", async () => {
  mock.rpc.mockResolvedValueOnce(workspace(false))
    .mockResolvedValueOnce({ data: null, error: { message: "STAFF_INVITATION_WORKSPACE_CLOSED" } });
  expect((await POST(request())).status).toBe(409);
  expect(mock.adminRpc).toHaveBeenCalledTimes(1);
  expect(mock.generate).not.toHaveBeenCalled();
});

it("keeps a recorded invitation intact when closure wins before the credential attachment", async () => {
  mock.rpc.mockResolvedValueOnce(workspace(true)).mockResolvedValueOnce({ data: recorded, error: null });
  mock.generate.mockResolvedValue({ ok: true, tokenHash: "synthetic_credential_hash" });
  mock.adminRpc.mockResolvedValueOnce({ data: invitedId, error: null })
    .mockResolvedValueOnce({ data: { attached: false, workspaceClosed: true }, error: null });
  const response = await POST(request());
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ...recorded, workspaceClosed: true });
  expect(mock.adminRpc.mock.calls.map(([name]) => name)).toEqual(["resolve_auth_user_by_email", "attach_invitation_auth_token"]);
  expect(mock.deleteUser).not.toHaveBeenCalled();
});

it("surfaces the final native denial when an intended recipient attempts a new acceptance", async () => {
  mock.rpc.mockResolvedValue({ data: null, error: { message: "STAFF_INVITATION_WORKSPACE_CLOSED" } });
  const response = await accept(new Request("https://app.crecyos.com/api/v1/staff/invitations/accept", {
    method: "POST", body: JSON.stringify({ token: "synthetic_closed_invitation_recipient_token_01" }),
  }));
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ code: "STAFF_INVITATION_WORKSPACE_CLOSED" });
  expect(mock.rpc).toHaveBeenCalledWith("accept_staff_invitation", { p_token_hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
});
