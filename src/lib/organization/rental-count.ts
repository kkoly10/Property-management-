import "server-only";
import type { createClient } from "@/lib/supabase/server";

/**
 * How many rentals a workspace has: active, unarchived units, the same rows "My rentals" lists. Null
 * when the count cannot be read, which callers treat as "not a portfolio" so a failed read only ever
 * shortens the menu.
 */
export async function countActiveRentals(organizationId: string, client: typeof createClient): Promise<number | null> {
  try {
    const { count, error } = await (await client()).from("units").select("id", { count: "exact", head: true })
      .eq("organization_id", organizationId).is("archived_at", null).eq("operational_status", "active");
    return error || typeof count !== "number" ? null : count;
  } catch {
    return null;
  }
}
