import "server-only";

import { createClient } from "@/lib/supabase/server";
import { followUpDetail, followUpPage, type FollowUpCursor, type FollowUpKind } from "./follow-up-contract";

export async function getOperationalFollowUp(organizationId: string, kind: FollowUpKind, resourceId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_operational_follow_up", {
    p_organization_id: organizationId, p_kind: kind, p_resource_id: resourceId,
  });
  if (error) return null;
  const result = followUpDetail.safeParse(data);
  return result.success ? result.data : null;
}

export async function getOperationalAttentionPage(organizationId: string, cursor: FollowUpCursor | null) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_operational_attention_page", {
    p_organization_id: organizationId, p_after_kind: cursor?.kind ?? null,
    p_after_resource_id: cursor?.resourceId ?? null, p_after_due_on: cursor?.dueOn ?? null,
  });
  if (error) return null;
  const result = followUpPage.safeParse(data);
  return result.success ? result.data : null;
}
