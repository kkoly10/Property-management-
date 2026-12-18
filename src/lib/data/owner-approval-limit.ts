import "server-only";

import { z } from "zod";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

const limitSchema = z.object({
  thresholdMinor: z.number().int().nonnegative().nullable(),
  currencyCode: z.enum(["USD", "CAD", "MXN"]),
  canManage: z.boolean(),
  version: z.number().int().positive(),
});
export type OwnerApprovalLimit = z.infer<typeof limitSchema> & { organizationId: string };

export type OwnerApprovalLimitRead =
  | { mode: "ready"; limit: OwnerApprovalLimit }
  | { mode: "setup"; limit: OwnerApprovalLimit }
  | { mode: "denied" }
  | { mode: "error"; requestId: string };

const preview: OwnerApprovalLimit = {
  organizationId: "00000000-0000-4000-8000-000000000000", thresholdMinor: 50000, currencyCode: "USD", canManage: true, version: 1,
};

/** The amount above which a repair waits for the owner, for the active workspace. */
export async function getOwnerApprovalLimit(): Promise<OwnerApprovalLimitRead> {
  if (!getPublicSupabaseConfig()) return { mode: "setup", limit: preview };
  const organizationId = await getActiveOrganizationId();
  if (!organizationId) return { mode: "denied" };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_owner_approval_limit", { p_organization_id: organizationId });
    if (error?.message?.includes("ORGANIZATION_SCOPE_DENIED")) return { mode: "denied" };
    const parsed = limitSchema.safeParse(data);
    if (error || !parsed.success) throw error ?? new Error("The approval limit is unavailable.");
    return { mode: "ready", limit: { ...parsed.data, organizationId } };
  } catch {
    return { mode: "error", requestId: crypto.randomUUID() };
  }
}
