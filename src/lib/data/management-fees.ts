import "server-only";

import { z } from "zod";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

const postingSchema = z.object({
  postingId: z.uuid(), periodStart: z.string(), periodEnd: z.string(), basisMinor: z.number().int().nullable(),
  amountMinor: z.number().int(), currencyCode: z.string(), postedAt: z.string(),
  reversedAt: z.string().nullable(), reversalReason: z.string().nullable(),
});
export const managementFeeSchema = z.object({
  propertyId: z.uuid(), propertyName: z.string(), currencyCode: z.enum(["USD", "CAD", "MXN"]), localToday: z.string(), canManage: z.boolean(),
  policy: z.object({
    version: z.number().int(), feeKind: z.enum(["none", "percent_of_income", "flat_per_period"]),
    rateBps: z.number().int().nullable(), flatMinor: z.number().int().nullable(), setAt: z.string(),
  }).nullable(),
  quote: z.object({
    periodStart: z.string().nullable(), periodEnd: z.string().nullable(), basisMinor: z.number().int().nullable(),
    amountMinor: z.number().int(), postable: z.boolean(),
    blockedReason: z.enum(["invalid_period", "period_not_over", "no_policy", "already_posted", "nothing_due"]).nullable(),
    overlappingPosting: postingSchema.nullable(),
  }),
  postings: z.array(postingSchema),
});
export type PropertyManagementFee = z.infer<typeof managementFeeSchema>;
export type ManagementFeePosting = z.infer<typeof postingSchema>;
export type ManagementFeeRead = { mode: "ready" | "setup"; fee: PropertyManagementFee } | { mode: "denied" } | { mode: "error"; requestId: string };

const preview = (propertyId: string, start: string, end: string): PropertyManagementFee => ({
  propertyId, propertyName: "Maple Court", currencyCode: "USD", localToday: end, canManage: true,
  policy: { version: 1, feeKind: "percent_of_income", rateBps: 800, flatMinor: null, setAt: "2026-11-01T12:00:00Z" },
  quote: { periodStart: start, periodEnd: end, basisMinor: 185000, amountMinor: 14800, postable: true, blockedReason: null, overlappingPosting: null },
  postings: [],
});

/** A property's fee policy, what it would charge for one period, and the fees already posted. */
export async function getPropertyManagementFee(organizationId: string | null, propertyId: string, periodStart: string, periodEnd: string): Promise<ManagementFeeRead> {
  if (!getPublicSupabaseConfig()) return { mode: "setup", fee: preview(propertyId, periodStart, periodEnd) };
  if (!organizationId) return { mode: "denied" };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_property_management_fee", {
      p_organization_id: organizationId, p_property_id: propertyId, p_period_start: periodStart, p_period_end: periodEnd,
    });
    if (error?.message?.includes("SCOPE_DENIED") || error?.message?.includes("PROPERTY_NOT_FOUND")) return { mode: "denied" };
    const parsed = managementFeeSchema.safeParse(data);
    if (error || !parsed.success) throw error ?? parsed.error;
    return { mode: "ready", fee: parsed.data };
  } catch {
    return { mode: "error", requestId: crypto.randomUUID() };
  }
}
