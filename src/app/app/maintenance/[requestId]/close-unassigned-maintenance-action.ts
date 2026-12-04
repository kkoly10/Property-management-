"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { ActionState } from "@/lib/actions/state";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { closeUnassignedMaintenanceSchema } from "@/lib/validation/maintenance";

const receiptSchema = z.object({
  requestId: z.uuid(),
  status: z.literal("closed"),
  version: z.number().int().positive(),
  disposition: closeUnassignedMaintenanceSchema.shape.disposition,
  recordedAt: z.iso.datetime({ offset: true }),
});
const retry = "Closure could not be confirmed. Retry the same form.";
const errors: Record<string, string> = {
  MAINTENANCE_REQUEST_NOT_FOUND: "This maintenance request is unavailable in your current scope.",
  MAINTENANCE_REQUEST_VERSION_CHANGED: "This request changed. Reload and review the latest status.",
  MAINTENANCE_DISPOSITION_UNAVAILABLE: "This request has a work order or has already been resolved. Reload the request.",
  IDEMPOTENCY_CONFLICT: "This form was used for another operation. Reload the request.",
};

export async function closeUnassignedMaintenanceAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = closeUnassignedMaintenanceSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { status: "error", message: "Choose an outcome, add a note of 3–500 characters, and confirm closure." };
  }
  const input = parsed.data;
  if (await getActiveOrganizationId() !== input.organizationId) {
    return { status: "error", message: "The selected workspace changed. Reopen this request in its original workspace." };
  }

  const { data, error } = await (await createClient()).rpc("close_unassigned_maintenance_request", {
    p_organization_id: input.organizationId,
    p_request_id: input.requestId,
    p_expected_version: input.version,
    p_operation_key: input.operationKey,
    p_disposition: input.disposition,
    p_reason: input.reason,
    p_confirmed: true,
  });
  if (error) return { status: "error", message: errors[error.message] ?? retry };
  const receipt = receiptSchema.safeParse(data);
  if (!receipt.success || receipt.data.requestId !== input.requestId
    || receipt.data.version !== input.version + 1 || receipt.data.disposition !== input.disposition) {
    return { status: "error", message: retry };
  }

  const path = `/app/maintenance/${input.requestId}`;
  revalidatePath(path);
  revalidatePath("/app/maintenance");
  revalidatePath("/settings/organization-closure");
  redirect(path);
}
