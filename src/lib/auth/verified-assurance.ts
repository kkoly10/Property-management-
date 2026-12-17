import "server-only";
import type { createClient } from "@/lib/supabase/server";

export async function hasVerifiedAal2(supabase: Awaited<ReturnType<typeof createClient>>, actorId: string) {
  try {
    // Verify the request's access token and bind its assurance to the actor already checked by getUser.
    const { data, error } = await supabase.auth.getClaims();
    const claims = data?.claims;
    return !error && claims?.sub === actorId && claims.role === "authenticated" && claims.aal === "aal2";
  } catch {
    return false;
  }
}
