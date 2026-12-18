import { describe, expect, it, vi } from "vitest";
import { planBadge, readPlanBadge } from "./plan-badge";

const workspace = {
  country: "US", plan: "growth", status: "trialing", trialEndsAt: "2027-01-15T00:00:00Z", periodEndsAt: null,
  checkoutPending: false, pendingPlan: null, pendingInterval: null, hasSubscription: false, cancelAtPeriodEnd: false, portalAvailable: false,
} as const;
const owner = { organizationId: "10000000-0000-4000-8000-000000000001", displayName: "Maple", slug: "maple", roleCode: "org_owner" };

describe("the header plan badge", () => {
  it.each([
    ["trialing", "growth", "Growth trial", "success"],
    ["active", "starter", "Starter plan", "neutral"],
    ["active", "free", "Free plan", "neutral"],
    ["trial_ended", "growth", "Trial ended", "warning"],
    ["past_due", "pro", "Payment due", "warning"],
  ] as const)("names a %s %s subscription in words", (status, plan, label, tone) => {
    expect(planBadge({ ...workspace, status, plan })).toEqual({ label, tone });
  });

  it("reads the real subscription for an owner", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { ...workspace, status: "active", plan: "pro" }, error: null });
    await expect(readPlanBadge(owner, async () => ({ rpc }))).resolves.toEqual({ label: "Pro plan", tone: "neutral" });
    expect(rpc).toHaveBeenCalledWith("get_platform_billing_workspace", { p_organization_id: owner.organizationId });
  });

  it("shows nothing to staff who cannot see billing, without asking", async () => {
    const connect = vi.fn();
    await expect(readPlanBadge({ ...owner, roleCode: "property_manager" }, connect)).resolves.toBeNull();
    expect(connect).not.toHaveBeenCalled();
  });

  it.each([
    ["a denied read", async () => ({ rpc: vi.fn().mockResolvedValue({ data: null, error: { message: "BILLING_SCOPE_DENIED" } }) })],
    ["an unexpected shape", async () => ({ rpc: vi.fn().mockResolvedValue({ data: { plan: "enterprise" }, error: null }) })],
    ["a thrown error", async () => { throw new Error("offline"); }],
  ])("shows nothing after %s", async (_name, connect) => {
    await expect(readPlanBadge(owner, connect)).resolves.toBeNull();
  });
});
