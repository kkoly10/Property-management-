import "server-only";

import { z } from "zod";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { tenancyCloseout } from "@/lib/validation/tenancy-closeout";

const depositBlocker = z.strictObject({
  tenancyId: z.uuid(), tenancyStatus: tenancyCloseout.shape.tenancyStatus, propertyName: z.string(), unitCode: z.string(),
  heldFunds: z.boolean(), receiptShortfall: z.boolean(),
}).refine(({ heldFunds, receiptShortfall }) => heldFunds || receiptShortfall);
const blockerPage = z.strictObject({
  organizationId: z.uuid(), items: z.array(depositBlocker).max(25), nextId: z.uuid().nullable(),
});

export async function getWorkspaceClosureDepositBlockers(afterId: string | null) {
  const context = await getOrganizationContext();
  if (context.state === "setup" || context.state === "error") return { mode: "unavailable" } as const;
  if (context.state !== "active") return { mode: "workspace_required" } as const;
  const { organizationId, displayName, roleCode } = context.active;
  if (roleCode !== "org_owner") return { mode: "forbidden" } as const;

  try {
    const { data, error } = await (await createClient()).rpc("get_workspace_closure_deposit_blockers", {
      p_organization_id: organizationId, p_after_tenancy_id: afterId, p_limit: 25,
    });
    if (error?.message === "MFA_REQUIRED") return { mode: "mfa" } as const;
    if (error?.message === "CLOSURE_DEPOSIT_CURSOR_UNAVAILABLE") return { mode: "cursor_unavailable" } as const;
    if (error?.code === "42501") return { mode: "forbidden" } as const;
    const result = blockerPage.safeParse(data);
    if (!error && result.success && result.data.organizationId === organizationId) {
      return { mode: "ready", workspaceName: displayName, ...result.data } as const;
    }
  } catch {
    return { mode: "unavailable" } as const;
  }
  return { mode: "unavailable" } as const;
}
