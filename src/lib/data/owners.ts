import "server-only";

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

export async function getOperatorOwnerDirectory(organizationId: string | null): Promise<{ mode: DataMode; owners: Owner[]; requestId?: string }> {
  if (!getPublicSupabaseConfig() || !organizationId) return { mode: "setup", owners: previewOwners };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_owner_directory", { p_organization_id: organizationId });
    if (error) throw error;
    return { mode: "ready", owners: ((data ?? []) as Record<string, unknown>[]).map(mapOwner) };
  } catch {
    return { mode: "error", owners: [], requestId: crypto.randomUUID() };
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
