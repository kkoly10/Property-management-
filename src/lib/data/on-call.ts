import "server-only";

import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { maintenancePageSchema, onCallScheduleSchema, type MaintenancePage, type OnCallSchedule } from "@/lib/validation/on-call";

/** Whether an emergency paged anyone, and who answered. Null when it cannot be read. */
export async function getMaintenancePage(organizationId: string, requestId: string): Promise<MaintenancePage | null> {
  if (!getPublicSupabaseConfig() || !queueRecordId(requestId)) return null;
  const { data, error } = await (await createClient()).rpc("get_maintenance_page", {
    p_organization_id: organizationId, p_maintenance_request_id: requestId,
  });
  const parsed = maintenancePageSchema.safeParse(data);
  return error || !parsed.success ? null : parsed.data;
}

export type OnCallScheduleResult =
  | { mode: "setup" }
  | { mode: "ready"; schedule: OnCallSchedule }
  | { mode: "error"; denied: boolean };

/** The on-call schedule: who carries the phone now and next, and who may be put on call. */
export async function getOnCallSchedule(organizationId: string | null): Promise<OnCallScheduleResult> {
  if (!getPublicSupabaseConfig()) return { mode: "setup" };
  if (!organizationId) return { mode: "error", denied: true };
  const { data, error } = await (await createClient()).rpc("list_on_call_shifts", { p_organization_id: organizationId });
  if (error) return { mode: "error", denied: error.message.includes("SCOPE_DENIED") };
  const parsed = onCallScheduleSchema.safeParse(data);
  return parsed.success ? { mode: "ready", schedule: parsed.data } : { mode: "error", denied: false };
}
