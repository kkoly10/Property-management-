import "server-only";
import { cache } from "react";
import { z } from "zod";
import { customerPathFrom, pricingIntentFrom, type PricingIntent } from "@/lib/marketing/acquisition";
import { getOrganizationContext } from "@/lib/organization/context";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import { entityBookDraftSchema } from "@/lib/validation/onboarding";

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
  const supabase = await createClient();
  const [books, inventory, preference] = await Promise.all([
    supabase.from("accounting_books").select("id").eq("organization_id", organizationId).eq("status", "open").limit(1),
    selfManaging
      ? supabase.from("units").select("id").eq("organization_id", organizationId).is("archived_at", null).neq("operational_status", "retired").limit(1)
      : supabase.from("properties").select("id").eq("organization_id", organizationId).is("archived_at", null).limit(1),
    supabase.rpc("get_workspace_setup_pricing", { p_organization_id: organizationId }),
  ]);
  if (books.error || inventory.error) return null;
  const parsed = pricingResponse.safeParse(preference.data);
  const pricing: PricingIntent | null = parsed.success
    ? pricingIntentFrom(parsed.data.plan, parsed.data.country, parsed.data.period)
    : null;
  return { hasBook: Boolean(books.data?.length), hasInventory: Boolean(inventory.data?.length), pricing };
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
