import "server-only";

import { originForAudience } from "@/lib/runtime/host";
import { createClient } from "@/lib/supabase/server";

type RelationshipRow = { relationship_type: string };

/**
 * Where a signed-in person with no operator workspace belongs, when they are a resident or an owner.
 *
 * Someone who signed in on the operator sign-in page without a `next` lands on `/app`; with no
 * membership the operator layout used to send them to "Create your workspace", which a resident or an
 * owner should never see. Their own active portal relationship (readable by them under RLS) names the
 * portal instead. A resident relationship wins when a person holds both. Null means "no portal": the
 * caller keeps its onboarding path for a genuinely new operator.
 */
export function portalLandingFor(rows: readonly RelationshipRow[]): string | null {
  if (rows.some((row) => row.relationship_type === "resident_person")) return `${originForAudience("resident")}/home`;
  if (rows.some((row) => row.relationship_type === "owner_entity")) return `${originForAudience("owner")}/owner`;
  return null;
}

export async function readPortalLanding(): Promise<string | null> {
  try {
    const supabase = await createClient();
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError || !auth.user) return null;
    const { data, error } = await supabase
      .from("user_relationships")
      .select("relationship_type")
      .eq("user_id", auth.user.id)
      .eq("status", "active")
      .in("relationship_type", ["resident_person", "owner_entity"]);
    if (error || !data) return null;
    return portalLandingFor(data);
  } catch {
    // A failed lookup must not strand an operator: fall back to onboarding as before.
    return null;
  }
}
