import "server-only";

import { createClient } from "@/lib/supabase/server";

export async function getVerifiedOwnerReviewActorId() {
  try {
    const { data, error } = await (await createClient()).auth.getUser();
    return error ? null : data.user?.id ?? null;
  } catch {
    return null;
  }
}
