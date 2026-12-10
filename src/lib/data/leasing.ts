import "server-only";

import { z } from "zod";

import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { getRelationshipInvitationDelivery, type InvitationDeliveryState } from "@/lib/data/invitation-delivery";
import { createClient } from "@/lib/supabase/server";

export type LeasePropertyOption = {
  id: string;
  organizationId: string;
  name: string;
  currencyCode: "USD" | "CAD" | "MXN";
};

export type LeaseUnitOption = { id: string; propertyId: string; unitCode: string };
export type SignedLeaseDocumentOption = {
  id: string;
  versionId: string;
  versionNumber: number;
  propertyId: string;
  unitId: string | null;
  title: string;
  filename: string;
};

export async function getExistingLeaseOptions(organizationId: string | null): Promise<{
  mode: "setup" | "ready" | "error";
  properties: LeasePropertyOption[];
  units: LeaseUnitOption[];
  documents: SignedLeaseDocumentOption[];
  requestId?: string;
}> {
  if (!getPublicSupabaseConfig()) {
    return {
      mode: "setup",
      properties: [{ id: "10000000-0000-4000-8000-000000000001", organizationId: "20000000-0000-4000-8000-000000000002", name: "Maple Court", currencyCode: "USD" }],
      units: [
        { id: "30000000-0000-4000-8000-000000000003", propertyId: "10000000-0000-4000-8000-000000000001", unitCode: "101" },
        { id: "40000000-0000-4000-8000-000000000004", propertyId: "10000000-0000-4000-8000-000000000001", unitCode: "102" },
      ],
      documents: [{ id: "50000000-0000-4000-8000-000000000005", versionId: "60000000-0000-4000-8000-000000000006", versionNumber: 1, propertyId: "10000000-0000-4000-8000-000000000001", unitId: "30000000-0000-4000-8000-000000000003", title: "Unit 101 signed lease", filename: "lease-101.pdf" }],
    };
  }

  // Explicit, like every sibling fetcher: do not rely on PostgREST refusing a null filter.
  if (!organizationId) return { mode: "error", properties: [], units: [], documents: [] };

  try {
    const supabase = await createClient();
    const [{ data: properties, error: propertyError }, { data: units, error: unitError }, { data: books, error: bookError }, { data: documents, error: documentError }] = await Promise.all([
      supabase.from("properties").select("id,organization_id,accounting_book_id,name").eq("organization_id", organizationId).neq("status", "archived").order("name"),
      supabase.from("units").select("id,property_id,unit_code").eq("organization_id", organizationId).eq("operational_status", "active").order("unit_code"),
      supabase.from("accounting_books").select("id,functional_currency_code").eq("organization_id", organizationId),
      supabase.from("documents")
        .select("id,property_id,unit_id,title,versions:document_versions!document_versions_organization_id_document_id_fkey(id,original_filename,version_number,upload_status,storage_bucket,mime_type)")
        .eq("organization_id", organizationId)
        .in("document_type", ["signed_lease", "lease"])
        .eq("status", "active")
        .is("tenancy_id", null)
        .order("title").order("id")
        .order("version_number", { referencedTable: "versions", ascending: false })
        .limit(1, { referencedTable: "versions" }),
    ]);
    if (propertyError || unitError || bookError || documentError) throw propertyError ?? unitError ?? bookError ?? documentError;
    const bookById = new Map((books ?? []).map((book) => [book.id, book.functional_currency_code]));
    return {
      mode: "ready",
      properties: (properties ?? []).flatMap((property) => {
        const currency = bookById.get(property.accounting_book_id);
        if (currency !== "USD" && currency !== "CAD" && currency !== "MXN") return [];
        return [{ id: property.id, organizationId: property.organization_id, name: property.name, currencyCode: currency }];
      }),
      units: (units ?? []).map((unit) => ({ id: unit.id, propertyId: unit.property_id, unitCode: unit.unit_code })),
      documents: (documents ?? []).flatMap((document) => {
        const version = document.versions[0];
        if (!document.property_id || !version || version.upload_status !== "clean"
          || version.storage_bucket !== "private-documents" || version.mime_type !== "application/pdf") return [];
        return [{
          id: document.id, versionId: version.id, versionNumber: version.version_number, propertyId: document.property_id,
          unitId: document.unit_id, title: document.title, filename: version.original_filename,
        }];
      }),
    };
  } catch {
    return { mode: "error", properties: [], units: [], documents: [], requestId: crypto.randomUUID() };
  }
}

