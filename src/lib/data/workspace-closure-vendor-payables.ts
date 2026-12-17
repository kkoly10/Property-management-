import "server-only";

import { z } from "zod";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";

const vendorPayable = z.strictObject({
  costTransactionId: z.uuid(), workOrderId: z.uuid(), requestId: z.uuid(), workOrderReference: z.string(), costDate: z.iso.date(),
});
const blockerPage = z.strictObject({
  organizationId: z.uuid(), items: z.array(vendorPayable).max(25), total: z.int().nonnegative(), nextId: z.uuid().nullable(),
}).refine(({ items, total, nextId }) => total >= items.length
  && (!nextId || (items.length === 25 && nextId === items.at(-1)?.costTransactionId)));

export async function getWorkspaceClosureVendorPayableBlockers(afterId: string | null, invalidCursor: boolean) {
  const context = await getOrganizationContext();
  if (context.state === "setup" || context.state === "error") return { mode: "unavailable" } as const;
  if (context.state !== "active") return { mode: "workspace_required" } as const;
  const { organizationId, displayName, roleCode } = context.active;
  if (roleCode !== "org_owner") return { mode: "forbidden" } as const;

  try {
    // The RPC checks owner and MFA before rejecting an invalid cursor's zero page size.
    const { data, error } = await (await createClient()).rpc("get_workspace_closure_vendor_payable_blockers", {
      p_organization_id: organizationId, p_after_cost_transaction_id: afterId, p_limit: invalidCursor ? 0 : 25,
    });
    if (error?.message === "MFA_REQUIRED") return { mode: "mfa" } as const;
    if (error?.code === "42501") return { mode: "forbidden" } as const;
    if (error?.code === "22023" && (error.message === "CLOSURE_VENDOR_PAYABLE_CURSOR_UNAVAILABLE"
      || (invalidCursor && error.message === "INVALID_CLOSURE_VENDOR_PAYABLE_PAGE"))) {
      return { mode: "cursor_unavailable" } as const;
    }
    if (invalidCursor) return { mode: "unavailable" } as const;
    const result = blockerPage.safeParse(data);
    if (!error && result.success && result.data.organizationId === organizationId) {
      return { mode: "ready", workspaceName: displayName, ...result.data } as const;
    }
  } catch {
    return { mode: "unavailable" } as const;
  }
  return { mode: "unavailable" } as const;
}
