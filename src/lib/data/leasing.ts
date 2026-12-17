import "server-only";

import { z } from "zod";

import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { getRelationshipInvitationDelivery, type InvitationDeliveryState } from "@/lib/data/invitation-delivery";
import { createClient } from "@/lib/supabase/server";
import {
  existingLeaseOptionId, existingLeaseOptionsPageSize, parseExistingLeaseOptionsPage, type ExistingLeaseOptionKind, type ExistingLeaseOptionsInput,
  type ExistingLeaseOptionsPage, type LeasePropertyOption, type LeaseUnitOption, type SignedLeaseDocumentOption,
} from "@/lib/validation/existing-lease-options";

export type { LeasePropertyOption, LeaseUnitOption, SignedLeaseDocumentOption } from "@/lib/validation/existing-lease-options";

const previewLeaseOptions = {
  properties: [{ id: "10000000-0000-4000-8000-000000000001", organizationId: "20000000-0000-4000-8000-000000000002", name: "Maple Court", currencyCode: "USD" }],
  units: [
    { id: "30000000-0000-4000-8000-000000000003", propertyId: "10000000-0000-4000-8000-000000000001", unitCode: "101" },
    { id: "40000000-0000-4000-8000-000000000004", propertyId: "10000000-0000-4000-8000-000000000001", unitCode: "102" },
  ],
  documents: [{ id: "50000000-0000-4000-8000-000000000005", versionId: "60000000-0000-4000-8000-000000000006", versionNumber: 1, propertyId: "10000000-0000-4000-8000-000000000001", unitId: "30000000-0000-4000-8000-000000000003", title: "Unit 101 signed lease", filename: "lease-101.pdf" }],
} satisfies { properties: LeasePropertyOption[]; units: LeaseUnitOption[]; documents: SignedLeaseDocumentOption[] };

function previewOptionsPage<K extends ExistingLeaseOptionKind>(input: ExistingLeaseOptionsInput<K>): ExistingLeaseOptionsPage<K> {
  const property = previewLeaseOptions.properties.find(({ id }) => id === input.propertyId);
  const units = previewLeaseOptions.units.filter(({ propertyId }) => propertyId === property?.id);
  const unit = units.find(({ id }) => id === input.unitId);
  const available = {
    properties: previewLeaseOptions.properties,
    units,
    documents: unit ? previewLeaseOptions.documents.filter((document) => document.propertyId === property?.id
      && (!document.unitId || document.unitId === unit.id)) : [],
  }[input.kind];
  const query = input.query?.trim().toLowerCase() ?? "";
  const matching = available.filter((item) => {
    if ("title" in item) return item.title.toLowerCase().includes(query) || item.filename.toLowerCase().includes(query);
    return ("name" in item ? item.name : item.unitCode).toLowerCase().includes(query);
  });
  const anchor = matching.findIndex((item) => existingLeaseOptionId(item) === input.afterId);
  const invalidCursor = Boolean(input.afterId) && anchor < 0;
  return {
    items: invalidCursor ? [] : matching.slice(anchor + 1),
    total: matching.length, nextId: null,
    selected: available.find((item) => existingLeaseOptionId(item) === input.selectedId) ?? null,
    invalidCursor,
    scopeUnavailable: (input.kind !== "properties" && !property) || (input.kind === "documents" && !unit),
  } as ExistingLeaseOptionsPage<K>;
}

export type ExistingLeaseOptionsResult<K extends ExistingLeaseOptionKind> =
  | ({ mode: "setup" | "ready" } & ExistingLeaseOptionsPage<K>)
  | { mode: "forbidden" }
  | { mode: "error"; requestId: string };

export async function getExistingLeaseOptionsPage<K extends ExistingLeaseOptionKind>(
  organizationId: string | null, input: ExistingLeaseOptionsInput<K>,
): Promise<ExistingLeaseOptionsResult<K>> {
  if (!getPublicSupabaseConfig()) return { mode: "setup", ...previewOptionsPage(input) };
  if (!organizationId) return { mode: "forbidden" };

  try {
    const { data, error } = await (await createClient()).rpc("get_professional_existing_lease_options_page", {
      p_organization_id: organizationId, p_kind: input.kind, p_property_id: input.propertyId ?? null,
      p_unit_id: input.unitId ?? null, p_query: input.query?.trim() || null, p_after_id: input.afterId ?? null,
      p_selected_id: input.selectedId ?? null, p_limit: existingLeaseOptionsPageSize,
    });
    if (error?.code === "42501" || error?.code === "28000") return { mode: "forbidden" };
    if (!error) {
      const result = parseExistingLeaseOptionsPage(input.kind, data);
      if (result && (!result.selected || existingLeaseOptionId(result.selected) === input.selectedId)) {
        const options = result.selected ? [...result.items, result.selected] : result.items;
        const recordsInScope = options.every((option) => "organizationId" in option
          ? option.organizationId === organizationId
          : option.propertyId === input.propertyId && (!("versionId" in option) || option.unitId === null || option.unitId === input.unitId));
        if (recordsInScope) return { mode: "ready", ...result };
      }
    }
  } catch {
    // Report the failed read without returning partial options.
  }
  return { mode: "error", requestId: crypto.randomUUID() };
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
