"use server";

import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { inventorySetupContextSchema, rentalDraftSchema } from "@/lib/validation/inventory-setup";
import { z } from "zod";

export async function saveRentalSetupDraft(
  organizationId: string, revision: number, operationKey: string, formData: FormData,
): Promise<{ revision: number } | { error: string }> {
  const binding = inventorySetupContextSchema.safeParse({ organizationId, revision, idempotencyKey: operationKey });
  const fields = rentalDraftSchema.safeParse(Object.fromEntries(formData));
  if (!binding.success || !fields.success) return { error: "Review the rental details before saving the draft." };
  try {
    const context = await getOrganizationContext();
    if (context.state !== "active" || context.active.organizationId !== organizationId || context.active.customerPath !== "self_managing") {
      return { error: "Your selected rental workspace changed. Open setup in the correct workspace." };
    }
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("save_inventory_setup_draft", {
      p_organization_id: organizationId, p_kind: "rental", p_expected_revision: revision, p_operation_key: operationKey, p_fields: fields.data,
    });
    const saved = z.object({ revision: z.number().int().positive() }).safeParse(data);
    if (!error && saved.success) return saved.data;
    if (error?.message === "INVENTORY_SETUP_CHANGED") return { error: "This rental draft changed on another device. Reload to continue from the saved version." };
    if (error?.message === "INVENTORY_SETUP_PROPERTY_UNAVAILABLE" || error?.message === "INVENTORY_SETUP_BOOK_UNAVAILABLE") {
      return { error: "The selected property or rental account is no longer available. Reload or choose a different record." };
    }
  } catch {
    // No result can be confirmed when a connection fails.
  }
  return { error: "We could not confirm the draft save. Reload to see the latest draft." };
}
