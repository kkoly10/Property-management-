import "server-only";

import { z } from "zod";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

const targetSchema = z.object({ organizationId: z.uuid(), propertyId: z.uuid(), propertyName: z.string().min(1) });

export async function getFirstPropertyOwnershipSetup(organizationId: string, propertyId: string | null) {
  if (!getPublicSupabaseConfig()) return { mode: "none" } as const;
  try {
    const client = await createClient();
    const { data, error } = await client.rpc("get_first_property_ownership_setup", {
      p_organization_id: organizationId, p_property_id: propertyId,
    });
    if (error) return { mode: error.code === "42501" ? "none" : "unavailable" } as const;
    if (data === null) return { mode: "none" } as const;
    const target = targetSchema.safeParse(data);
    if (!target.success || target.data.organizationId !== organizationId
      || (propertyId && target.data.propertyId !== propertyId)) return { mode: "unavailable" } as const;
    return { mode: "ready", target: target.data } as const;
  } catch {
    return { mode: "unavailable" } as const;
  }
}
