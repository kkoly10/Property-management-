import "server-only";

import { createClient } from "@/lib/supabase/server";
import { followUpDetail, followUpPage, type FollowUpCursor, type FollowUpFilter, type FollowUpKind } from "./follow-up-contract";

export async function getOperationalFollowUp(organizationId: string, kind: FollowUpKind, resourceId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_operational_follow_up", {
    p_organization_id: organizationId, p_kind: kind, p_resource_id: resourceId,
  });
  if (error) return null;
  const result = followUpDetail.safeParse(data);
  if (!result.success) return null;
  const auth = result.data.isOpen ? await supabase.auth.getUser().catch(() => null) : null;
  return { ...result.data, actorId: auth && !auth.error ? auth.data.user?.id ?? null : null };
}

export async function getOperationalAttentionPage(organizationId: string, cursor: FollowUpCursor | null, filter: FollowUpFilter = "all") {
  const unavailable = { mode: "unavailable" } as const;
  try {
    const supabase = await createClient();
    const pageArgs = {
      p_organization_id: organizationId, p_after_kind: cursor?.kind ?? null,
      p_after_resource_id: cursor?.resourceId ?? null, p_after_due_on: cursor?.dueOn ?? null,
    };
    const { data, error } = filter === "all"
      ? await supabase.rpc("get_operational_attention_page", pageArgs)
      : await supabase.rpc("get_filtered_operational_attention_page", {
        ...pageArgs, p_filter: filter, p_after_filter: cursor ? filter : null,
      });
    if (cursor && error?.code === "22023" && error.message === "INVALID_ATTENTION_CURSOR") {
      return { mode: "invalid_cursor" } as const;
    }
    if (error) return unavailable;
    const result = followUpPage.safeParse(data);
    return result.success ? { mode: "ready" as const, ...result.data } : unavailable;
  } catch {
    return unavailable;
  }
}
