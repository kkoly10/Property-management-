import { beforeEach, describe, expect, it, vi } from "vitest";
import { maintenanceCreationRejectedHeader, maintenanceExpectedActorHeader } from "@/lib/api/maintenance-create-contract";
import { POST as createVendor } from "../vendors/route";
import { POST as createWorkOrder } from "./route";

const { getUser, getActiveOrganizationId, rpc } = vi.hoisted(() => ({
  getUser: vi.fn(), getActiveOrganizationId: vi.fn(), rpc: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, rpc }) }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId }));

const exactKey = "a0000000-0000-4000-8000-000000000001";
const organizationId = "a0000000-0000-4000-8000-000000000002";
const actorId = "a0000000-0000-4000-8000-000000000003";
const wrongScopeId = "a0000000-0000-4000-8000-000000000004";
const maintenanceRequestId = "a0000000-0000-4000-8000-000000000005";

const routes = [
  { path: "work-orders", submit: createWorkOrder, command: "create_and_assign_work_order", scopeError: "PROPERTY_SCOPE_DENIED",
    body: { organizationId, maintenanceRequestId, scope: "Replace a faulty latch" } },
  { path: "vendors", submit: createVendor, command: "create_vendor", scopeError: "ORGANIZATION_SCOPE_DENIED",
    body: { organizationId, displayName: "Northside Plumbing" } },
];

beforeEach(() => {
  vi.resetAllMocks();
  getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  getActiveOrganizationId.mockResolvedValue(organizationId);
});

it("returns a conflict when the workspace has closed the routine reopening path", async () => {
  rpc.mockResolvedValue({ data: null, error: { message: "WORKSPACE_NEW_WORK_UNAVAILABLE" } });
  const response = await createWorkOrder(new Request("https://app.crecyos.com/api/v1/work-orders", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": exactKey },
    body: JSON.stringify({ organizationId, maintenanceRequestId, scope: "Replace the valve" }),
  }));
  expect(rpc).toHaveBeenCalledWith("create_and_assign_work_order", expect.objectContaining({
    p_organization_id: organizationId, p_maintenance_request_id: maintenanceRequestId, p_idempotency_key: exactKey,
  }));
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "Reopening canceled maintenance is unavailable in a closed workspace." });
});

describe.each(routes)("maintenance creation context for $path", ({ path, submit, command, scopeError, body }) => {
  function post(expectedActorId?: string) {
    return submit(new Request(`https://app.crecyos.com/api/v1/${path}`, {
      method: "POST", body: JSON.stringify(body), headers: {
        "content-type": "application/json", "idempotency-key": exactKey,
        ...(expectedActorId ? { [maintenanceExpectedActorHeader]: expectedActorId } : {}),
      },
    }));
  }

  it("uses the authenticated account and selected workspace before entering the writer", async () => {
    const otherActor = await post(wrongScopeId);
    expect(otherActor.status).toBe(409);
    expect(otherActor.headers.get(maintenanceCreationRejectedHeader)).toBe("true");
    expect(getActiveOrganizationId).not.toHaveBeenCalled();

    getActiveOrganizationId.mockResolvedValueOnce(wrongScopeId);
    const otherWorkspace = await post(actorId);
    expect(otherWorkspace.status).toBe(409);
    expect(otherWorkspace.headers.get(maintenanceCreationRejectedHeader)).toBe("true");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("keeps the exact canonical RPC key and the preexisting request shape", async () => {
    const receipt = { exact: "command result" };
    rpc.mockResolvedValue({ data: receipt, error: null });
    const current = await post(actorId);
    expect(current.status).toBe(201);
    expect(await current.json()).toEqual(receipt);
    expect(rpc).toHaveBeenNthCalledWith(1, command, expect.objectContaining({ p_organization_id: organizationId, p_idempotency_key: exactKey }));

    const legacy = await post();
    expect(legacy.status).toBe(201);
    expect(await legacy.json()).toEqual(receipt);
    expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
    expect(getActiveOrganizationId).toHaveBeenCalledOnce();
  });

  it("only marks a known refusal as definite", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: scopeError } });
    const denied = await post(actorId);
    expect(denied.status).toBe(403);
    expect(denied.headers.get(maintenanceCreationRejectedHeader)).toBe("true");

    rpc.mockResolvedValueOnce({ data: null, error: { message: "The database response was interrupted." } });
    const unknown = await post(actorId);
    expect(unknown.status).toBe(422);
    expect(unknown.headers.get(maintenanceCreationRejectedHeader)).toBeNull();
  });
});
