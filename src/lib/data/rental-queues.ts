import "server-only";
import { createClient } from "@/lib/supabase/server";
import { getOrganizationContext } from "@/lib/organization/context";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { getProfessionalRentalUnitAccess } from "@/lib/data/homeowner-rentals";

export type RentalQueueInput = { view: "open" | "history"; afterId: string | null; reference: string | null };

const visibleStatuses = {
  rental_inquiries: { open: ["open"], history: ["closed"] },
  rental_applications: { open: ["submitted", "lease_preparation"], history: ["withdrawn", "closed", "converted"] },
  rental_tour_requests: { open: ["requested", "confirmed"], history: ["requested", "confirmed"] },
};
type RentalQueueTable = keyof typeof visibleStatuses;
const pageSize = 20;

export async function getRentalQueue(
  unitId: string, table: RentalQueueTable, columns: string, input: RentalQueueInput, asOf = Date.now(),
) {
  const context = await getOrganizationContext();
  const empty = { organizationId: null, unitName: "Rental", property: null, rows: [], total: 0, nextId: null, invalidCursor: false } as const;
  if (context.state === "setup") return { ...empty, mode: "setup" as const };
  if (context.state === "error") return { ...empty, mode: "error" as const };
  if (context.state !== "active") return { ...empty, mode: "unavailable" as const };
  const professional = context.active.customerPath === "property_manager";

  try {
    const supabase = await createClient();
    const organizationId = context.active.organizationId;
    const access = professional ? await getProfessionalRentalUnitAccess(supabase, organizationId, unitId) : null;
    if (professional && !access) return { ...empty, mode: "not_found" as const };
    const unit = await supabase.from("units").select("unit_code,property_id").eq("organization_id", organizationId)
      .eq("id", unitId).is("archived_at", null).eq("operational_status", "active").maybeSingle();
    if (unit.error) throw unit.error;
    if (!unit.data || (access && access.propertyId !== unit.data.property_id)) return { ...empty, mode: "not_found" as const };
    const property = await supabase.from("properties").select("address_line1,locality,subdivision_code,postal_code,time_zone")
      .eq("organization_id", organizationId).eq("id", unit.data.property_id).is("archived_at", null).neq("status", "archived").maybeSingle();
    if (property.error) throw property.error;
    if (!property.data) return { ...empty, mode: "not_found" as const };

    const statuses = visibleStatuses[table];
    const scope = (selection: string, count?: { count: "exact"; head: true }) => supabase.from(table).select(selection, count)
      .eq("organization_id", organizationId).eq("unit_id", unitId);
    const base = { organizationId, unitName: String(unit.data.unit_code), property: property.data, professional,
      canPrepareApplication: !professional || access?.canPrepareApplication === true, total: 0, nextId: null, invalidCursor: false };
    if (input.reference) {
      const verified = [...new Set([...statuses.open, ...statuses.history])];
      const detail = await scope(columns).in("status", verified).eq("public_reference", input.reference).maybeSingle();
      if (detail.error) throw detail.error;
      if (!detail.data) return { ...empty, mode: "not_found" as const };
      return { ...base, mode: "ready" as const, rows: [detail.data as unknown as Record<string, unknown>], total: 1 };
    }

    const tourInstant = table === "rental_tour_requests" ? new Date(asOf).toISOString() : null;
    const inView = (selection: string, count?: { count: "exact"; head: true }, seek?: string) => {
      const query = scope(selection, count).in("status", statuses[input.view]);
      if (!tourInstant) return seek ? query.or(seek) : query;

      const tourView = input.view === "open"
        ? `status.eq.requested,confirmed_end_at.gt.${tourInstant},renter_change_pending.eq.true`
        : `cancelled_at.not.is.null,and(status.eq.confirmed,confirmed_end_at.lte.${tourInstant},renter_change_pending.eq.false)`;
      if (input.view === "open") query.is("cancelled_at", null);
      return query.or(seek ? `and(or(${tourView}),or(${seek}))` : tourView);
    };
    let seek: string | undefined;
    if (input.afterId) {
      const afterId = queueRecordId(input.afterId);
      if (!afterId) return { ...empty, mode: "error" as const, invalidCursor: true };
      const anchor = await inView("id,created_at").eq("id", afterId).maybeSingle();
      if (anchor.error) throw anchor.error;
      const createdAt = String((anchor.data as unknown as { created_at?: string } | null)?.created_at ?? "");
      // PostgREST embeds this predicate in its filter grammar. Keep the database timestamp's precision.
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(createdAt)) {
        return { ...empty, mode: "error" as const, invalidCursor: true };
      }
      seek = `created_at.lt.${createdAt},and(created_at.eq.${createdAt},id.lt.${afterId})`;
    }
    const [result, totals] = await Promise.all([
      inView(columns, undefined, seek).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(pageSize + 1),
      inView("id", { count: "exact", head: true }),
    ]);
    if (result.error || totals.error) throw result.error ?? totals.error;
    const rows = ((result.data ?? []) as unknown as Array<Record<string, unknown>>).slice(0, pageSize);
    const nextId = (result.data?.length ?? 0) > pageSize ? String(rows.at(-1)?.id) : null;
    return { ...base, mode: "ready" as const, rows, total: totals.count ?? 0, nextId };
  } catch {
    return { ...empty, mode: "error" as const };
  }
}
