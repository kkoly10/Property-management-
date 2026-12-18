import { billingWorkspaceSchema, type BillingWorkspace } from "@/lib/billing/platform-contract";
import { PLAN_LABELS } from "@/lib/marketing/pricing";
import type { OperatorOrganization } from "@/lib/organization/context";

export type PlanBadge = { label: string; tone: "success" | "neutral" | "warning" };

/** Only these roles can read the subscription (`private.is_platform_billing_manager`). */
const BILLING_ROLES = new Set(["org_owner", "org_admin"]);

/**
 * The words in the header badge, from the workspace's real subscription. The badge used to read
 * "Growth trial" for everyone, including paying workspaces and staff who cannot see billing at all.
 */
export function planBadge(workspace: BillingWorkspace): PlanBadge {
  const plan = PLAN_LABELS[workspace.plan];
  switch (workspace.status) {
    case "trialing": return { label: `${plan} trial`, tone: "success" };
    case "active": return { label: `${plan} plan`, tone: "neutral" };
    case "trial_ended": return { label: "Trial ended", tone: "warning" };
    case "past_due": return { label: "Payment due", tone: "warning" };
    case "restricted": return { label: "Account limited", tone: "warning" };
    case "canceled": return { label: "Subscription canceled", tone: "warning" };
  }
}

type BillingReader = {
  rpc: (fn: "get_platform_billing_workspace", args: { p_organization_id: string }) => PromiseLike<{ data: unknown; error: unknown }>;
};

/**
 * The badge for the active workspace, or null when it should not be shown: the person cannot see
 * billing, the read failed, or the answer was not understood. A header badge is never worth breaking
 * the page for, so every failure is quiet.
 */
export async function readPlanBadge(
  active: OperatorOrganization | null,
  connect: () => Promise<BillingReader>,
): Promise<PlanBadge | null> {
  if (!active || !BILLING_ROLES.has(active.roleCode)) return null;
  try {
    const client = await connect();
    const { data, error } = await client.rpc("get_platform_billing_workspace", { p_organization_id: active.organizationId });
    if (error) return null;
    const parsed = billingWorkspaceSchema.safeParse(data);
    return parsed.success ? planBadge(parsed.data) : null;
  } catch {
    return null;
  }
}
