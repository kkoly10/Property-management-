"use server";

import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { inventorySetupContextSchema, rentalDraftSchema } from "@/lib/validation/inventory-setup";
import { z } from "zod";
import { RENTAL_SETUP_COPY } from "./rental-setup-copy";

export async function saveRentalSetupDraft(
  organizationId: string, revision: number, operationKey: string, formData: FormData,
): Promise<{ revision: number } | { error: string }> {
  const copy = RENTAL_SETUP_COPY[authEntryLocale(formData.get("lang"))];
  const binding = inventorySetupContextSchema.safeParse({ organizationId, revision, idempotencyKey: operationKey });
  const fields = rentalDraftSchema.safeParse(Object.fromEntries(formData));
  if (!binding.success || !fields.success) return { error: copy.checkDraft };
  try {
    const context = await getOrganizationContext();
    if (context.state !== "active" || context.active.organizationId !== organizationId || context.active.customerPath !== "self_managing") {
      return { error: copy.workspaceChanged };
    }
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("save_inventory_setup_draft", {
      p_organization_id: organizationId, p_kind: "rental", p_expected_revision: revision, p_operation_key: operationKey, p_fields: fields.data,
    });
    const saved = z.object({ revision: z.number().int().positive() }).safeParse(data);
    if (!error && saved.success) return saved.data;
    if (error?.message === "INVENTORY_SETUP_CHANGED") return { error: copy.draftChanged };
    if (error?.message === "INVENTORY_SETUP_PROPERTY_UNAVAILABLE" || error?.message === "INVENTORY_SETUP_BOOK_UNAVAILABLE") {
      return { error: copy.recordUnavailable };
    }
  } catch {
    // No result can be confirmed when a connection fails.
  }
  return { error: copy.unconfirmedDraft };
}
