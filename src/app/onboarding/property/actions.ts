"use server";

import { redirect } from "next/navigation";
import type { ActionState } from "@/lib/actions/state";
import { createClient } from "@/lib/supabase/server";
import { propertySchema } from "@/lib/validation/portfolio";
import { inventorySetupContextSchema, propertyDraftSchema } from "@/lib/validation/inventory-setup";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { z } from "zod";

type PropertySetupState = ActionState & { revision?: number };

function propertySetupError(code?: string) {
  if (code === "INVENTORY_SETUP_CHANGED") return "This draft changed in another tab or device. Reload to review the saved version.";
  if (code === "INVENTORY_SETUP_BOOK_UNAVAILABLE") return "That accounting book is not available to your workspace.";
  if (code === "PLAN_UNAVAILABLE") return "This subscription cannot add properties. Open subscription settings to review your plan.";
  if (code === "CURRENCY_MISMATCH") return "Choose an accounting book in the property’s currency.";
  if (code === "IDEMPOTENCY_CONFLICT") return "This setup operation already has a result. Review your portfolio before retrying.";
  return "The setup result is unavailable. Reload to check your progress.";
}

export async function createPropertyAction(previous: PropertySetupState, formData: FormData): Promise<PropertySetupState> {
  const fields = Object.fromEntries(formData);
  const context = inventorySetupContextSchema.safeParse(fields);
  const revision = previous.revision;
  if (!context.success) return { status: "error", revision, message: "Open property setup from your selected workspace." };

  const saving = fields.saveDraft === "yes";
  const draft = saving ? propertyDraftSchema.safeParse(fields) : null;
  const create = saving ? null : propertySchema.safeParse(fields);
  const validation = draft?.error ?? create?.error;
  if (validation) return { status: "error", revision, message: "Check the highlighted fields.", fieldErrors: validation.flatten().fieldErrors };

  let propertyId: string;
  try {
    const activeOrganizationId = await getActiveOrganizationId();
    if (activeOrganizationId !== context.data.organizationId) {
      return { status: "error", revision, message: "Your selected workspace changed. Return to property setup and try again." };
    }
    const supabase = await createClient();
    const binding = {
      p_organization_id: context.data.organizationId,
      p_kind: "property",
      p_expected_revision: context.data.revision,
      p_operation_key: context.data.idempotencyKey,
    };
    if (draft?.success) {
      const { data, error } = await supabase.rpc("save_inventory_setup_draft", { ...binding, p_fields: draft.data });
      const saved = z.object({ revision: z.number().int().positive() }).safeParse(data);
      return !error && saved.success
        ? { status: "success", revision: saved.data.revision, message: "Draft saved. You can continue on another device." }
        : { status: "error", revision, message: propertySetupError(error?.message) };
    }
    if (!create?.success) return { status: "error", revision, message: "Check the property details." };
    const details = propertyDraftSchema.parse(create.data);
    const { data, error } = await supabase.rpc("complete_inventory_setup", {
      ...binding, p_details: details, p_first_action: null,
    });
    const receipt = z.object({ propertyId: z.uuid() }).safeParse(data);
    if (error || !receipt.success) return { status: "error", revision, message: propertySetupError(error?.message) };
    propertyId = receipt.data.propertyId;
  } catch {
    return { status: "error", revision, message: propertySetupError() };
  }
  redirect(`/app/properties/${propertyId}`);
}
