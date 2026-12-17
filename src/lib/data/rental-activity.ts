import "server-only";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

const targetSchema = z.object({
  kind: z.enum(["inquiry", "tour", "application", "agreement"]),
  label: z.string().min(1).max(80),
  reference: z.string().regex(/^(INQ|TOUR|APP)-[A-Z0-9]{6,24}$/).nullable(),
  targetId: z.uuid().nullable(),
});

const eventFields = targetSchema.extend({ occurredAt: z.iso.datetime({ offset: true }) });
const eventKey = z.string().length(64).regex(/^[0-9a-f]+$/);
const activityEvent = eventFields.extend({ eventKey });
const activitySchema = z.object({
  unitId: z.uuid(),
  events: z.array(activityEvent).max(15),
  nextAction: targetSchema.nullable(),
  total: z.number().int().nonnegative().nullable(),
  nextKey: eventKey.nullable(),
  invalidCursor: z.boolean(),
  event: activityEvent.nullable(),
});
const legacyPreviewSchema = activitySchema.pick({ unitId: true, nextAction: true }).extend({
  events: z.array(eventFields).max(15),
});

export type RentalActivityTarget = z.infer<typeof targetSchema>;
type RentalActivityQuery = { activityAfter?: unknown; activityEvent?: unknown };

export function rentalActivityHref(unitId: string, target: RentalActivityTarget): string {
  if (target.kind === "agreement") return target.targetId ? `/app/agreements/${target.targetId}` : "/app/agreements";
  const sections = { inquiry: "inquiries", tour: "tours", application: "applications" };
  const section = `/app/rentals/${unitId}/${sections[target.kind]}`;
  return target.reference ? `${section}?${new URLSearchParams({ ref: target.reference })}` : section;
}

export async function getRentalUnitActivity(organizationId: string, unitId: string, query: RentalActivityQuery = {}) {
  const exact = query.activityEvent === undefined ? null
    : query.activityAfter === undefined ? eventKey.safeParse(query.activityEvent).data ?? "" : "";
  const after = exact !== null || query.activityAfter === undefined ? null : eventKey.safeParse(query.activityAfter).data ?? "";

  try {
    const supabase = await createClient();
    const scope = { p_organization_id: organizationId, p_unit_id: unitId };
    const { data, error } = await supabase.rpc("get_rental_unit_activity_page", {
      ...scope, p_after: after, p_event: exact,
    });
    if (error?.code === "PGRST202") {
      if (after !== null || exact !== null) return { mode: "historyUnavailable" } as const;
      const fallback = await supabase.rpc("get_rental_unit_activity", scope);
      if (fallback.error?.code === "P0002" || fallback.error?.code === "42501") return { mode: "unavailable" } as const;
      const preview = legacyPreviewSchema.safeParse(fallback.data);
      if (fallback.error || !preview.success || preview.data.unitId !== unitId) return { mode: "error" } as const;
      return { mode: "ready", ...preview.data, total: null, nextKey: null,
        events: preview.data.events.map(event => ({ ...event, eventKey: null })) } as const;
    }
    if (error?.code === "P0002" || error?.code === "42501") return { mode: "unavailable" } as const;
    const parsed = activitySchema.safeParse(data);
    if (error || !parsed.success || parsed.data.unitId !== unitId) return { mode: "error" } as const;
    const page = parsed.data;
    if (exact !== null || page.invalidCursor) {
      if (page.events.length || page.total !== null || page.nextKey || page.nextAction) return { mode: "error" } as const;
      if (exact !== null) {
        if (page.invalidCursor || (page.event && page.event.eventKey !== exact)) return { mode: "error" } as const;
        return page.event ? { mode: "event", event: page.event } as const : { mode: "missingEvent" } as const;
      }
      return after !== null && !page.event ? { mode: "invalidCursor" } as const : { mode: "error" } as const;
    }
    if (page.event || page.total === null || page.total < page.events.length
      || (page.nextKey && (page.events.length !== 15 || page.nextKey !== page.events.at(-1)?.eventKey))) {
      return { mode: "error" } as const;
    }
    return { mode: "ready", unitId, events: page.events, nextAction: page.nextAction, total: page.total, nextKey: page.nextKey } as const;
  } catch {
    return { mode: "error" } as const;
  }
}
