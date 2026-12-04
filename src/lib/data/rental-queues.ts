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
  unitId: string, table: RentalQueueTable, columns: string, input: RentalQueueInput,
) {
  const context = await getOrganizationContext();
  const empty = { organizationId: null, unitName: "Rental", property: null, rows: [], total: 0, nextId: null } as const;
  if (context.state === "setup") return { ...empty, mode: "setup" as const };
  if (context.state === "error") return { ...empty, mode: "error" as const };
  if (context.state !== "active") return { ...empty, mode: "unavailable" as const };
  const professional = context.active.customerPath === "property_manager";
  if (professional && table === "rental_applications") return { ...empty, mode: "unavailable" as const };

  try {
    const supabase = await createClient();
    const organizationId = context.active.organizationId;
    const access = professional ? await getProfessionalRentalUnitAccess(supabase, organizationId, unitId) : null;
    if (professional && !access) return { ...empty, mode: "not_found" as const };
    const unit = await supabase.from("units").select("unit_code,property_id").eq("organization_id", organizationId)
      .eq("id", unitId).is("archived_at", null).eq("operational_status", "active").maybeSingle();
    if (unit.error) throw unit.error;
    if (!unit.data || (access && access.propertyId !== unit.data.property_id)) return { ...empty, mode: "not_found" as const };
    const property = await supabase.from("properties").select("address_line1,locality,subdivision_code,postal_code")
      .eq("organization_id", organizationId).eq("id", unit.data.property_id).is("archived_at", null).neq("status", "archived").maybeSingle();
    if (property.error) throw property.error;
    if (!property.data) return { ...empty, mode: "not_found" as const };

    const statuses = visibleStatuses[table];
    const verified = [...new Set([...statuses.open, ...statuses.history])];
    const scope = (selection: string, count?: { count: "exact"; head: true }) => supabase.from(table).select(selection, count)
      .eq("organization_id", organizationId).eq("unit_id", unitId);
    const base = { organizationId, unitName: String(unit.data.unit_code), property: property.data, total: 0, nextId: null };
    if (input.reference) {
      const detail = await scope(columns).in("status", verified).eq("public_reference", input.reference).maybeSingle();
      if (detail.error) throw detail.error;
      if (!detail.data) return { ...empty, mode: "not_found" as const };
      return { ...base, mode: "ready" as const, rows: [detail.data as unknown as Record<string, unknown>], total: 1 };
    }

    let count = scope("id", { count: "exact", head: true }).in("status", statuses[input.view]);
    let page = scope(columns).in("status", statuses[input.view]);
    if (table === "rental_tour_requests") {
      count = input.view === "open" ? count.is("cancelled_at", null) : count.not("cancelled_at", "is", null);
      page = input.view === "open" ? page.is("cancelled_at", null) : page.not("cancelled_at", "is", null);
    }
    if (input.afterId) {
      const afterId = queueRecordId(input.afterId);
      if (!afterId) return { ...empty, mode: "error" as const };
      const anchor = await scope("id,created_at").in("status", verified).eq("id", afterId).maybeSingle();
      if (anchor.error) throw anchor.error;
      const createdAt = String((anchor.data as unknown as { created_at?: string } | null)?.created_at ?? "");
      // PostgREST embeds this predicate in its filter grammar. Keep the database timestamp's precision.
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(createdAt)) {
        return { ...empty, mode: "error" as const };
      }
      page = page.or(`created_at.lt.${createdAt},and(created_at.eq.${createdAt},id.lt.${afterId})`);
    }
    const [result, totals] = await Promise.all([
      page.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(pageSize + 1),
      count,
    ]);
    if (result.error || totals.error) throw result.error ?? totals.error;
    const rows = ((result.data ?? []) as unknown as Array<Record<string, unknown>>).slice(0, pageSize);
    const nextId = (result.data?.length ?? 0) > pageSize ? String(rows.at(-1)?.id) : null;
    return { ...base, mode: "ready" as const, rows, total: totals.count ?? 0, nextId };
  } catch {
    return { ...empty, mode: "error" as const };
  }
}
