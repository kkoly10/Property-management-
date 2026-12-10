import { expect, it, vi } from "vitest";
import { getDashboardState } from "./dashboard";

const mock = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mock.rpc }) }));

it("keeps approval summaries but suppresses the legacy maintenance links during a rolling upgrade", async () => {
  mock.rpc.mockResolvedValue({ data: {
    domains: { owners: true, maintenance: true }, metrics: { pendingOwnerApprovals: 3 },
    attention: [{ kind: "owner_approval", href: "/app/maintenance/original-request" },
      { kind: "work_order", href: "/app/maintenance/other-request" }],
    activity: [{ resourceType: "owner_approval_request", href: "/app/maintenance/original-request" },
      { resourceType: "work_order", href: "/app/maintenance/other-request" }],
  }, error: null });
  const dashboard = await getDashboardState("fixture-org", { fromDate: "2026-11-01", toDate: "2026-12-01" });
  expect(dashboard.domains).toMatchObject({ owners: true, ownerApprovalQueue: false });
  expect(dashboard.metrics.pendingOwnerApprovals).toBe(3);
  expect(dashboard.attention.map(({ href }) => href)).toEqual([null, "/app/maintenance/other-request"]);
  expect(dashboard.activity.map(({ href }) => href)).toEqual([null, "/app/maintenance/other-request"]);
});