export const residentDirectoryViews = ["all", "current", "scheduled"] as const;
type ResidentDirectoryView = typeof residentDirectoryViews[number];
const residentDirectoryCursor = z.object({ personId: z.uuid(), tenancyId: z.uuid() });
type ResidentDirectoryCursor = z.infer<typeof residentDirectoryCursor>;
const residentRow = residentDirectoryCursor.extend({
  organizationId: z.uuid(), name: z.string(), email: z.string().nullable(), phoneE164: z.string().nullable(),
  householdName: z.string(), propertyName: z.string(), unitCode: z.string(),
  tenancyStatus: z.enum(["scheduled", "active", "notice_given", "move_out_in_progress"]),
  leaseStart: z.iso.date(), leaseEnd: z.iso.date().nullable(), rentAmountMinor: z.int(), currencyCode: z.string(),
  invitationState: z.enum(["active", "invited", "not_invited"]),
});
const residentDirectoryPage = z.object({
  summary: z.object({ all: z.int().nonnegative(), current: z.int().nonnegative(), scheduled: z.int().nonnegative() }),
  items: z.array(residentRow), next: residentDirectoryCursor.nullable(), invalidCursor: z.boolean(),
});
export type ResidentDirectoryRow = z.infer<typeof residentRow> & { invitationDelivery: InvitationDeliveryState | null };
type ResidentDirectory = Omit<z.infer<typeof residentDirectoryPage>, "items"> & {
  mode: "setup" | "ready" | "error";
  residents: ResidentDirectoryRow[];
  requestId?: string;
};

export function parseResidentDirectoryCursor(value: unknown, view: ResidentDirectoryView): ResidentDirectoryCursor | null {
  if (typeof value !== "string") return null;
  const [prefix, personId, tenancyId, ...unused] = value.split(".");
  if (prefix !== view || unused.length) return null;
  const cursor = residentDirectoryCursor.safeParse({ personId, tenancyId });
  return cursor.success ? cursor.data : null;
}

const emptyResidentDirectory = { residents: [], summary: { all: 0, current: 0, scheduled: 0 }, next: null, invalidCursor: false };

export async function getResidentDirectory(organizationId: string | null, {
  view = "all", after = null, tenancyId = null,
}: { view?: ResidentDirectoryView; after?: ResidentDirectoryCursor | null; tenancyId?: string | null } = {}): Promise<ResidentDirectory> {
  if (!getPublicSupabaseConfig()) return {
    mode: "setup", next: null, invalidCursor: false, summary: { all: 1, current: 1, scheduled: 0 },
    residents: after || view === "scheduled" ? [] : [{
      personId: "preview-resident", tenancyId: "62000000-0000-4000-8000-000000000001", organizationId: "20000000-0000-4000-8000-000000000002",
      name: "Jordan Rivera", email: "jordan@example.com", phoneE164: "+1 202 555 0110", householdName: "Rivera household",
      propertyName: "Maple Court", unitCode: "101", tenancyStatus: "active", leaseStart: "2026-01-01", leaseEnd: "2026-12-31",
      rentAmountMinor: 185000, currencyCode: "USD", invitationState: "not_invited", invitationDelivery: null,
    }],
  };
  if (!organizationId) return { mode: "error", ...emptyResidentDirectory };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_resident_directory_page", {
      p_organization_id: organizationId, p_view: view, p_after_person_id: after?.personId ?? null,
      p_after_tenancy_id: after?.tenancyId ?? null, p_tenancy_id: tenancyId, p_limit: 25,
    });
    if (error) throw error;
    const { items, ...paging } = residentDirectoryPage.parse(data);
    const delivery = items.some(({ invitationState }) => invitationState === "invited")
      ? await getRelationshipInvitationDelivery(supabase, organizationId) : null;
    return { mode: "ready", ...paging, residents: items.map((resident) => ({
      ...resident, invitationDelivery: resident.invitationState === "invited" ? delivery?.get(resident.personId) ?? "unknown" : null,
    })) };
  } catch {
    return { mode: "error", ...emptyResidentDirectory, requestId: crypto.randomUUID() };
  }
}
