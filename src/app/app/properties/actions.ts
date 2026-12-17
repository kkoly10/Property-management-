"use server";

import { redirect } from "next/navigation";
import type { ActionState } from "@/lib/actions/state";
import { createClient } from "@/lib/supabase/server";
import { mixedHomeInventoryCode, mixedHomeInventoryCopy } from "@/lib/tenancies/rental-inventory";
import { unitSchema } from "@/lib/validation/portfolio";

const unitNotAdded = "We couldn't add the unit. Try again in a moment.";

/**
 * Turn the `create_unit` command's codes into sentences a landlord can act on.
 *
 * The raw code (PLAN_LIMIT_EXCEEDED, RESOURCE_CONFLICT, …) used to be shown as the message. Anything
 * not listed here is logged on the server and shown as the generic sentence instead.
 */
function unitError(message: string) {
  if (message === mixedHomeInventoryCode) return mixedHomeInventoryCopy["en-US"];
  if (message === "WORKSPACE_NEW_WORK_UNAVAILABLE") return "This workspace has stopped accepting new units.";
  if (message === "PLAN_UNAVAILABLE") {
    return "Your workspace cannot add units on its current subscription. Ask an owner or administrator to open subscription settings.";
  }
  if (message === "PLAN_LIMIT_EXCEEDED") {
    return "You've reached the number of units your plan includes. Ask an owner or administrator to review the plan in subscription settings.";
  }
  if (message === "PROPERTY_SCOPE_DENIED") return "You don't have permission to add units to this property.";
  if (message === "AUTHENTICATION_REQUIRED") return "Your session ended. Sign in again and retry.";
  if (message === "IDEMPOTENCY_CONFLICT") return "This form was already sent with different details. Reload the page and try again.";
  if (message === "COMMAND_IN_PROGRESS") return "This unit is already being added. Wait a moment, then refresh the page.";
  if (message === "RESOURCE_CONFLICT" || /duplicate key|units_property_id_unit_code/.test(message)) {
    return "This property already has a unit with that name or number. Use a different one.";
  }
  return null;
}

export async function createUnitAction(_previousState: ActionState, formData: FormData): Promise<ActionState> {
  const result = unitSchema.safeParse(Object.fromEntries(formData));
  if (!result.success) return { status: "error", message: "Check the highlighted fields.", fieldErrors: result.error.flatten().fieldErrors };

  try {
    const supabase = await createClient();
    const { error } = await supabase.rpc("create_unit", {
      p_organization_id: result.data.organizationId,
      p_property_id: result.data.propertyId,
      p_building_id: null,
      p_unit_code: result.data.unitCode,
      p_unit_type: result.data.unitType || null,
      p_bedrooms: result.data.bedrooms ?? null,
      p_bathrooms: result.data.bathrooms ?? null,
      p_square_feet: result.data.squareFeet ?? null,
      p_idempotency_key: result.data.idempotencyKey,
    });
    if (error) {
      const message = unitError(error.message);
      if (!message) console.error("create_unit failed", { code: error.code, message: error.message });
      return { status: "error", message: message ?? unitNotAdded };
    }
    redirect(`/app/properties/${result.data.propertyId}?unit_created=1`);
  } catch (error) {
    if (error && typeof error === "object" && "digest" in error) throw error;
    console.error("create_unit threw", error);
    return { status: "error", message: unitNotAdded };
  }
}
