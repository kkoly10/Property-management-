import "server-only";
import { createClient } from "@/lib/supabase/server";
import { getOrganizationContext, type OperatorOrganization } from "@/lib/organization/context";
export type RentalProperty = {
  id: string; name: string; address_line1: string; locality: string | null;
  subdivision_code: string | null; postal_code: string | null;
  country_code: string; time_zone: string; accounting_book_id: string;
};
export type RentalBook = { id: string; name: string; functional_currency_code: string; operating_entity_id?: string;
  /** Who the rental account belongs to: the owner a person recognizes, unlike the book's generated name. */
  entity_name?: string | null };
export type RentalUnit = { id: string; property_id: string; unit_code: string; unit_type: string | null; bedrooms: number | null; bathrooms: number | null; rental_details: Record<string, unknown> };
export type RentalTenancy = { id?: string; unit_id: string; possession_start: string; possession_end: string | null; status: string };
export type RentalWorkspace = {
  mode: "setup" | "ready" | "error" | "unavailable";
  organization: OperatorOrganization | null; actorId: string | null;
  properties: RentalProperty[]; books: RentalBook[]; units: RentalUnit[]; tenancies: RentalTenancy[];
  canManageListing?: boolean;
  canPrepareApplication?: boolean;
};

export async function getProfessionalRentalUnitAccess(client: Awaited<ReturnType<typeof createClient>>, organizationId: string, unitId: string) {
  const { data, error } = await client.rpc("get_professional_rental_unit_access", { p_organization_id: organizationId, p_unit_id: unitId });
  if (error && error.code !== "P0002" && error.code !== "42501") throw error;
  if (!data || typeof data.propertyId !== "string" || typeof data.canManageListing !== "boolean") return null;
  return { propertyId: data.propertyId as string, canManageListing: data.canManageListing as boolean,
    canPrepareApplication: data.canPrepareApplication === undefined ? data.canManageListing as boolean : data.canPrepareApplication === true };
}

export async function getRentalWorkspace(exactUnitId?: string): Promise<RentalWorkspace> {
  const context = await getOrganizationContext();
  const empty = { organization: context.active, actorId: null, properties: [], books: [], units: [], tenancies: [] };
  if (context.state === "setup") return { ...empty, mode: "setup" };
  if (context.state !== "active" || (!exactUnitId && context.active.customerPath !== "self_managing")) return { ...empty, mode: "unavailable" };
  try {
    const supabase = await createClient();
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError || !auth.user) return { ...empty, mode: "unavailable" };
    const org = context.active.organizationId;
    if (exactUnitId) {
      const professional = context.active.customerPath === "property_manager";
      const access = professional ? await getProfessionalRentalUnitAccess(supabase, org, exactUnitId) : null;
      if (professional && !access) return { ...empty, mode: "unavailable" };
      const unit = await supabase.from("units").select("id,property_id,unit_code,unit_type,bedrooms,bathrooms,rental_details")
        .eq("organization_id", org).eq("id", exactUnitId).is("archived_at", null).eq("operational_status", "active").maybeSingle();
      if (unit.error) return { ...empty, mode: "error" };
      if (!unit.data || (access && access.propertyId !== unit.data.property_id)) return { ...empty, mode: "ready" };
      const property = await supabase.from("properties").select("id,name,address_line1,locality,subdivision_code,postal_code,country_code,time_zone,accounting_book_id")
        .eq("organization_id", org).eq("id", unit.data.property_id).is("archived_at", null).neq("status", "archived").maybeSingle();
      if (property.error) return { ...empty, mode: "error" };
      if (!property.data) return { ...empty, mode: "ready" };
      const [book, tenancies] = await Promise.all([
        supabase.from("accounting_books").select("id,name,functional_currency_code,operating_entity_id").eq("organization_id", org)
          .eq("id", property.data.accounting_book_id).eq("status", "open").maybeSingle(),
        supabase.from("tenancies").select("id,unit_id,possession_start,possession_end,status").eq("organization_id", org).eq("unit_id", exactUnitId)
          .in("status", ["active", "scheduled", "notice_given", "move_out_in_progress"]).order("possession_start"),
      ]);
      if (book.error || tenancies.error) return { ...empty, mode: "error" };
      return { mode: "ready", organization: context.active, actorId: auth.user.id, properties: [property.data as RentalProperty],
        books: book.data ? [book.data as RentalBook] : [], units: [unit.data as RentalUnit], tenancies: (tenancies.data ?? []) as RentalTenancy[],
        canManageListing: access?.canManageListing, canPrepareApplication: access?.canPrepareApplication };
    }
    const results = await Promise.all([
      supabase.from("properties").select("id,name,address_line1,locality,subdivision_code,postal_code,country_code,time_zone,accounting_book_id").eq("organization_id", org).is("archived_at", null).neq("status", "archived").order("name"),
      supabase.from("accounting_books").select("id,name,functional_currency_code,operating_entity_id").eq("organization_id", org).eq("status", "open").order("name"),
      supabase.from("units").select("id,property_id,unit_code,unit_type,bedrooms,bathrooms,rental_details").eq("organization_id", org).is("archived_at", null).eq("operational_status", "active").order("unit_code"),
      supabase.from("tenancies").select("unit_id,possession_start,possession_end,status").eq("organization_id", org)
        .in("status", ["active", "scheduled", "notice_given", "move_out_in_progress"]).order("possession_start"),
      supabase.from("operating_entities").select("id,display_name").eq("organization_id", org),
    ]);
    if (results.some((result) => result.error)) return { ...empty, mode: "error" };
    const entityNames = new Map((results[4].data ?? []).map((row) => [String(row.id), String(row.display_name)]));
    const properties = results[0].data as RentalProperty[];
    const propertyIds = new Set(properties.map((property) => property.id));
    return { mode: "ready", organization: context.active, actorId: auth.user.id,
      properties, books: (results[1].data as RentalBook[]).map((book) => ({ ...book, entity_name: entityNames.get(String(book.operating_entity_id)) ?? null })),
      units: (results[2].data as RentalUnit[]).filter((unit) => propertyIds.has(unit.property_id)),
      tenancies: (results[3].data ?? []) as RentalTenancy[],
    };
  } catch { return { ...empty, mode: "error" }; }
}
