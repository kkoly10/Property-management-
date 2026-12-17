import "server-only";

import { z } from "zod";
import type { DataMode } from "@/lib/data/maintenance";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

export type OwnerEntityType = "person" | "company" | "trust" | "partnership" | "other";
export type Owner = {
  ownerEntityId: string;
  displayName: string;
  entityType: OwnerEntityType;
  email: string | null;
  phoneE164: string | null;
  status: string;
  propertyCount: number;
};
export type OwnershipInterest = {
  ownershipInterestId: string;
  propertyId: string;
  propertyName: string;
  ownershipFraction: number;
  effectiveFrom: string;
  effectiveTo: string | null;
};
export type OwnerProperty = { propertyId: string; propertyName: string };
export type OperatorOwnerView = "all" | "active" | "history";

const previewOwners: Owner[] = [
  { ownerEntityId: "b0000000-0000-4000-8000-000000000001", displayName: "Rivera Family Trust", entityType: "trust", email: "owner@example.com", phoneE164: "+14045550111", status: "active", propertyCount: 1 },
  { ownerEntityId: "b0000000-0000-4000-8000-000000000002", displayName: "Cardinal Holdings LLC", entityType: "company", email: null, phoneE164: null, status: "active", propertyCount: 0 },
];

const entityType = (value: unknown): OwnerEntityType => {
  const candidate = String(value);
  return (["person", "company", "trust", "partnership", "other"] as const).includes(candidate as OwnerEntityType) ? candidate as OwnerEntityType : "other";
};
const nullableString = (value: unknown) => value === null || value === undefined ? null : String(value);
const mapOwner = (row: Record<string, unknown>): Owner => ({
  ownerEntityId: String(row.owner_entity_id), displayName: String(row.display_name), entityType: entityType(row.entity_type),
  email: nullableString(row.email), phoneE164: nullableString(row.phone_e164), status: String(row.status), propertyCount: Number(row.property_count),
});
const directoryPageSchema = z.object({
  summary: z.object({ all: z.int().nonnegative(), active: z.int().nonnegative(), history: z.int().nonnegative() }),
  items: z.array(z.object({ owner_entity_id: z.uuid(), display_name: z.string(), entity_type: z.string(),
    email: z.string().nullable(), phone_e164: z.string().nullable(), status: z.string(), property_count: z.int().nonnegative() })),
  nextId: z.uuid().nullable(),
});
const emptyDirectory = { owners: [], summary: { all: 0, active: 0, history: 0 }, nextId: null };

export async function getOperatorOwnerDirectory(organizationId: string | null, view: OperatorOwnerView, afterId: string | null): Promise<{
  mode: DataMode; owners: Owner[]; summary: Record<OperatorOwnerView, number>; nextId: string | null; requestId?: string;
}> {
  if (!getPublicSupabaseConfig() || !organizationId) return {
    ...emptyDirectory, mode: "setup", owners: afterId || view === "history" ? [] : previewOwners,
    summary: { all: previewOwners.length, active: previewOwners.length, history: 0 },
  };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_owner_directory_page", {
      p_organization_id: organizationId, p_view: view, p_after_id: afterId, p_limit: 25,
    });
    if (error) throw error;
    const page = directoryPageSchema.parse(data);
    return { mode: "ready", owners: page.items.map(mapOwner), summary: page.summary, nextId: page.nextId };
  } catch {
    return { ...emptyDirectory, mode: "error", requestId: crypto.randomUUID() };
  }
}

export async function getOperatorOwnerDetail(organizationId: string | null, ownerEntityId: string): Promise<{ mode: DataMode; owner: Owner | null; interests: OwnershipInterest[]; properties: OwnerProperty[]; requestId?: string }> {
  if (!getPublicSupabaseConfig() || !organizationId) {
    const owner = previewOwners.find((item) => item.ownerEntityId === ownerEntityId) ?? previewOwners[0];
    return { mode: "setup", owner, interests: [{ ownershipInterestId: "c0000000-0000-4000-8000-000000000001", propertyId: "d0000000-0000-4000-8000-000000000001", propertyName: "Maple Court", ownershipFraction: 1, effectiveFrom: "2026-01-01", effectiveTo: null }], properties: [{ propertyId: "d0000000-0000-4000-8000-000000000001", propertyName: "Maple Court" }] };
  }
  try {
    const supabase = await createClient();
    const [ownerResult, interestsResult, propertiesResult] = await Promise.all([
      supabase.rpc("get_operator_owner_directory", { p_organization_id: organizationId, p_owner_id: ownerEntityId }).maybeSingle(),
      supabase.rpc("get_operator_owner_interests", { p_organization_id: organizationId, p_owner_id: ownerEntityId }),
      supabase.from("properties").select("id,name").eq("organization_id", organizationId).neq("status", "archived").order("name"),
    ]);
    if (ownerResult.error || interestsResult.error || propertiesResult.error) throw ownerResult.error ?? interestsResult.error ?? propertiesResult.error;
    if (!ownerResult.data) return { mode: "ready", owner: null, interests: [], properties: [] };
    const properties: OwnerProperty[] = (propertiesResult.data ?? []).map((row) => ({ propertyId: String(row.id), propertyName: String(row.name) }));
    const interests: OwnershipInterest[] = ((interestsResult.data ?? []) as Record<string, unknown>[]).map((row) => ({
      ownershipInterestId: String(row.ownership_interest_id),
      propertyId: String(row.property_id),
      propertyName: String(row.property_name),
      ownershipFraction: Number(row.ownership_fraction),
      effectiveFrom: String(row.effective_from),
      effectiveTo: row.effective_to ? String(row.effective_to) : null,
    }));
    const owner = mapOwner(ownerResult.data as Record<string, unknown>);
    return { mode: "ready", owner, interests, properties };
  } catch {
    return { mode: "error", owner: null, interests: [], properties: [], requestId: crypto.randomUUID() };
  }
}
