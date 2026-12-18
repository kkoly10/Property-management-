import "server-only";

import { z } from "zod";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

export const propertyTenancyViews = ["current", "scheduled", "history"] as const;
type PropertyTenancyView = typeof propertyTenancyViews[number];
const count = z.int().nonnegative();
const date = z.iso.date();
const cursor = { nextId: z.uuid().nullable(), invalidCursor: z.boolean() };
const propertyWorkspace = z.object({
  property: z.object({
    id: z.uuid(), organizationId: z.uuid(), name: z.string(), propertyType: z.string(), countryCode: z.string(),
    subdivisionCode: z.string().nullable(), locality: z.string().nullable(), addressLine1: z.string(),
    // Optional so a page served before the database projection carries it still renders.
    addressLine2: z.string().nullable().optional(),
    postalCode: z.string().nullable(), timeZone: z.string(), status: z.string(), bookName: z.string(),
    currencyCode: z.string(), unitCount: count,
    canManageProperty: z.boolean().default(false), canManageLeases: z.boolean().default(false),
  }),
  units: z.object({
    total: count,
    items: z.array(z.object({
      id: z.uuid(), unitCode: z.string(), unitType: z.string().nullable(), bedrooms: z.number().nullable(),
      bathrooms: z.number().nullable(), squareFeet: z.number().nullable(), status: z.string(),
      possession: z.object({
        state: z.enum(["none", "confirmed", "unconfirmed", "conflict"]), householdName: z.string().nullable(),
        handedOverOn: date.nullable(), scheduledStart: date.nullable(),
      }).nullable(),
    })),
    ...cursor,
  }),
  tenancies: z.object({
    localToday: date,
    counts: z.object({ current: count, scheduled: count, history: count }),
    possessionCounts: z.object({ confirmed: count, unconfirmed: count, conflicts: count }),
    items: z.array(z.object({
      id: z.uuid(), unitCode: z.string(), householdName: z.string(),
      status: z.enum(["scheduled", "active", "notice_given", "move_out_in_progress", "closed"]),
      termStart: date, termEnd: date.nullable(), termPosition: z.enum(["upcoming", "current", "ended"]),
      rentAmountMinor: z.int(), currencyCode: z.string(), possessionStart: date, possessionEnd: date.nullable().optional(),
      handoverState: z.enum(["unplanned", "planned", "no_show", "handed_over"]),
      plannedOn: date.nullable(), handedOverOn: date.nullable(), returnedOn: date.nullable(), reservationReleased: z.boolean(),
    })),
    ...cursor,
  }).nullable(),
});

type PropertyWorkspace = z.infer<typeof propertyWorkspace>;
export type PropertyWorkspaceUnit = PropertyWorkspace["units"]["items"][number];
export type PropertyWorkspaceTenancy = NonNullable<PropertyWorkspace["tenancies"]>["items"][number];
type WorkspaceInput = { unitAfterId: string | null; tenancyView: PropertyTenancyView; tenancyAfterId: string | null };

function preview(propertyId: string, input: WorkspaceInput): PropertyWorkspace {
  return {
    property: {
      id: propertyId, organizationId: "20000000-0000-4000-8000-000000000002", name: "Maple Court",
      propertyType: "multifamily", countryCode: "US", subdivisionCode: "VA", locality: "Richmond",
      addressLine1: "100 Maple Street", postalCode: "23220", timeZone: "America/New_York", status: "draft",
      bookName: "Virginia operating book", currencyCode: "USD", unitCount: 2,
      canManageProperty: true, canManageLeases: true,
    },
    units: {
      total: 2, nextId: null, invalidCursor: input.unitAfterId !== null,
      items: input.unitAfterId ? [] : [
        { id: "preview-101", unitCode: "101", unitType: "Apartment", bedrooms: 2, bathrooms: 1, squareFeet: 850, status: "active",
          possession: { state: "unconfirmed", householdName: "Rivera household", handedOverOn: null, scheduledStart: null } },
        { id: "preview-102", unitCode: "102", unitType: "Apartment", bedrooms: 1, bathrooms: 1, squareFeet: 650, status: "active",
          possession: { state: "none", householdName: null, handedOverOn: null, scheduledStart: null } },
      ],
    },
    tenancies: {
      localToday: "2026-06-01", counts: { current: 1, scheduled: 0, history: 0 },
      possessionCounts: { confirmed: 0, unconfirmed: 1, conflicts: 0 }, nextId: null, invalidCursor: input.tenancyAfterId !== null,
      items: input.tenancyView !== "current" || input.tenancyAfterId ? [] : [{ id: "62000000-0000-4000-8000-000000000001",
        unitCode: "101", householdName: "Rivera household", status: "active", termStart: "2026-01-01", termEnd: "2026-12-31",
        termPosition: "current", rentAmountMinor: 185000, currencyCode: "USD", possessionStart: "2026-01-01", possessionEnd: "2026-12-31",
        handoverState: "unplanned", plannedOn: null, handedOverOn: null, returnedOn: null, reservationReleased: false }],
    },
  };
}

export async function getPropertyWorkspace(organizationId: string | null, propertyId: string, input: WorkspaceInput) {
  if (!getPublicSupabaseConfig()) return { mode: "setup", workspace: preview(propertyId, input) } as const;
  if (!organizationId || !queueRecordId(propertyId)) return { mode: "ready", workspace: null } as const;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_property_workspace", {
      p_organization_id: organizationId, p_property_id: propertyId, p_unit_after_id: input.unitAfterId,
      p_tenancy_view: input.tenancyView, p_tenancy_after_id: input.tenancyAfterId, p_limit: 25,
    });
    if (error?.code === "42501") return { mode: "ready", workspace: null } as const;
    if (error) throw error;
    if (data === null) return { mode: "ready", workspace: null } as const;
    const workspace = propertyWorkspace.parse(data);
    if (workspace.property.id !== propertyId.toLowerCase() || workspace.property.organizationId !== organizationId) {
      throw new Error("Property workspace scope mismatch.");
    }
    return { mode: "ready", workspace } as const;
  } catch {
    return { mode: "error", workspace: null, requestId: crypto.randomUUID() } as const;
  }
}
