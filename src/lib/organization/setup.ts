import "server-only";
import { cache } from "react";
import { z } from "zod";
import { customerPathFrom, pricingIntentFrom, type PricingIntent } from "@/lib/marketing/acquisition";
import { getOrganizationContext } from "@/lib/organization/context";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import { entityBookDraftSchema, organizationDraftSchema } from "@/lib/validation/onboarding";
import { propertyDraftSchema, rentalDraftSchema, rentalSetupFirstActions } from "@/lib/validation/inventory-setup";

export const getSetupOrganization = cache(getOrganizationContext);

const pricingResponse = z.object({ plan: z.string(), country: z.string(), period: z.string() });

export async function getSignupPricingIntent(intentId: unknown) {
  const parsedId = z.uuid().safeParse(intentId);
  if (!parsedId.success || !getPublicSupabaseConfig()) return null;

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_signup_pricing_intent", { p_intent_id: parsedId.data });
  const parsed = pricingResponse.extend({
    customerPath: z.string(),
    organizationId: z.uuid().nullable(),
  }).safeParse(data);
  if (error || !parsed.success) return null;

  const { plan, country, period, organizationId } = parsed.data;
  const pricing = pricingIntentFrom(plan, country, period);
  const customerPath = customerPathFrom(parsed.data.customerPath);
  return pricing && customerPath ? { id: parsedId.data, customerPath, pricing, organizationId } : null;
}

export const getWorkspaceSetup = cache(async (organizationId: string, selfManaging: boolean) => {
  const unavailable = { mode: "unavailable" } as const;
  try {
    const supabase = await createClient();
    const [books, inventory, preference] = await Promise.allSettled([
      supabase.from("accounting_books").select("id").eq("organization_id", organizationId).eq("status", "open").limit(1),
      selfManaging
        ? supabase.from("units").select("id").eq("organization_id", organizationId).is("archived_at", null).neq("operational_status", "retired").limit(1)
        : supabase.from("properties").select("id").eq("organization_id", organizationId).is("archived_at", null).limit(1),
      supabase.rpc("get_workspace_setup_pricing", { p_organization_id: organizationId }),
    ]);
    if (books.status !== "fulfilled" || inventory.status !== "fulfilled") return unavailable;

    const { data: bookRows, error: bookError } = books.value;
    const { data: inventoryRows, error: inventoryError } = inventory.value;
    if (bookError || inventoryError || !Array.isArray(bookRows) || !Array.isArray(inventoryRows)) return unavailable;

    const parsed = pricingResponse.safeParse(preference.status === "fulfilled" && !preference.value.error
      ? preference.value.data : null);
    const pricing: PricingIntent | null = parsed.success
      ? pricingIntentFrom(parsed.data.plan, parsed.data.country, parsed.data.period)
      : null;
    return { mode: "ready", hasBook: bookRows.length > 0, hasInventory: inventoryRows.length > 0, pricing } as const;
  } catch {
    return unavailable;
  }
});

export async function getWorkspaceBookDraft(organizationId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_workspace_book_setup", { p_organization_id: organizationId });
  const parsed = z.object({
    revision: z.number().int().nonnegative(),
    fields: entityBookDraftSchema,
  }).safeParse(data);
  return !error && parsed.success ? parsed.data : null;
}

export async function getOrganizationSetupDraft(startPath: "property_manager" | "self_managing", intentId?: string) {
  if (!getPublicSupabaseConfig()) return { mode: "setup" } as const;
  const unavailable = { mode: "unavailable" } as const;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_organization_setup_draft", {
      p_start_path: startPath,
      p_signup_intent: intentId ?? null,
    });
    const parsed = z.object({
      revision: z.number().int().nonnegative(),
      fields: organizationDraftSchema,
      operationKey: z.uuid().nullable(),
    }).safeParse(data);
    return !error && parsed.success ? { mode: "ready", draft: parsed.data } as const : unavailable;
  } catch {
    return unavailable;
  }
}

export async function getInventorySetupDraft(organizationId: string, kind: "property" | "rental") {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_inventory_setup_draft", { p_organization_id: organizationId, p_kind: kind });
  const fields = kind === "property" ? propertyDraftSchema : rentalDraftSchema;
  const parsed = z.object({
    revision: z.number().int().nonnegative(),
    fields,
    operationKey: z.uuid().nullable(),
  }).safeParse(data);
  return !error && parsed.success ? parsed.data : null;
}

export async function getRentalSetupFirstAction(organizationId: string, unitId: string) {
  if (!getPublicSupabaseConfig()) return { mode: "none" } as const;
  const unavailable = { mode: "unavailable" } as const;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_rental_setup_first_action", { p_organization_id: organizationId, p_unit_id: unitId });
    if (error) return unavailable;
    if (data === null) return { mode: "none" } as const;
    const action = rentalSetupFirstActions.find((value) => value === data);
    return action ? { mode: "ready", action } as const : unavailable;
  } catch {
    return unavailable;
  }
}
