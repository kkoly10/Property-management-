import "server-only";

import { z } from "zod";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

const occupancySchema = z.object({
  items: z.array(z.object({
    propertyId: z.uuid(),
    propertyName: z.string(),
    totalUnits: z.int().nonnegative(),
    occupiedUnits: z.int().nonnegative(),
    vacantUnits: z.int().nonnegative(),
  }).refine((item) => item.occupiedUnits + item.vacantUnits === item.totalUnits)).max(500),
});

export type OwnerPropertyOccupancy = z.infer<typeof occupancySchema>["items"][number];

const preview: OwnerPropertyOccupancy[] = [{
  propertyId: "e2000000-0000-4000-8000-000000000001",
  propertyName: "Maple Court",
  totalUnits: 12,
  occupiedUnits: 11,
  vacantUnits: 1,
}];

/**
 * Unit counts for the properties the signed-in owner owns today. Counts only, never unit or resident
 * rows. "unavailable" (including before the migration reaches a database) hides the section rather
 * than breaking the owner home.
 */
export async function getOwnerPropertyOccupancy(): Promise<
  { mode: "setup" | "ready"; items: OwnerPropertyOccupancy[] } | { mode: "unavailable"; items: [] }
> {
  if (!getPublicSupabaseConfig()) return { mode: "setup", items: preview };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_owner_property_occupancy");
    if (error) return { mode: "unavailable", items: [] };
    const parsed = occupancySchema.safeParse(data);
    return parsed.success ? { mode: "ready", items: parsed.data.items } : { mode: "unavailable", items: [] };
  } catch {
    return { mode: "unavailable", items: [] };
  }
}
