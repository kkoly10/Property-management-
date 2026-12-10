import "server-only";

import { z } from "zod";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

export type AccountingBookOption = {
  id: string;
  organizationId: string;
  operatingEntityId: string;
  label: string;
  currencyCode: string;
  countryCode: string;
};

export const propertyRegisterViews = ["all", "active", "archived"] as const;
type PropertyRegisterView = (typeof propertyRegisterViews)[number];
const propertyRegisterPage = z.object({
  summary: z.object({ all: z.int().nonnegative(), active: z.int().nonnegative(), archived: z.int().nonnegative() }),
  items: z.array(z.object({
    id: z.uuid(), name: z.string(), status: z.enum(["draft", "active", "inactive", "archived"]),
    countryCode: z.string(), locality: z.string().nullable(), subdivisionCode: z.string().nullable(),
    bookName: z.string(), currencyCode: z.string(), unitCount: z.int().nonnegative(),
  })),
  nextId: z.uuid().nullable(),
  invalidCursor: z.boolean(),
});
type PropertyRegisterPage = z.infer<typeof propertyRegisterPage>;
const emptyRegister: PropertyRegisterPage = {
  summary: { all: 0, active: 0, archived: 0 }, items: [], nextId: null, invalidCursor: false,
};

export async function getPropertySetupOptions(organizationId: string | null): Promise<{ mode: "setup" | "ready" | "error"; books: AccountingBookOption[] }> {
  if (!getPublicSupabaseConfig()) {
    return {
      mode: "setup",
      books: [{
        id: "10000000-0000-4000-8000-000000000001",
        organizationId: "20000000-0000-4000-8000-000000000002",
        operatingEntityId: "30000000-0000-4000-8000-000000000003",
        label: "Northstar PM · Virginia operating book",
        currencyCode: "USD",
        countryCode: "US",
      }],
    };
  }

  if (!organizationId) return { mode: "error", books: [] };
  const supabase = await createClient();
  const [{ data: books, error: booksError }, { data: entities, error: entitiesError }] = await Promise.all([
    supabase.from("accounting_books").select("id,organization_id,operating_entity_id,name,functional_currency_code").eq("organization_id", organizationId).eq("status", "open").order("name").order("id"),
    supabase.from("operating_entities").select("id,display_name,country_code").eq("organization_id", organizationId),
  ]);
  if (booksError || entitiesError) return { mode: "error", books: [] };
  const entityById = new Map((entities ?? []).map((entity) => [entity.id, entity]));

  return {
    mode: "ready",
    books: (books ?? []).map((book) => {
      const entity = entityById.get(book.operating_entity_id);
      return {
        id: book.id,
        organizationId: book.organization_id,
        operatingEntityId: book.operating_entity_id,
        label: `${entity?.display_name ?? "Operating entity"} · ${book.name}`,
        currencyCode: book.functional_currency_code,
        countryCode: entity?.country_code ?? "US",
      };
    }),
  };
}

export async function getPortfolioState(
  organizationId: string | null, view: PropertyRegisterView, afterId: string | null,
): Promise<PropertyRegisterPage & { mode: "setup" | "ready" | "error"; requestId?: string }> {
  if (!getPublicSupabaseConfig()) return { mode: "setup", ...emptyRegister, invalidCursor: Boolean(afterId) };
  if (!organizationId) return { mode: "error", ...emptyRegister };

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_property_register_page", {
      p_organization_id: organizationId, p_view: view, p_after_id: afterId, p_limit: 25,
    });
    if (error) throw error;
    return { mode: "ready", ...propertyRegisterPage.parse(data) };
  } catch {
    return { mode: "error", ...emptyRegister, requestId: crypto.randomUUID() };
  }
}
