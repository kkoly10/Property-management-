import { expect, it, vi } from "vitest";
import { POST } from "./route";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "operator" } }, error: null }) },
    rpc,
  }),
}));

it("returns a conflict when the workspace has closed the routine reopening path", async () => {
  const organizationId = "91000000-0000-4000-8000-000000000091";
  const maintenanceRequestId = "92000000-0000-4000-8000-000000000092";
  const operationId = "93000000-0000-4000-8000-000000000093";
  rpc.mockResolvedValue({ data: null, error: { message: "WORKSPACE_NEW_WORK_UNAVAILABLE" } });
  const response = await POST(new Request("https://app.crecyos.com/api/v1/work-orders", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": operationId },
    body: JSON.stringify({ organizationId, maintenanceRequestId, scope: "Replace the valve" }),
  }));
  expect(rpc).toHaveBeenCalledWith("create_and_assign_work_order", expect.objectContaining({
    p_organization_id: organizationId, p_maintenance_request_id: maintenanceRequestId, p_idempotency_key: operationId,
  }));
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "Reopening canceled maintenance is unavailable in a closed workspace." });
});
