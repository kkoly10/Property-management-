import "server-only";

import { z } from "zod";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";

const pageSize = 25;
const pendingSignature = z.strictObject({
  deliveryId: z.uuid(), documentId: z.uuid(), documentTitle: z.string(), versionNumber: z.int().positive(),
  status: z.enum(["queued", "sent", "delivered"]), requestedAt: z.iso.datetime({ offset: true }),
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
});
const blockerPage = z.strictObject({
  organizationId: z.uuid(), items: z.array(pendingSignature).max(pageSize), total: z.int().nonnegative(),
  unavailableCount: z.int().nonnegative(), nextId: z.uuid().nullable(),
}).refine(({ items, total, nextId }) => total >= items.length
  && (!nextId || (items.length === pageSize && nextId === items.at(-1)?.deliveryId)));

export async function getWorkspaceClosurePendingSignatureBlockers(afterId: string | null, invalidCursor: boolean) {
  const context = await getOrganizationContext();
  if (context.state === "setup" || context.state === "error") return { mode: "unavailable" } as const;
  if (context.state !== "active") return { mode: "workspace_required" } as const;
  const { organizationId, displayName, roleCode } = context.active;
  if (roleCode !== "org_owner") return { mode: "forbidden" } as const;

  try {
    // The RPC checks owner and MFA before rejecting an invalid cursor's zero page size.
    const { data, error } = await (await createClient()).rpc("get_workspace_closure_pending_signature_blockers", {
      p_organization_id: organizationId, p_after_delivery_id: afterId, p_limit: invalidCursor ? 0 : pageSize,
    });
    if (error?.message === "MFA_REQUIRED") return { mode: "mfa" } as const;
    if (error?.code === "42501") return { mode: "forbidden" } as const;
    if (error?.code === "22023" && (error.message === "CLOSURE_SIGNATURE_CURSOR_UNAVAILABLE"
      || (invalidCursor && error.message === "INVALID_CLOSURE_SIGNATURE_PAGE"))) {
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
