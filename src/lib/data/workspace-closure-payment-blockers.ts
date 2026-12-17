import "server-only";

import type { z } from "zod";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";

type PaymentBlockerPage<Item> = { organizationId: string; items: Item[]; total: number; nextId: string | null };

export type WorkspaceClosurePaymentBlockers<Item> = ({
  mode: "ready"; workspaceName: string;
} & PaymentBlockerPage<Item>) | { mode: "workspace_required" | "unavailable" | "forbidden" | "mfa" | "cursor_unavailable" };

const readers = {
  dispute: { rpc: "get_workspace_closure_dispute_blockers", cursorArg: "p_after_dispute_id",
    invalidPage: "INVALID_CLOSURE_DISPUTE_PAGE", unavailableCursor: "CLOSURE_DISPUTE_CURSOR_UNAVAILABLE" },
  refund: { rpc: "get_workspace_closure_pending_refund_blockers", cursorArg: "p_after_refund_id",
    invalidPage: "INVALID_CLOSURE_REFUND_PAGE", unavailableCursor: "CLOSURE_REFUND_CURSOR_UNAVAILABLE" },
  payment: { rpc: "get_workspace_closure_pending_payment_blockers", cursorArg: "p_after_payment_id",
    invalidPage: "INVALID_CLOSURE_PAYMENT_PAGE", unavailableCursor: "CLOSURE_PAYMENT_CURSOR_UNAVAILABLE" },
};

export async function getWorkspaceClosurePaymentBlockers<Item>(kind: keyof typeof readers, schema: z.ZodType<PaymentBlockerPage<Item>>,
  afterId: string | null, invalidCursor: boolean): Promise<WorkspaceClosurePaymentBlockers<Item>> {
  const context = await getOrganizationContext();
  if (context.state === "setup" || context.state === "error") return { mode: "unavailable" };
  if (context.state !== "active") return { mode: "workspace_required" };
  const { organizationId, displayName, roleCode } = context.active;
  if (roleCode !== "org_owner") return { mode: "forbidden" };

  try {
    const client = await createClient();
    const { rpc, cursorArg, invalidPage, unavailableCursor } = readers[kind];
    // Each RPC checks owner and MFA before rejecting a zero limit or reading payment records.
    const { data, error } = await client.rpc(rpc, {
      p_organization_id: organizationId, p_limit: invalidCursor ? 0 : 25, [cursorArg]: afterId,
    });
    if (error?.message === "MFA_REQUIRED") return { mode: "mfa" };
    if (error?.code === "42501") return { mode: "forbidden" };
    if (error?.code === "22023" && (error.message === unavailableCursor || (invalidCursor && error.message === invalidPage))) {
      return { mode: "cursor_unavailable" };
    }
    if (invalidCursor) return { mode: "unavailable" };
    const result = schema.safeParse(data);
    if (!error && result.success && result.data.organizationId === organizationId) {
      return { mode: "ready", workspaceName: displayName, ...result.data };
    }
  } catch {
    return { mode: "unavailable" };
  }
  return { mode: "unavailable" };
}
